import Foundation
import Observation
import UIKit

/// Push notifications for one signed-in server: whether this phone receives them, the
/// server's alert preferences, and every device that gets them (browsers and phones).
@Observable
final class PushStore {
    @ObservationIgnored weak var session: AppSession?

    /// This phone's registration on the server, kept per server across launches.
    struct Registration: Codable, Equatable {
        var deviceID: String
        var deviceToken: String
    }

    private(set) var config: PushNotificationConfig?
    private(set) var devices: [PushDevice] = []
    /// Nil until loaded, or when the server predates native push.
    private(set) var apns: APNsStatus?
    private(set) var hasLoaded = false
    /// The server answered `GET /api/push/status` without an `apns` field.
    private(set) var serverLacksNativePush = false
    private(set) var registration: Registration?

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let registrationKey: String

    init(serverURL: URL, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.registrationKey = "pushRegistration:\(serverURL.absoluteString)"
        if let data = defaults.data(forKey: registrationKey) {
            registration = try? JSONDecoder().decode(Registration.self, from: data)
        }
    }

    private var registrar: PushRegistrar { .shared }

    var isEnabledOnThisDevice: Bool { registration != nil }

    /// Whether to show this phone's notification controls: only once the server has an APNs
    /// key, or a key it can't use (so its error shows). A phone that is already registered
    /// keeps them, so it can still be turned off.
    var offersNativePush: Bool {
        Self.offersNativePush(apns: apns, isRegistered: isEnabledOnThisDevice)
    }

    static func offersNativePush(apns: APNsStatus?, isRegistered: Bool) -> Bool {
        isRegistered || apns?.configured == true || apns?.error != nil
    }

    var thisDeviceID: String? { registration?.deviceID }

    private func call<T>(_ operation: (APIClient) async throws -> T) async throws -> T {
        guard let session else { throw CancellationError() }
        return try await session.call(operation)
    }

    private func save(_ registration: Registration?) {
        self.registration = registration
        if let registration, let data = try? JSONEncoder().encode(registration) {
            defaults.set(data, forKey: registrationKey)
        } else {
            defaults.removeObject(forKey: registrationKey)
        }
    }

    // MARK: Loading

    func load() async throws {
        await registrar.refreshAuthorizationStatus()
        let status = try await call { try await $0.pushStatus() }
        config = status.config
        devices = status.subscriptions
        apns = status.apns
        serverLacksNativePush = status.apns == nil
        hasLoaded = true
        // Removed from the web app (or the server forgot it): this phone is no longer enabled.
        if let registration, !devices.contains(where: { $0.id == registration.deviceID }) {
            save(nil)
        }
    }

    /// On launch: re-registers when iOS hands out a new device token, so notifications keep
    /// arriving after a restore or reinstall. Does nothing unless this phone was enabled.
    func resumeIfEnabled() async {
        guard let registration else { return }
        await registrar.refreshAuthorizationStatus()
        guard registrar.isAuthorized, let token = try? await registrar.fetchDeviceToken() else { return }
        guard token != registration.deviceToken else { return }
        _ = try? await call { try await $0.unregisterAPNsDevice(token: registration.deviceToken) }
        try? await register(token: token)
    }

    // MARK: This device

    /// Asks for permission, gets the APNs token, and registers it with the server.
    func enable() async throws {
        let granted = try await registrar.requestAuthorization()
        guard granted else { throw PushRegistrar.RegistrationError.denied }
        let token = try await registrar.fetchDeviceToken()
        try await register(token: token)
    }

    private func register(token: String) async throws {
        let response = try await call {
            try await $0.registerAPNsDevice(
                token: token,
                bundleID: Bundle.main.bundleIdentifier ?? "app.slopmiles.ios",
                environment: APNsEnvironment.current
            )
        }
        save(Registration(deviceID: response.device.id, deviceToken: token))
        devices = response.subscriptions
        apns = response.apns
    }

    /// Stops notifications to this phone. iOS keeps the permission; the server forgets the token.
    func disable() async throws {
        guard let registration else { return }
        devices = try await call { try await $0.unregisterAPNsDevice(token: registration.deviceToken) }
        save(nil)
    }

    /// Before signing out: best effort, since the server also drops devices of revoked sessions.
    func unregisterForSignOut() async {
        if let registration, let session {
            _ = try? await session.client.unregisterAPNsDevice(token: registration.deviceToken)
        }
        save(nil)
    }

    /// The server already dropped this phone with its revoked token; forget it locally.
    func forgetRegistration() {
        save(nil)
    }

    // MARK: Devices

    /// Sends a test notification to this phone, or to every device.
    func sendTest(toThisDevice: Bool) async throws -> PushTestResult {
        let result = try await call { try await $0.sendTestPush(deviceID: toThisDevice ? thisDeviceID : nil) }
        if let subscriptions = result.subscriptions { devices = subscriptions }
        return result
    }

    func remove(_ device: PushDevice) async throws {
        devices = try await call { try await $0.deletePushDevice(id: device.id) }
        if device.id == registration?.deviceID { save(nil) }
    }

    // MARK: Preferences

    /// Saves alert preferences, updating the toggles right away and rolling back on failure.
    func updateConfig(_ patch: PushConfigPatch) async throws {
        let previous = config
        if var optimistic = config {
            if let value = patch.workoutsEnabled { optimistic.workoutsEnabled = value }
            if let value = patch.workoutLeadMinutes { optimistic.workoutLeadMinutes = value }
            if let value = patch.weeklyReviewsEnabled { optimistic.weeklyReviewsEnabled = value }
            if let value = patch.assessmentsEnabled { optimistic.assessmentsEnabled = value }
            if let value = patch.chatRepliesEnabled { optimistic.chatRepliesEnabled = value }
            config = optimistic
        }
        do {
            let response = try await call { try await $0.updatePushConfig(patch) }
            config = response.config
            session?.applySettings(response.settings)
        } catch {
            config = previous
            throw error
        }
    }
}
