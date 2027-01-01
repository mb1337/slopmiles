import Foundation

nonisolated enum PushRelayError: LocalizedError, Equatable {
    case unavailable
    case rateLimited
    case unsupportedApp
    case noKey

    var errorDescription: String? {
        switch self {
        case .unavailable: String(localized: "The notification service isn't available right now. Try again later.")
        case .rateLimited: String(localized: "Notifications were turned on too many times. Try again in an hour.")
        case .unsupportedApp: String(localized: "The notification service doesn't send to this build of SlopMiles. Add an APNs key to your server instead.")
        case .noKey: String(localized: "iOS couldn't save the key for your notifications. Try again.")
        }
    }
}

/// The hosted service (`push-relay/`) that passes a server's notifications on to Apple, so the server
/// doesn't need the APNs key of the team that signed the app.
nonisolated struct PushRelay: Sendable {
    /// What the server needs to send to this device through the relay.
    struct Registration: Encodable, Sendable, Equatable {
        let url: String
        let credential: String
        /// Base64, as `JSONEncoder` writes data.
        let encryptionKey: Data
    }

    /// Where the relay puts a device's credential in the notification that carries it.
    static let credentialKey = "relayCredential"

    /// The relay's host, over HTTPS.
    let host: String
    var session: URLSession = .shared

    /// `SlopMilesPushRelayHost` in Info.plist. Nil in a build without one, which then needs a server with a key.
    static var configured: PushRelay? {
        (Bundle.main.object(forInfoDictionaryKey: "SlopMilesPushRelayHost") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty.map { PushRelay(host: $0) }
    }

    var url: String { "https://\(host)" }

    /// Asks for a credential. It comes in a notification, not in the answer, so that only the device that
    /// has the token gets one.
    func requestCredential(token: String, bundleID: String, environment: String) async throws {
        struct Body: Encodable { let deviceToken: String; let bundleId: String; let environment: String }
        guard let url = URL(string: "\(url)/register") else { throw PushRelayError.unavailable }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(deviceToken: token, bundleId: bundleID, environment: environment))
        let status: Int
        do {
            status = (try await session.data(for: request).1 as? HTTPURLResponse)?.statusCode ?? 0
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        } catch {
            throw PushRelayError.unavailable
        }
        switch status {
        case 200: return
        case 403: throw PushRelayError.unsupportedApp
        case 429: throw PushRelayError.rateLimited
        default: throw PushRelayError.unavailable
        }
    }
}
