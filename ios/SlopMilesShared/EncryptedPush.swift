import CryptoKit
import Foundation
import Security

/// A notification that came through the push relay, which only this device and its server can read
/// (`server/services/pushRelay.ts`). The notification extension opens it before iOS shows it.
nonisolated struct EncryptedPush: Decodable, Equatable, Sendable {
    /// Where the relay puts the encrypted message in a notification.
    static let messageKey = "encrypted"
    private static let authenticatedData = Data("slopmiles-push-v1".utf8)

    var title: String
    var body: String
    var url: String
    var tag: String
    var category: String

    init?(message: String, key: Data) {
        guard let combined = Data(base64URLEncoded: message),
              let box = try? AES.GCM.SealedBox(combined: combined),
              let opened = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: Self.authenticatedData),
              let push = try? JSONDecoder().decode(Self.self, from: opened)
        else { return nil }
        self = push
    }
}

/// The key that the server encrypts this device's notifications with. In the Keychain, where the App Group
/// lets the notification extension read it. It stays on this device, and is made again after turning
/// notifications off, so a server the phone left can't write readable ones.
nonisolated enum PushEncryptionKey {
    private static var query: [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "app.slopmiles.ios.push-key",
            kSecAttrAccount as String: "server",
        ]
        if let group = AppGroupContainer.groupIdentifier { query[kSecAttrAccessGroup as String] = group }
        return query
    }

    static var current: Data? {
        var query = query
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess else { return nil }
        return result as? Data
    }

    /// Nil when the Keychain won't keep one.
    static func currentOrNew() -> Data? {
        if let current { return current }
        let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        var attributes = query
        attributes[kSecValueData as String] = key
        attributes[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        return SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess ? key : nil
    }

    static func delete() {
        SecItemDelete(query as CFDictionary)
    }
}

private nonisolated extension Data {
    init?(base64URLEncoded string: String) {
        let base64 = string.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        self.init(base64Encoded: base64.padding(toLength: (base64.count + 3) / 4 * 4, withPad: "=", startingAt: 0))
    }
}
