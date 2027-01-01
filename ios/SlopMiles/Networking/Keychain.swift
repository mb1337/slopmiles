import Foundation
import Security

/// Stores the bearer token and Strava's in the Keychain (MOBILE_API.md: the token is shown once and the
/// server keeps only its hash, so it must never live in UserDefaults).
nonisolated enum Keychain {
    private static let tokens = "app.slopmiles.ios.bearer-token"
    private static let strava = "app.slopmiles.ios.strava"

    private static func query(_ service: String, account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private static func read(_ service: String, account: String) -> Data? {
        var query = query(service, account: account)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    private static func write(_ data: Data, _ service: String, account: String) -> Bool {
        SecItemDelete(query(service, account: account) as CFDictionary)
        var attributes = query(service, account: account)
        attributes[kSecValueData as String] = data
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    // MARK: The server's token

    static func token(for server: URL) -> String? {
        read(tokens, account: server.absoluteString).flatMap { String(data: $0, encoding: .utf8) }
    }

    @discardableResult
    static func setToken(_ token: String, for server: URL) -> Bool {
        write(Data(token.utf8), tokens, account: server.absoluteString)
    }

    static func deleteToken(for server: URL) {
        SecItemDelete(query(tokens, account: server.absoluteString) as CFDictionary)
    }

    // MARK: Strava

    static var stravaAccount: StravaAccount? {
        read(strava, account: "athlete").flatMap { try? JSONDecoder().decode(StravaAccount.self, from: $0) }
    }

    /// Nil forgets it.
    @discardableResult
    static func setStravaAccount(_ account: StravaAccount?) -> Bool {
        guard let account else {
            SecItemDelete(query(strava, account: "athlete") as CFDictionary)
            return true
        }
        guard let data = try? JSONEncoder().encode(account) else { return false }
        return write(data, strava, account: "athlete")
    }
}
