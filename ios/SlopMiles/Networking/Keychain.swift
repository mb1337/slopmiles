import Foundation
import Security

/// Stores the bearer token in the Keychain (MOBILE_API.md: the token is shown once and the
/// server keeps only its hash, so it must never live in UserDefaults).
nonisolated enum Keychain {
    private static let service = "app.slopmiles.ios.bearer-token"

    private static func query(account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    static func token(for server: URL) -> String? {
        var query = query(account: server.absoluteString)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data
        else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    static func setToken(_ token: String, for server: URL) -> Bool {
        let account = server.absoluteString
        SecItemDelete(query(account: account) as CFDictionary)
        var attributes = query(account: account)
        attributes[kSecValueData as String] = Data(token.utf8)
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess
    }

    static func deleteToken(for server: URL) {
        SecItemDelete(query(account: server.absoluteString) as CFDictionary)
    }
}
