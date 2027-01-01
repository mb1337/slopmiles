import Foundation

/// `PushNotificationConfig`: which notifications the server sends, to every device.
nonisolated struct PushNotificationConfig: Codable, Sendable, Hashable {
    var workoutsEnabled: Bool
    /// Minutes before a workout's scheduled time (0…1440).
    var workoutLeadMinutes: Int
    var weeklyReviewsEnabled: Bool
    var assessmentsEnabled: Bool
    /// Missing on servers that don't announce coach replies.
    var chatRepliesEnabled: Bool?
}

/// A partial `PUT /api/push/config` body; only the fields that are set are sent.
nonisolated struct PushConfigPatch: Encodable, Sendable {
    var workoutsEnabled: Bool?
    var workoutLeadMinutes: Int?
    var weeklyReviewsEnabled: Bool?
    var assessmentsEnabled: Bool?
    var chatRepliesEnabled: Bool?
}

nonisolated enum PushSubscriptionKind: String, LenientStringEnum {
    case web, apns
    static let unknownCase = PushSubscriptionKind.web
}

/// A browser (Web Push) or phone (APNs) that receives notifications.
nonisolated struct PushDevice: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var endpoint: String
    var endpointHost: String
    var label: String
    var createdAt: String
    var updatedAt: String
    var lastSentAt: String?
    var lastError: String?
    /// Missing on servers from before native push, which only had Web Push.
    var kind: PushSubscriptionKind?

    var isNative: Bool { kind == .apns }
}

/// How the server can send native notifications.
nonisolated struct APNsStatus: Codable, Sendable, Hashable {
    /// It has an APNs key of its own.
    var configured: Bool
    var error: String?
    /// It can send through the push relay, without a key. Missing on servers from before that.
    var relay: Bool?
}

nonisolated struct PushStatusResponse: Decodable, Sendable {
    var config: PushNotificationConfig
    var subscriptions: [PushDevice]
    /// Missing on servers without native push support.
    var apns: APNsStatus?
}

nonisolated struct PushConfigResponse: Decodable, Sendable {
    var config: PushNotificationConfig
    var settings: AppSettings
}

nonisolated struct APNsRegisterResponse: Decodable, Sendable {
    var device: PushDevice
    var subscriptions: [PushDevice]
    var apns: APNsStatus
}

nonisolated struct PushDevicesResponse: Decodable, Sendable {
    var subscriptions: [PushDevice]
}

nonisolated struct PushTestResult: Decodable, Sendable {
    var ok: Bool
    var sent: Int
    var failed: Int
    var removed: Int
    var error: String?
    var subscriptions: [PushDevice]?
}

/// Where a tapped notification leads. Notifications carry the web app's route in `url`
/// (`/?date=2026-12-08`, `/reviews`, `/roadmap?assessment=…`, `/chat?session=…`,
/// `/settings/notifications`).
nonisolated enum NotificationRoute: Equatable, Sendable {
    case training(date: String?)
    case reviews
    case roadmap(assessmentID: String?)
    case races
    case chat(sessionID: String?)
    case notificationSettings

    /// A `slopmiles://training?date=…` or `slopmiles://races` link, which the home and lock screen
    /// widgets open (`WidgetSnapshot.trainingURL(day:)`, `FitnessSnapshot.racesURL`).
    init?(appURL url: URL) {
        guard url.scheme?.lowercased() == "slopmiles" else { return nil }
        switch url.host()?.lowercased() {
        case "training": self.init(webPath: "/" + (url.query().map { "?" + $0 } ?? ""))
        case "races": self = .races
        default: return nil
        }
    }

    init?(webPath raw: String?) {
        guard let raw, !raw.isEmpty,
              let components = URLComponents(string: raw.hasPrefix("/") ? raw : "/" + raw)
        else { return nil }
        let query = components.queryItems ?? []
        func value(_ name: String) -> String? {
            query.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 }
        }
        let path = components.path.lowercased()
        switch path {
        case "/", "":
            let date = value("date").flatMap { $0.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil ? $0 : nil }
            self = .training(date: date)
        case "/reviews":
            self = .reviews
        case "/roadmap":
            self = .roadmap(assessmentID: value("assessment"))
        case "/races":
            self = .races
        case "/chat":
            self = .chat(sessionID: value("session"))
        case "/settings/notifications":
            self = .notificationSettings
        default:
            return nil
        }
    }
}
