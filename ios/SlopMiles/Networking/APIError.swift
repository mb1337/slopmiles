import Foundation

nonisolated enum APIError: LocalizedError, Sendable, Equatable {
    /// 401 with `code: "AUTH_REQUIRED"`: the token is invalid or was revoked.
    case authRequired
    case server(status: Int, message: String)
    case transport(code: URLError.Code, message: String)
    case decoding(String)
    case invalidServerURL
    case notSlopMiles
    case appTooOld(serverMin: Int)
    case serverTooOld(serverVersion: Int)

    var errorDescription: String? {
        switch self {
        case .authRequired:
            "Your session has expired or was revoked. Pair the app again."
        case .server(_, let message):
            message
        case .transport(let code, let message):
            switch code {
            case .appTransportSecurityRequiresSecureConnection:
                "iOS blocked plain HTTP to this host. Use the server's LAN IP address, a .local name, a Tailscale *.ts.net name, or an https:// URL."
            case .cannotFindHost, .cannotConnectToHost, .dnsLookupFailed:
                "Couldn't reach the server. Check the address and that this device is on the same network or tailnet."
            case .notConnectedToInternet, .networkConnectionLost:
                "You're offline. Check your connection and try again."
            case .timedOut:
                "The server took too long to respond."
            default:
                message
            }
        case .decoding(let detail):
            "The server sent a response this app doesn't understand. (\(detail))"
        case .invalidServerURL:
            "Enter a server address such as http://192.168.1.50:3001."
        case .notSlopMiles:
            "That address doesn't look like a SlopMiles server."
        case .appTooOld(let serverMin):
            "This server needs a newer version of the app (API v\(serverMin) or later). Update SlopMiles."
        case .serverTooOld(let serverVersion):
            "This server speaks API v\(serverVersion), older than this app expects (v\(APIClient.apiVersion)). Update your SlopMiles server."
        }
    }

    /// `POST /api/apple-health/sync` refused this device because another one uploads (`HEALTH_OTHER_DEVICE`).
    var isOtherDeviceUploading: Bool {
        if case .server(status: 409, _) = self { return true }
        return false
    }

    /// `POST /api/coach/chat` ended because the user stopped the turn (`TURN_STOPPED`).
    var isTurnStopped: Bool {
        if case .server(status: 409, _) = self { return true }
        return false
    }

    /// Whether retrying the same request might succeed (used to keep cached data on screen).
    var isConnectivityIssue: Bool {
        if case .transport = self { return true }
        return false
    }
}

extension Error {
    /// The task was cancelled (a newer load replaced it, or its view went away), not a failure.
    nonisolated var isCancellation: Bool {
        if self is CancellationError { return true }
        if case .transport(code: .cancelled, _)? = self as? APIError { return true }
        return (self as? URLError)?.code == .cancelled
    }
}

/// `{ "error": "<message>", "code"?: "AUTH_REQUIRED" }`
nonisolated struct ServerErrorBody: Decodable, Sendable {
    var error: String?
    var code: String?
}
