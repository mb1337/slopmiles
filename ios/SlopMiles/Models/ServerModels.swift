import Foundation

/// `GET /api/meta` — public handshake used before pairing.
nonisolated struct ServerMeta: Codable, Sendable, Hashable {
    var app: String
    var apiVersion: Int
    var minSupportedApiVersion: Int
    var authRequired: Bool
    var authMethods: [String]
    var serverTime: String
}

nonisolated struct AuthSessionSummary: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var label: String
    var createdAt: String
    var lastSeenAt: String
    var expiresAt: String
    var current: Bool?
}

/// `POST /api/auth/token`
nonisolated struct AuthTokenResponse: Codable, Sendable {
    var ok: Bool
    /// Null only when the server runs with `AUTH_DISABLED=true`.
    var token: String?
    var session: AuthSessionSummary?
}

/// `GET /api/auth/status`
nonisolated struct AuthStatusResponse: Codable, Sendable {
    var authRequired: Bool
    var authenticated: Bool
    var session: AuthSessionSummary?
}

nonisolated struct ActiveGenerationJob: Codable, Sendable, Hashable {
    var id: String
    var kind: String
    var startedAt: String
}

/// `CompletedGenerationJob`: how the last review, assessment or amendment ended.
nonisolated struct CompletedGenerationJob: Codable, Sendable, Hashable {
    var id: String
    var kind: String
    var status: String
    var message: String?
    var reportId: String?
    var assessmentId: String?

    var failed: Bool { status == "error" }
}

nonisolated struct SchedulerStatus: Codable, Sendable {
    var enabled: Bool
    var nextRunIso: String?
    var isRunningNow: Bool
    var activeJob: ActiveGenerationJob?
    var lastCompletedJob: CompletedGenerationJob?
    var usageLimitRetryAt: String?
}
