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
    /// Pairing link received via `slopmiles://pair?...` deep link, consumed by `ConnectView`.
    var pendingPairing: PairingPayload?

    private enum Keys {
        static let serverURL = "serverURL"
        static let authDisabled = "serverAuthDisabled"
    }

    private let defaults: UserDefaults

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
            phase = .local(makeSession(client: .onThisPhone()))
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

    /// Step 2: redeem a one-time login code (`npm run auth:link`) for a bearer token.
    func pair(serverURL: URL, meta: ServerMeta, code: String, deviceName: String) async throws {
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

        if let token {
            guard Keychain.setToken(token, for: serverURL) else {
                throw APIError.server(status: 0, message: String(localized: "Couldn't save the token to the Keychain."))
            }
        }
        defaults.set(serverURL.absoluteString, forKey: Keys.serverURL)
        defaults.set(token == nil, forKey: Keys.authDisabled)
        lastServerURL = serverURL
        signedOutReason = nil
        showsConnect = false
        if case .local(let session) = phase {
            session.stop()
            // The server sends them from here on.
            Task { await LocalReminders.replace(with: []) }
        }
        phase = .signedIn(makeSession(client: APIClient(baseURL: serverURL, token: token)))
    }

    /// Goes on with only this phone, from the connect screen.
    func useWithoutServer() {
        guard case .onboarding = phase else { return }
        defaults.removeObject(forKey: Keys.serverURL)
        signedOutReason = nil
        phase = .local(makeSession(client: .onThisPhone()))
    }

    // MARK: Sign-out

    /// Revokes the token on the server (best effort) and forgets it locally.
    func signOut() async {
        if case .signedIn(let session) = phase {
            session.stop()
            await session.watch.finishUpdates()
            await session.push.unregisterForSignOut()
            if session.client.token != nil { try? await session.client.logout() }
        }
        forgetCredentials()
        signedOutReason = nil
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
        signedOutReason = APIError.authRequired.errorDescription
    }

    private func forgetCredentials() {
        if let url = lastServerURL { Keychain.deleteToken(for: url) }
        defaults.removeObject(forKey: Keys.authDisabled)
        WidgetSync.clear()
        phase = .onboarding
        SlopMilesShortcuts.updateAppShortcutParameters()
    }

    private func makeSession(client: APIClient) -> AppSession {
        let session = AppSession(client: client, library: library) { [weak self] in self?.handleAuthLost() }
        // Resume Apple Health background delivery as early as possible after launch.
        session.health.start()
        return session
    }
}
