import AppIntents
import Foundation
import Observation

/// Owns the connection to a SlopMiles server: discovery, pairing, and sign-out.
@Observable
final class AppModel {
    enum Phase {
        case onboarding
        case signedIn(AppSession)
    }

    private(set) var phase: Phase
    /// Server the app last paired with; prefilled when pairing again.
    private(set) var lastServerURL: URL?
    /// Why the app returned to pairing (e.g. a revoked token), shown on the connect screen.
    var signedOutReason: String?
    /// Pairing link received via `slopmiles://pair?...` deep link, consumed by `ConnectView`.
    var pendingPairing: PairingPayload?

    private enum Keys {
        static let serverURL = "serverURL"
        static let authDisabled = "serverAuthDisabled"
    }

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        phase = .onboarding
        guard let stored = defaults.string(forKey: Keys.serverURL), let url = URL(string: stored) else { return }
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
        phase = .signedIn(makeSession(client: APIClient(baseURL: serverURL, token: token)))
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
        let session = AppSession(client: client) { [weak self] in self?.handleAuthLost() }
        // Resume Apple Health background delivery as early as possible after launch.
        session.health.start()
        return session
    }
}
