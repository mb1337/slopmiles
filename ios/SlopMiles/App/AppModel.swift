import AppIntents
import Foundation
import Observation

/// Owns the connection to a SlopMiles server: discovery, pairing, and sign-out.
@Observable
final class AppModel {
    enum Phase {
        /// No server: training is kept on this phone.
        case local(AppSession)
        /// Signed out of a server, or its sign-in ran out.
        case onboarding
        case signedIn(AppSession)
    }

    private(set) var phase: Phase
    /// Server the app last paired with; prefilled when pairing again.
    private(set) var lastServerURL: URL?
    /// Why the app returned to pairing (e.g. a revoked token), shown on the connect screen.
    var signedOutReason: String?
    /// The athlete's own workouts, with or without a server.
    let library: WorkoutLibrary
    /// Shows pairing over the app that runs without a server.
    var showsConnect = false
    /// A workout file that was opened from outside the app, or picked in it.
    var openedFile: URL?
    /// A server that let the app in and doesn't have this phone's training yet. `ConnectView` shows what will move.
    private(set) var pendingMove: PendingMove?
    /// Training is being copied to or from a server.
    private(set) var isMoving = false
    /// Redeeming a login code or checking what will move to a server.
    private(set) var isPairing = false
    /// True while ConnectView is signing in or moving data and shouldn't be dismissed.
    var isConnectBusy: Bool { isMoving || isPairing }
    /// Pairing link received via `slopmiles://pair?...` deep link, consumed by `ConnectView`.
    var pendingPairing: PairingPayload?

    struct PendingMove {
        fileprivate var client: APIClient
        var host: String { client.baseURL.host() ?? client.baseURL.absoluteString }
        var savedWorkouts: Int
        var result: TrainingImportResult
    }

    private enum Keys {
        static let serverURL = "serverURL"
        static let authDisabled = "serverAuthDisabled"
    }

    private let defaults: UserDefaults
    /// The training on this phone. It's empty while a server has it.
    private let phone = APIClient.onThisPhone()

    /// Whichever training is on screen: a server's, or this phone's.
    var session: AppSession? {
        switch phase {
        case .local(let session), .signedIn(let session): session
        case .onboarding: nil
        }
    }

    init(defaults: UserDefaults = .standard, library: WorkoutLibrary? = nil) {
        self.defaults = defaults
        self.library = library ?? WorkoutLibrary()
        phase = .onboarding
        guard let stored = defaults.string(forKey: Keys.serverURL), let url = URL(string: stored) else {
            phase = .local(makeSession(client: phone))
            return
        }
        lastServerURL = url
        let token = Keychain.token(for: url)
        if token != nil || defaults.bool(forKey: Keys.authDisabled) {
            phase = .signedIn(makeSession(client: APIClient(baseURL: url, token: token)))
        }
    }

    // MARK: Pairing

    /// Step 1: `GET /api/meta` to confirm the address is a compatible SlopMiles server.
    func discover(_ input: String) async throws -> (URL, ServerMeta) {
        guard let url = APIClient.normalizeServerURL(input) else { throw APIError.invalidServerURL }
        let meta = try await APIClient(baseURL: url, token: nil).meta()
        try APIClient.validate(meta)
        return (url, meta)
    }

    /// The code itself, or the `code` parameter of a pasted login link (`extractCodeFromInput`).
    nonisolated static func loginCode(from input: String) -> String {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.lowercased().hasPrefix("http") || trimmed.contains("code="),
           let components = URLComponents(string: trimmed.contains("://") || trimmed.hasPrefix("/") || trimmed.hasPrefix("?") ? trimmed : "?" + trimmed),
           let param = components.queryItems?.first(where: { $0.name == "code" })?.value?
               .trimmingCharacters(in: .whitespacesAndNewlines),
           !param.isEmpty {
            return param
        }
        return trimmed
    }

    /// Step 2: redeem a one-time login code (`npm run auth:link`) for a bearer token. With training on this
    /// phone, the app stays as it is until the athlete has seen what will move (`confirmMove`).
    func pair(serverURL: URL, meta: ServerMeta, code: String, deviceName: String) async throws {
        guard !isPairing, !isMoving else { return }
        cancelMove()
        isPairing = true
        defer { isPairing = false }
        var token: String?
        if meta.authRequired {
            let trimmed = Self.loginCode(from: code)
            guard !trimmed.isEmpty else {
                throw APIError.server(status: 400, message: String(localized: "Enter the login code printed by `npm run auth:link`."))
            }
            let response = try await APIClient(baseURL: serverURL, token: nil)
                .redeemToken(code: trimmed, deviceName: deviceName)
            token = response.token
        }

        let client = APIClient(baseURL: serverURL, token: token)
        guard case .local = phase else { return try await finishPairing(with: client) }
        do {
            let export = try await phone.exportTraining()
            if export.isEmpty {
                // Only settings, such as units. An older server doesn't take them, and doesn't have to.
                _ = try? await client.importTraining(export)
            } else {
                let result = try await client.importTraining(export, check: true)
                guard showsConnect else {
                    if token != nil { try? await client.logout() }
                    return
                }
                pendingMove = PendingMove(client: client, savedWorkouts: library.saved.count, result: result)
                return
            }
        } catch {
            if token != nil { try? await client.logout() }
            throw error
        }
        guard showsConnect else {
            if token != nil { try? await client.logout() }
            return
        }
        try await finishPairing(with: client)
        try? await eraseThisPhone()
    }

    /// Step 3: the server gets this phone's training. Nothing is removed here before it has all of it.
    func confirmMove() async throws {
        guard let move = pendingMove, !isMoving else { return }
        isMoving = true
        defer { isMoving = false }
        try await TrainingMove.copy(from: phone, to: move.client)
        try await finishPairing(with: move.client)
        pendingMove = nil
        try? await eraseThisPhone()
    }

    /// Everything stays on this phone, and the server forgets it.
    func cancelMove() {
        guard let move = pendingMove, !isMoving else { return }
        pendingMove = nil
        if move.client.token != nil { Task { try? await move.client.logout() } }
    }

    private func finishPairing(with client: APIClient) async throws {
        if let token = client.token {
            guard Keychain.setToken(token, for: client.baseURL) else {
                throw APIError.server(status: 0, message: String(localized: "Couldn't save the token to the Keychain."))
            }
        }
        defaults.set(client.baseURL.absoluteString, forKey: Keys.serverURL)
        defaults.set(client.token == nil, forKey: Keys.authDisabled)
        lastServerURL = client.baseURL
        signedOutReason = nil
        showsConnect = false
        if case .local(let session) = phase {
            let keepHealthDelivery = session.health.isEnabled
            session.stop(keepHealthBackgroundDelivery: keepHealthDelivery)
            await session.watch.finishUpdates()
            HealthSyncController.carryOver(from: phone.baseURL, to: client.baseURL, defaults: defaults)
            WatchWorkoutController.carryOver(from: phone.baseURL, to: client.baseURL, defaults: defaults)
            // The server sends them from here on.
            await LocalReminders.replace(with: [])
        }
        phase = .signedIn(makeSession(client: client))
    }

    private func eraseThisPhone() async throws { try await phone.engine?.erase() }

    /// Goes on with only this phone, from the connect screen.
    func useWithoutServer() {
        guard case .onboarding = phase else { return }
        defaults.removeObject(forKey: Keys.serverURL)
        signedOutReason = nil
        phase = .local(makeSession(client: phone))
    }

    // MARK: Sign-out

    /// Revokes the token on the server (best effort) and forgets it locally.
    func signOut() async {
        await leaveServer()
        forgetCredentials()
        phase = .onboarding
        signedOutReason = nil
    }

    /// Goes on without the server, with a copy of its training. If that fails, the app stays signed in.
    func signOutKeepingCopy() async throws {
        guard case .signedIn(let session) = phase, !isMoving else { return }
        isMoving = true
        defer { isMoving = false }
        library.sync()
        await library.finishSync()
        do {
            // What an earlier try left behind would count as this phone's own.
            try await eraseThisPhone()
            try await TrainingMove.copy(from: session.client, to: phone)
            // It isn't new, so it keeps the units and the color.
            _ = try await phone.updateSettings(SettingsPatch(onboardingCompleted: true))
        } catch {
            try? await eraseThisPhone()
            throw error
        }
        let keepHealthDelivery = session.health.isEnabled
        await leaveServer(keepHealthBackgroundDelivery: keepHealthDelivery)
        HealthSyncController.carryOver(from: session.client.baseURL, to: phone.baseURL, defaults: defaults)
        WatchWorkoutController.carryOver(from: session.client.baseURL, to: phone.baseURL, defaults: defaults)
        forgetCredentials()
        defaults.removeObject(forKey: Keys.serverURL)
        signedOutReason = nil
        phase = .local(makeSession(client: phone))
    }

    private func leaveServer(keepHealthBackgroundDelivery: Bool = false) async {
        guard case .signedIn(let session) = phase else { return }
        session.stop(keepHealthBackgroundDelivery: keepHealthBackgroundDelivery)
        await session.watch.finishUpdates()
        await session.push.unregisterForSignOut()
        if session.client.token != nil { try? await session.client.logout() }
    }

    /// Signs out of the current server and hands a scanned pairing link to `ConnectView`.
    func signOutAndPair(_ payload: PairingPayload) async {
        await signOut()
        pendingPairing = payload
    }

    private func handleAuthLost() {
        if case .signedIn(let session) = phase {
            session.stop()
            // The server dropped this phone's push registration with the revoked token.
            session.push.forgetRegistration()
        }
        forgetCredentials()
        phase = .onboarding
        signedOutReason = APIError.authRequired.errorDescription
    }

    private func forgetCredentials() {
        if let url = lastServerURL { Keychain.deleteToken(for: url) }
        defaults.removeObject(forKey: Keys.authDisabled)
        WidgetSync.clear()
        SlopMilesShortcuts.updateAppShortcutParameters()
    }

    private func makeSession(client: APIClient) -> AppSession {
        let session = AppSession(client: client, library: library) { [weak self] in self?.handleAuthLost() }
        // Resume Apple Health background delivery as early as possible after launch.
        // For local sessions, check if health.db started empty before kicking off the initial sync.
        if session.isLocal {
            Task { await session.startHealth() }
        } else {
            session.health.start()
        }
        return session
    }
}
