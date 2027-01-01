import Foundation
import Observation
import UIKit
import UserNotifications

/// The app-wide side of push notifications: permission, the APNs device token, and taps on
/// delivered notifications. The `AppDelegate` feeds it system callbacks; `PushStore` (one per
/// signed-in server) uses it to register this phone with the server.
@Observable
final class PushRegistrar {
    static let shared = PushRegistrar()

    enum RegistrationError: LocalizedError {
        case denied
        case timedOut
        case failed(String)

        var errorDescription: String? {
            switch self {
            case .denied:
                String(localized: "Notifications are turned off for SlopMiles. Turn them on in the Settings app.")
            case .timedOut:
                String(localized: "iOS didn't return a push token. Check your internet connection and try again.")
            case .failed(let message):
                String(localized: "iOS couldn't register for push notifications: \(message)")
            }
        }
    }

    private(set) var authorizationStatus: UNAuthorizationStatus = .notDetermined
    /// The latest APNs device token (hex), once iOS has handed one over.
    private(set) var deviceToken: String?
    /// A tapped notification's destination, consumed by `MainTabView`.
    var pendingRoute: NotificationRoute?
    /// The category of the latest notification that arrived while the app was open
    /// (`workout`, `weekly_review`, `assessment`, `chat`, `test`), with a counter so repeats are seen.
    private(set) var foregroundDelivery: (category: String, count: Int) = ("", 0)

    @ObservationIgnored private var tokenWaiters: [UUID: CheckedContinuation<String, any Error>] = [:]
    @ObservationIgnored private var credentialWaiters: [UUID: CheckedContinuation<String, any Error>] = [:]

    private init() {}

    var isAuthorized: Bool {
        switch authorizationStatus {
        case .authorized, .provisional, .ephemeral: true
        default: false
        }
    }

    func refreshAuthorizationStatus() async {
        authorizationStatus = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }

    /// Asks for permission (iOS only prompts once) and returns whether alerts are allowed.
    func requestAuthorization() async throws -> Bool {
        let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
        await refreshAuthorizationStatus()
        return granted
    }

    /// Asks iOS for the APNs device token. Apple recommends doing this on every launch, since
    /// the token can change (restore from backup, reinstall).
    func fetchDeviceToken(timeout: Duration = .seconds(20)) async throws -> String {
        let id = UUID()
        return try await withCheckedThrowingContinuation { continuation in
            tokenWaiters[id] = continuation
            UIApplication.shared.registerForRemoteNotifications()
            Task { [weak self] in
                try? await Task.sleep(for: timeout)
                self?.tokenWaiters.removeValue(forKey: id)?.resume(throwing: RegistrationError.timedOut)
            }
        }
    }

    /// Gets this device's credential for the push relay, which arrives as a notification. Needs permission
    /// for notifications, and the app in front.
    func fetchRelayCredential(from relay: PushRelay, token: String, timeout: Duration = .seconds(25)) async throws -> String {
        let id = UUID()
        return try await withCheckedThrowingContinuation { continuation in
            // Before asking: the notification can be here before the relay's answer.
            credentialWaiters[id] = continuation
            Task { [weak self] in
                do {
                    try await relay.requestCredential(
                        token: token,
                        bundleID: Bundle.main.bundleIdentifier ?? "app.slopmiles.ios",
                        environment: APNsEnvironment.current
                    )
                    try await Task.sleep(for: timeout)
                    throw PushRelayError.unavailable
                } catch {
                    self?.credentialWaiters.removeValue(forKey: id)?.resume(throwing: error)
                }
            }
        }
    }

    // MARK: AppDelegate callbacks

    func didReceive(relayCredential: String) {
        let waiters = credentialWaiters
        credentialWaiters.removeAll()
        for waiter in waiters.values { waiter.resume(returning: relayCredential) }
    }

    func didRegister(deviceToken data: Data) {
        let token = Self.hexString(data)
        deviceToken = token
        let waiters = tokenWaiters
        tokenWaiters.removeAll()
        for waiter in waiters.values { waiter.resume(returning: token) }
    }

    func didFailToRegister(_ error: any Error) {
        let waiters = tokenWaiters
        tokenWaiters.removeAll()
        for waiter in waiters.values { waiter.resume(throwing: RegistrationError.failed(error.localizedDescription)) }
    }

    func didOpenNotification(url: String?) {
        pendingRoute = NotificationRoute(webPath: url) ?? .training(date: nil)
    }

    func didReceiveInForeground(category: String) {
        foregroundDelivery = (category, foregroundDelivery.count + 1)
    }

    /// Clears a notification from Notification Center once what it announced has been read.
    nonisolated static func removeDelivered(tag: String) async {
        let center = UNUserNotificationCenter.current()
        let read = await center.deliveredNotifications()
            .filter { $0.request.content.userInfo["tag"] as? String == tag }
            .map(\.request.identifier)
        if !read.isEmpty { center.removeDeliveredNotifications(withIdentifiers: read) }
    }

    nonisolated static func hexString(_ data: Data) -> String {
        data.map { String(format: "%02x", $0) }.joined()
    }
}

/// Which APNs environment this build's device tokens belong to. Xcode and development builds
/// get sandbox tokens; TestFlight, Ad Hoc and App Store builds get production ones. The
/// server retries the other environment if this guess is wrong, so it only saves a round trip.
nonisolated enum APNsEnvironment {
    static let current: String = {
        #if targetEnvironment(simulator)
        return "development"
        #else
        guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url)
        else {
            return "production" // App Store builds carry no provisioning profile.
        }
        return environment(inProvisioningProfile: data) ?? "production"
        #endif
    }()

    /// Reads `aps-environment` from a provisioning profile's embedded plist.
    static func environment(inProvisioningProfile data: Data) -> String? {
        let text = String(decoding: data, as: UTF8.self)
        guard let start = text.range(of: "<?xml"), let end = text.range(of: "</plist>", range: start.lowerBound..<text.endIndex),
              let plistData = String(text[start.lowerBound..<end.upperBound]).data(using: .utf8),
              let plist = try? PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any],
              let entitlements = plist["Entitlements"] as? [String: Any],
              let environment = entitlements["aps-environment"] as? String
        else { return nil }
        return environment == "development" ? "development" : "production"
    }
}
