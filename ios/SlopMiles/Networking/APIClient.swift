import Foundation

/// Talks to a SlopMiles server's `/api` routes with `Authorization: Bearer <token>`.
/// Contract: MOBILE_API.md in the server repository.
nonisolated struct APIClient: Sendable {
    /// The `/api` contract version this app was built against (`API_VERSION` in shared/apiVersion.ts).
    static let apiVersion = 4
    /// Virtual URL identifying this device's always-local SQLite store.
    static let localBaseURL = URL(string: "slopmiles-phone://local")!

    enum Method: String, Sendable {
        case get = "GET", post = "POST", put = "PUT", patch = "PATCH", delete = "DELETE"
    }

    /// Coach turns and plan amendments run a local AI CLI on the server and can take minutes.
    /// The longest case is an end-of-cycle assessment and then a weekly review, about 10 minutes each.
    static let longRunningTimeout: TimeInterval = 25 * 60

    let baseURL: URL
    let token: String?
    var session: URLSession = .shared
    /// Native Swift SQLite training store used when no server is connected (zero JavaScriptCore).
    var localStore: LocalTrainingStore?

    /// The app without a server (backed by local App Group SQLite + iCloud CloudKit sync).
    static func onThisPhone(_ store: LocalTrainingStore = .shared) -> APIClient {
        APIClient(baseURL: localBaseURL, token: nil, localStore: store)
    }

    // MARK: - Core

    @concurrent
    func send<Response: Decodable & Sendable>(
        _ method: Method,
        _ path: String,
        query: [URLQueryItem] = [],
        body: (any Encodable & Sendable)? = nil,
        timeout: TimeInterval = 30,
        as _: Response.Type = Response.self
    ) async throws -> Response {
        let data = try await sendRaw(method, path, query: query, body: body, timeout: timeout)
        do {
            return try JSONDecoder().decode(Response.self, from: data)
        } catch let error as DecodingError {
            throw APIError.decoding(Self.describe(error))
        }
    }

    @concurrent
    func sendRaw(
        _ method: Method,
        _ path: String,
        query: [URLQueryItem] = [],
        body: (any Encodable & Sendable)? = nil,
        timeout: TimeInterval = 30,
        accept: String = "application/json"
    ) async throws -> Data {
        var components = URLComponents(url: baseURL.appending(path: path), resolvingAgainstBaseURL: false)
        if !query.isEmpty { components?.queryItems = query }
        guard let url = components?.url else { throw APIError.invalidServerURL }

        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method.rawValue
        request.setValue(accept, forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }

        return try await execute(request)
    }

    @concurrent
    func sendBinary(
        _ method: Method,
        _ path: String,
        query: [URLQueryItem] = [],
        data rawBody: Data,
        contentType: String,
        timeout: TimeInterval = 60,
        accept: String = "application/json"
    ) async throws -> Data {
        var url = baseURL.appending(path: path)
        if !query.isEmpty { url.append(queryItems: query) }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method.rawValue
        request.setValue(accept, forHTTPHeaderField: "Accept")
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        request.httpBody = rawBody
        return try await execute(request)
    }

    @concurrent
    private func execute(_ request: URLRequest) async throws -> Data {
        if localStore != nil {
            throw APIError.server(status: 404, message: String(localized: "This needs a SlopMiles server."))
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch let error as URLError {
            throw APIError.transport(code: error.code, message: error.localizedDescription)
        }

        guard let http = response as? HTTPURLResponse else {
            throw APIError.server(status: 0, message: "Unexpected response from the server.")
        }
        return try Self.accept(data, status: http.statusCode)
    }

    private static func accept(_ data: Data, status: Int) throws -> Data {
        guard !(200..<300).contains(status) else { return data }
        let body = try? JSONDecoder().decode(ServerErrorBody.self, from: data)
        if status == 401, body?.code == "AUTH_REQUIRED" { throw APIError.authRequired }
        throw APIError.server(status: status, message: body?.error ?? "Request failed (\(status)).")
    }

    private static func describe(_ error: DecodingError) -> String {
        func path(_ context: DecodingError.Context) -> String {
            context.codingPath.map { $0.intValue.map(String.init) ?? $0.stringValue }.joined(separator: ".")
        }
        switch error {
        case .keyNotFound(let key, let context): return "missing \(path(context)).\(key.stringValue)"
        case .valueNotFound(_, let context): return "null at \(path(context))"
        case .typeMismatch(_, let context): return "wrong type at \(path(context))"
        case .dataCorrupted(let context): return "corrupt data at \(path(context))"
        @unknown default: return error.localizedDescription
        }
    }

    // MARK: - Server URL

    /// Normalizes what the user typed into a base URL: adds `http://` when no scheme is given
    /// (most installs are plain HTTP on the LAN) and strips trailing slashes and a stray `/api`.
    static func normalizeServerURL(_ input: String) -> URL? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !text.contains(" ") else { return nil }
        if !text.contains("://") { text = "http://" + text }
        while text.hasSuffix("/") { text.removeLast() }
        if text.lowercased().hasSuffix("/api") { text.removeLast(4) }
        guard let url = URL(string: text),
              let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
              let host = url.host(), !host.isEmpty
        else { return nil }
        return url
    }

    /// Checks `GET /api/meta` against this build's API version.
    static func validate(_ meta: ServerMeta) throws {
        guard meta.app == "slopmiles" else { throw APIError.notSlopMiles }
        if apiVersion < meta.minSupportedApiVersion { throw APIError.appTooOld(serverMin: meta.minSupportedApiVersion) }
        if apiVersion > meta.apiVersion { throw APIError.serverTooOld(serverVersion: meta.apiVersion) }
    }
}

// MARK: - Endpoints

nonisolated extension APIClient {
    // Auth

    func meta() async throws -> ServerMeta {
        try await send(.get, "api/meta", timeout: 10)
    }

    func redeemToken(code: String, deviceName: String) async throws -> AuthTokenResponse {
        struct Body: Encodable, Sendable { let code: String; let deviceName: String }
        return try await send(.post, "api/auth/token", body: Body(code: code, deviceName: deviceName))
    }

    func authStatus() async throws -> AuthStatusResponse {
        try await send(.get, "api/auth/status")
    }

    func logout() async throws {
        _ = try await sendRaw(.post, "api/auth/logout")
    }

    // Delta Sync & Content-Addressed Blobs (API v4)

    func deltaSync(_ request: SyncRequest) async throws -> SyncResponse {
        try await send(.post, "api/sync", body: request, timeout: 120)
    }

    func uploadBlob(hash: String, data: Data, contentType: String = "image/jpeg") async throws -> BlobUploadResponse {
        let raw = try await sendBinary(.put, "api/blobs/\(hash)", data: data, contentType: contentType, timeout: 60)
        do {
            return try JSONDecoder().decode(BlobUploadResponse.self, from: raw)
        } catch let error as DecodingError {
            throw APIError.decoding(Self.describe(error))
        }
    }

    func downloadBlob(hash: String) async throws -> Data {
        try await sendRaw(.get, "api/blobs/\(hash)", timeout: 30, accept: "image/*")
    }

    // Settings

    func settings() async throws -> AppSettings {
        if let localStore { return try await localStore.loadSettings(isServerConnected: false) }
        return try await send(.get, "api/settings")
    }

    /// The appearance settings the app can change (`PUT /api/settings` takes partial updates).
    struct AppearancePatch: Encodable, Sendable {
        var themeColor: ThemeColorID?
        var themeMode: String?
    }

    func updateAppearance(_ patch: AppearancePatch) async throws -> AppSettings {
        if let localStore {
            return try await localStore.updateAppearance(themeColor: patch.themeColor, themeMode: patch.themeMode)
        }
        struct Response: Decodable, Sendable { let settings: AppSettings }
        return try await send(.put, "api/settings", body: patch, as: Response.self).settings
    }

    /// `PUT /api/settings` with a partial update.
    func updateSettings(_ patch: SettingsPatch) async throws -> SettingsUpdateResponse {
        if let localStore { return try await localStore.updateSettings(patch) }
        return try await send(.put, "api/settings", body: patch, timeout: 60)
    }

    /// The time zone that days are planned in. A server keeps its own; on this phone it follows the phone.
    func setTimeZone(_ identifier: String) async throws -> AppSettings {
        if let localStore { return try await localStore.setTimeZone(identifier) }
        struct Body: Encodable, Sendable {
            struct Schedule: Encodable, Sendable { let timezone: String }
            let schedule: Schedule
        }
        return try await send(
            .put, "api/settings", body: Body(schedule: .init(timezone: identifier)), as: SettingsUpdateResponse.self
        ).settings
    }

    /// Models the given AI CLI can use (`GET /api/{agy,codex,pi,claude}/models`).
    func providerModels(_ provider: AIProvider) async throws -> ProviderModelsResponse {
        try await send(.get, provider.modelsPath, timeout: 60)
    }

    // AI harnesses

    func harnesses(checkUpdates: Bool = false) async throws -> HarnessesStatusResponse {
        let query = checkUpdates ? [URLQueryItem(name: "checkUpdates", value: "true")] : []
        return try await send(.get, "api/harnesses", query: query, timeout: 30)
    }

    func installHarness(_ provider: AIProvider, select: Bool = false) async throws -> HarnessActionResponse {
        struct Body: Encodable, Sendable { let select: Bool }
        return try await send(.post, "api/harnesses/\(provider.rawValue)/install", body: Body(select: select), timeout: 30)
    }

    func updateHarness(_ provider: AIProvider) async throws -> HarnessActionResponse {
        struct Body: Encodable, Sendable {}
        return try await send(.post, "api/harnesses/\(provider.rawValue)/update", body: Body(), timeout: 30)
    }

    func uninstallHarness(_ provider: AIProvider) async throws -> HarnessActionResponse {
        try await send(.delete, "api/harnesses/\(provider.rawValue)", timeout: 30)
    }

    // VDOT

    func saveVdot(_ update: VdotUpdate) async throws -> VdotRecord? {
        if let localStore { return try await localStore.saveVdot(update) }
        return try await send(.put, "api/vdot", body: update, as: VdotResponse.self).currentVdot
    }

    func clearVdot() async throws {
        if let localStore {
            try await localStore.clearVdot()
            return
        }
        _ = try await sendRaw(.delete, "api/vdot")
    }

    // Signed-in devices

    func authSessions() async throws -> [AuthSessionSummary] {
        struct Response: Decodable, Sendable { let sessions: [AuthSessionSummary] }
        return try await send(.get, "api/auth/sessions", as: Response.self).sessions
    }

    func revokeSession(id: String) async throws -> [AuthSessionSummary] {
        struct Response: Decodable, Sendable { let sessions: [AuthSessionSummary] }
        return try await send(.delete, "api/auth/sessions/\(id)", as: Response.self).sessions
    }

    func revokeOtherSessions() async throws -> [AuthSessionSummary] {
        struct Response: Decodable, Sendable { let sessions: [AuthSessionSummary] }
        return try await send(.post, "api/auth/sessions/revoke-others", as: Response.self).sessions
    }

    /// Permanently deletes runs, plans, reviews, roadmaps, chat, races and notes (`DELETE /api/data`).
    /// Connections, profile and settings stay.
    func deleteAllData() async throws {
        if let localStore {
            try await localStore.deleteAllData()
            return
        }
        _ = try await sendRaw(.delete, "api/data", timeout: 60)
    }

    func schedulerStatus() async throws -> SchedulerStatus {
        try await send(.get, "api/scheduler/status")
    }

    /// `POST /api/reviews/generate`: the weekly review, or the Initial Assessment and first plan
    /// when there are no plans yet. The response comes once the coach is done (minutes); callers
    /// reload plans and roadmaps afterwards rather than decode it.
    func generateReview() async throws {
        struct Body: Encodable, Sendable {}
        _ = try await sendRaw(.post, "api/reviews/generate", body: Body(), timeout: Self.longRunningTimeout)
    }

    // Push notifications

    func pushStatus() async throws -> PushStatusResponse {
        try await send(.get, "api/push/status")
    }

    func updatePushConfig(_ patch: PushConfigPatch) async throws -> PushConfigResponse {
        if let localStore {
            let settings = try await localStore.updatePushConfig(patch)
            let config = settings.notifications ?? PushNotificationConfig(
                workoutsEnabled: true, workoutLeadMinutes: 30, weeklyReviewsEnabled: true, assessmentsEnabled: true, chatRepliesEnabled: true
            )
            return PushConfigResponse(config: config, settings: settings)
        }
        return try await send(.put, "api/push/config", body: patch)
    }

    /// The next two weeks' workout reminders. Only on this phone: a server sends its own.
    func upcomingReminders() async throws -> [UpcomingReminder] {
        if let localStore { return try await localStore.upcomingReminders() }
        struct Response: Decodable, Sendable { let reminders: [UpcomingReminder] }
        let response: Response = try await send(.get, "api/reminders")
        return response.reminders
    }

    /// Registers this phone's APNs device token (`POST /api/push/apns/register`).
    func registerAPNsDevice(token: String, bundleID: String, environment: String) async throws -> APNsRegisterResponse {
        struct Body: Encodable, Sendable { let deviceToken: String; let bundleId: String; let environment: String }
        return try await send(.post, "api/push/apns/register", body: Body(deviceToken: token, bundleId: bundleID, environment: environment))
    }

    func unregisterAPNsDevice(token: String) async throws -> [PushDevice] {
        struct Body: Encodable, Sendable { let deviceToken: String }
        return try await send(.post, "api/push/apns/unregister", body: Body(deviceToken: token), as: PushDevicesResponse.self).subscriptions
    }

    /// Sends a test notification to one device, or to every device when `deviceID` is nil.
    func sendTestPush(deviceID: String?) async throws -> PushTestResult {
        struct Body: Encodable, Sendable { let id: String? }
        return try await send(.post, "api/push/test", body: Body(id: deviceID), timeout: 45)
    }

    /// Removes a browser or phone from push notifications.
    func deletePushDevice(id: String) async throws -> [PushDevice] {
        try await send(.delete, "api/push/subscriptions/\(id)", as: PushDevicesResponse.self).subscriptions
    }

    // Reports & workouts

    func unread() async throws -> UnreadItems {
        if let localStore { return try await localStore.loadUnread() }
        return try await send(.get, "api/unread")
    }

    func markReportRead(id: String) async throws -> UnreadItems {
        if let localStore { return try await localStore.loadUnread() }
        return try await send(.post, "api/reports/\(id)/read")
    }

    func markAssessmentRead(id: String) async throws -> UnreadItems {
        if let localStore { return try await localStore.loadUnread() }
        return try await send(.post, "api/assessments/\(id)/read")
    }

    func reports() async throws -> [WeeklyReport] {
        if let localStore { return try await localStore.loadReports() }
        return try await send(.get, "api/reports", timeout: 60, as: ReportsResponse.self).reports
    }

    func report(id: String) async throws -> WeeklyReport {
        if let localStore {
            guard let found = try await localStore.loadReports().first(where: { $0.id == id }) else {
                throw APIError.server(status: 404, message: String(localized: "Report not found."))
            }
            return found
        }
        return try await send(.get, "api/reports/\(id)", as: ReportResponse.self).report
    }

    struct WorkoutPatch: Encodable, Sendable {
        enum TimeChange: Sendable {
            /// Local 24h "HH:MM".
            case set(String)
            /// Back to the weekday's default time (sent as `null`).
            case reset
        }

        var completed: Bool?
        var strengthCompleted: Bool?
        var athleteNotes: String?
        var scheduledTime: TimeChange?

        private enum CodingKeys: String, CodingKey {
            case completed, strengthCompleted, athleteNotes, scheduledTime
        }

        func encode(to encoder: any Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encodeIfPresent(completed, forKey: .completed)
            try container.encodeIfPresent(strengthCompleted, forKey: .strengthCompleted)
            try container.encodeIfPresent(athleteNotes, forKey: .athleteNotes)
            switch scheduledTime {
            case .set(let time): try container.encode(time, forKey: .scheduledTime)
            case .reset: try container.encodeNil(forKey: .scheduledTime)
            case nil: break
            }
        }
    }

    func updateWorkout(reportID: String, workoutID: String, patch: WorkoutPatch) async throws -> WeeklyReport {
        if let localStore { return try await localStore.updateWorkout(reportID: reportID, workoutID: workoutID, patch: patch) }
        return try await send(.patch, "api/reports/\(reportID)/workouts/\(workoutID)", body: patch, as: ReportResponse.self).report
    }

    /// How hard the workout's matched run was compared with its plan. The server remembers answers.
    func workoutEffort(reportID: String, workoutID: String) async throws -> WorkoutEffort? {
        if localStore != nil { return nil }
        return try await send(.get, "api/reports/\(reportID)/workouts/\(workoutID)/effort", as: WorkoutEffortResponse.self).effort
    }

    /// What was run for each step of a structured workout.
    func workoutComparison(reportID: String, workoutID: String) async throws -> WorkoutComparisonResponse {
        if localStore != nil { return WorkoutComparisonResponse(comparison: nil) }
        return try await send(
            .get, "api/reports/\(reportID)/workouts/\(workoutID)/comparison", as: WorkoutComparisonResponse.self
        )
    }

    /// The steps of a workout started by itself, next to what was run for each.
    func workoutComparison(runID: String) async throws -> WorkoutComparisonResponse {
        if localStore != nil { return WorkoutComparisonResponse(comparison: nil) }
        return try await send(.get, "api/runs/\(runID)/comparison", as: WorkoutComparisonResponse.self)
    }

    func answerFollowUps(reportID: String, answers: [String: String], updatePlan: Bool) async throws -> FollowUpAnswersResponse {
        struct Answer: Encodable, Sendable { let questionId: String; let answer: String }
        struct Body: Encodable, Sendable { let answers: [Answer]; let updatePlan: Bool }
        let body = Body(
            answers: answers.map { Answer(questionId: $0.key, answer: $0.value) }.sorted { $0.questionId < $1.questionId },
            updatePlan: updatePlan
        )
        return try await send(.post, "api/reports/\(reportID)/follow-up-answers", body: body)
    }

    private struct RunCorrectionBody: Encodable, Sendable {
        var distanceMeters: Double
        var reason: String?
    }

    /// Saves a manual distance correction for a synced run (keeping original watch data).
    func saveRunCorrection(runID: String, distanceMeters: Double, reason: String? = nil) async throws -> RunCorrectionDeleteResponse {
        if let localStore {
            let res = try await localStore.saveRunCorrection(runID: runID, distanceMeters: distanceMeters, reason: reason)
            return RunCorrectionDeleteResponse(ok: true, runs: res.runs, updatedReports: res.reports, autoAmendmentStarted: false)
        }
        return try await send(
            .put,
            "api/run-corrections/\(runID)",
            body: RunCorrectionBody(distanceMeters: distanceMeters, reason: reason),
            timeout: 60
        )
    }

    /// Reverts a correction of a synced run to the original data.
    func deleteRunCorrection(runID: String) async throws -> RunCorrectionDeleteResponse {
        if let localStore {
            let res = try await localStore.deleteRunCorrection(runID: runID)
            return RunCorrectionDeleteResponse(ok: true, runs: res.runs, updatedReports: res.reports, autoAmendmentStarted: false)
        }
        return try await send(.delete, "api/run-corrections/\(runID)", timeout: 60)
    }

    func calendarExport(reportID: String) async throws -> Data {
        if let localStore { return try await localStore.buildICS(reportID: reportID) }
        return try await sendRaw(.get, "api/reports/\(reportID)/export.ics", accept: "text/calendar")
    }

    // Runs

    func runs(limit: Int = 2000) async throws -> RunsResponse {
        if let localStore { return try await localStore.loadRuns(limit: limit) }
        return try await send(.get, "api/runs", query: [URLQueryItem(name: "limit", value: String(limit))], timeout: 60)
    }

    /// Refreshes the server's synced runs from what the data source has uploaded.
    func syncLiveRuns() async throws -> LiveRunsResponse {
        if let localStore {
            try await localStore.recomputeWorkoutMatches()
            let settings = try await localStore.loadSettings()
            return LiveRunsResponse(source: settings.dataSource, fetchedAt: LocalDatabase.isoNow(), fromCache: true, autoAmendmentStarted: false)
        }
        return try await send(.get, "api/runs/live", query: [URLQueryItem(name: "force", value: "true")], timeout: 120)
    }

    // Garmin Connect

    func garminStatus() async throws -> GarminStatus {
        try await send(.get, "api/garmin/status", as: GarminStatusResponse.self).status
    }

    /// Garmin checks the key before the server stores it.
    func garminConnect(apiKey: String, enable: Bool = true) async throws -> GarminStateResponse {
        struct Body: Encodable, Sendable {
            let apiKey: String
            let enable: Bool
        }
        return try await send(
            .post,
            "api/garmin/connect",
            body: Body(apiKey: apiKey, enable: enable),
            timeout: 60
        )
    }

    func garminDisconnect() async throws -> GarminStateResponse {
        struct Body: Encodable, Sendable {}
        return try await send(.post, "api/garmin/disconnect", body: Body(), timeout: 30)
    }

    func garminSync(fullHistory: Bool = false) async throws -> GarminSyncResponse {
        struct Body: Encodable, Sendable { let fullHistory: Bool }
        return try await send(.post, "api/garmin/sync", body: Body(fullHistory: fullHistory), timeout: 180)
    }

    func deleteGarminData() async throws -> GarminStateResponse {
        try await send(.delete, "api/garmin/data", timeout: 60)
    }

    private struct NoteBody: Encodable, Sendable { let content: String }

    func addRunNote(runID: String, content: String) async throws -> [RunNote] {
        if let localStore { return try await localStore.addRunNote(runID: runID, content: content) }
        return try await send(.post, "api/runs/\(runID)/notes", body: NoteBody(content: content), as: RunNotesResponse.self).notes
    }

    func updateRunNote(id: String, content: String) async throws -> [RunNote] {
        if let localStore { return try await localStore.updateRunNote(id: id, content: content) }
        return try await send(.put, "api/run-notes/\(id)", body: NoteBody(content: content), as: RunNotesResponse.self).notes
    }

    func deleteRunNote(id: String) async throws -> [RunNote] {
        if let localStore { return try await localStore.deleteRunNote(id: id) }
        return try await send(.delete, "api/run-notes/\(id)", as: RunNotesResponse.self).notes
    }

    // Shoes

    func shoes() async throws -> [Shoe] {
        if let localStore { return try await localStore.loadShoes() }
        return try await send(.get, "api/shoes", as: ShoesResponse.self).shoes
    }

    func createShoe(_ draft: ShoeDraft) async throws -> [Shoe] {
        if let localStore { return try await localStore.createShoe(draft) }
        return try await send(.post, "api/shoes", body: draft, timeout: 60, as: ShoeMutationResponse.self).shoes
    }

    func updateShoe(id: String, _ draft: ShoeDraft) async throws -> [Shoe] {
        if let localStore { return try await localStore.updateShoe(id: id, draft) }
        return try await send(.put, "api/shoes/\(id)", body: draft, timeout: 60, as: ShoeMutationResponse.self).shoes
    }

    /// Sets the rotation order: every shoe's ID, first to last.
    func reorderShoes(_ shoeIDs: [String]) async throws -> [Shoe] {
        if let localStore { return try await localStore.reorderShoes(shoeIDs) }
        struct Body: Encodable, Sendable { let shoeIds: [String] }
        return try await send(.put, "api/shoes/order", body: Body(shoeIds: shoeIDs), as: ShoesResponse.self).shoes
    }

    func deleteShoe(id: String) async throws -> RunShoeResponse {
        if let localStore { return try await localStore.deleteShoe(id: id) }
        return try await send(.delete, "api/shoes/\(id)")
    }

    func uploadShoeImage(id: String, imageData: Data, contentType: String = "image/jpeg") async throws -> ShoeMutationResponse {
        if let localStore {
            let shoes = try await localStore.uploadShoeImage(id: id, imageData: imageData)
            return ShoeMutationResponse(shoe: shoes.first { $0.id == id }, shoes: shoes)
        }
        let data = try await sendBinary(.put, "api/shoes/\(id)/image", data: imageData, contentType: contentType)
        do {
            return try JSONDecoder().decode(ShoeMutationResponse.self, from: data)
        } catch let error as DecodingError {
            throw APIError.decoding(Self.describe(error))
        }
    }

    func deleteShoeImage(id: String) async throws -> ShoeMutationResponse {
        if let localStore {
            let shoes = try await localStore.deleteShoeImage(id: id)
            return ShoeMutationResponse(shoe: shoes.first { $0.id == id }, shoes: shoes)
        }
        return try await send(.delete, "api/shoes/\(id)/image")
    }

    func shoeImageData(id: String, version: String?) async throws -> Data {
        if let localStore {
            guard let data = try await localStore.shoeImageData(id: id) else {
                throw APIError.server(status: 404, message: String(localized: "Shoe image not found"))
            }
            return data
        }
        let query = version.map { [URLQueryItem(name: "v", value: $0)] } ?? []
        return try await sendRaw(.get, "api/shoes/\(id)/image", query: query, timeout: 30, accept: "image/*")
    }

    func setRunShoe(runID: String, shoeID: String?) async throws -> RunShoeResponse {
        if let localStore { return try await localStore.setRunShoe(runID: runID, shoeID: shoeID) }
        struct Body: Encodable, Sendable {
            let shoeId: String?
            private enum CodingKeys: String, CodingKey { case shoeId }
            func encode(to encoder: any Encoder) throws {
                var container = encoder.container(keyedBy: CodingKeys.self)
                if let shoeId {
                    try container.encode(shoeId, forKey: .shoeId)
                } else {
                    try container.encodeNil(forKey: .shoeId)
                }
            }
        }
        return try await send(.put, "api/runs/\(runID)/shoe", body: Body(shoeId: shoeID))
    }

    // Apple Health

    func appleHealthStatus() async throws -> AppleHealthStatusResponse {
        if let localStore { return AppleHealthStatusResponse(status: try await localStore.appleHealthStatus()) }
        return try await send(.get, "api/apple-health/status")
    }

    /// Uploads workouts and daily metrics. Batches with time series can be a few megabytes.
    func appleHealthSync(_ request: AppleHealthSyncRequest) async throws -> AppleHealthSyncResponse {
        if let localStore { return try await localStore.ingestAppleHealth(request) }
        return try await send(.post, "api/apple-health/sync", body: request, timeout: 180)
    }

    func disableAppleHealth(deviceID: String?) async throws -> AppleHealthStateResponse {
        if let localStore {
            return AppleHealthStateResponse(status: try await localStore.appleHealthStatus(), settings: try await localStore.loadSettings())
        }
        struct Body: Encodable, Sendable { var deviceId: String? }
        return try await send(.post, "api/apple-health/disable", body: Body(deviceId: deviceID))
    }

    func deleteAppleHealthData() async throws -> AppleHealthStateResponse {
        if let localStore { return try await localStore.deleteAppleHealthData() }
        return try await send(.delete, "api/apple-health/data")
    }

    // Roadmaps

    func roadmaps() async throws -> RoadmapsResponse {
        if let localStore {
            let pair = try await localStore.loadRoadmapsAndAssessments()
            return RoadmapsResponse(roadmaps: pair.roadmaps, assessments: pair.assessments)
        }
        return try await send(.get, "api/roadmaps")
    }

    // Fitness

    func fitness() async throws -> FitnessResponse {
        if let localStore { return try await localStore.loadFitness() }
        return try await send(.get, "api/fitness")
    }

    // Measured courses

    func courses() async throws -> [MeasuredCourse] {
        if let localStore { return try await localStore.loadCourses() }
        return try await send(.get, "api/courses", as: CoursesResponse.self).courses
    }

    func createCourse(_ draft: CourseDraft) async throws -> [MeasuredCourse] {
        if let localStore { return try await localStore.createCourse(draft) }
        return try await send(.post, "api/courses", body: draft, as: CoursesResponse.self).courses
    }

    func updateCourse(id: String, _ draft: CourseDraft) async throws -> [MeasuredCourse] {
        if let localStore { return try await localStore.updateCourse(id: id, draft) }
        return try await send(.put, "api/courses/\(id)", body: draft, as: CoursesResponse.self).courses
    }

    func deleteCourse(id: String) async throws -> [MeasuredCourse] {
        if let localStore { return try await localStore.deleteCourse(id: id) }
        return try await send(.delete, "api/courses/\(id)", as: CoursesResponse.self).courses
    }

    // Planning by hand

    /// Changes days of the plan, all or none (`PUT /api/plan-days`), and gives back every plan.
    func changePlanDays(_ days: [PlanDayChange]) async throws -> [WeeklyReport] {
        if let localStore { return try await localStore.changePlanDays(days) }
        struct Body: Encodable, Sendable { let days: [PlanDayChange] }
        struct Response: Decodable, Sendable { let reports: [WeeklyReport] }
        return try await send(.put, "api/plan-days", body: Body(days: days), as: Response.self).reports
    }

    // Saved workouts

    func savedWorkouts() async throws -> [SavedWorkout] {
        if let localStore { return try await localStore.db.listSavedWorkouts() }
        return try await send(.get, "api/saved-workouts", as: SavedWorkoutsResponse.self).workouts
    }

    /// Creates it, or replaces the one with its ID.
    func saveWorkout(_ saved: SavedWorkout) async throws -> [SavedWorkout] {
        if let localStore {
            try await localStore.db.saveSavedWorkout(saved, markDirty: true)
            return try await localStore.db.listSavedWorkouts()
        }
        struct Body: Encodable, Sendable { let workout: WorkoutTemplate; let lastUsedAt: String? }
        return try await send(
            .put, "api/saved-workouts/\(saved.id)", body: Body(workout: saved.workout, lastUsedAt: saved.lastUsedAt),
            as: SavedWorkoutsResponse.self
        ).workouts
    }

    func deleteSavedWorkout(id: String) async throws -> [SavedWorkout] {
        if let localStore {
            try await localStore.db.deleteSavedWorkout(id: id, recordTombstone: true)
            return try await localStore.db.listSavedWorkouts()
        }
        return try await send(.delete, "api/saved-workouts/\(id)", as: SavedWorkoutsResponse.self).workouts
    }

    // Races

    func races() async throws -> [RaceEvent] {
        if let localStore { return try await localStore.loadRaces() }
        return try await send(.get, "api/races", as: RacesResponse.self).races
    }

    func createRace(_ draft: RaceDraft) async throws -> [RaceEvent] {
        if let localStore { return try await localStore.createRace(draft) }
        return try await send(.post, "api/races", body: draft, as: RacesResponse.self).races
    }

    func updateRace(id: String, _ draft: RaceDraft) async throws -> [RaceEvent] {
        if let localStore { return try await localStore.updateRace(id: id, draft) }
        return try await send(.put, "api/races/\(id)", body: draft, as: RacesResponse.self).races
    }

    func deleteRace(id: String) async throws -> [RaceEvent] {
        if let localStore { return try await localStore.deleteRace(id: id) }
        return try await send(.delete, "api/races/\(id)", as: RacesResponse.self).races
    }

    // Coach

    func coachChat(sessionID: String?) async throws -> CoachChatResponse {
        let query = sessionID.map { [URLQueryItem(name: "sessionId", value: $0)] } ?? []
        return try await send(.get, "api/coach/chat", query: query)
    }

    /// The conversation list alone.
    func coachSessions() async throws -> [CoachChatSession] {
        try await send(.get, "api/coach/sessions", as: CoachSessionsResponse.self).sessions
    }

    func markSessionRead(id: String) async throws {
        _ = try await send(.post, "api/coach/sessions/\(id)/read", as: CoachSessionsResponse.self)
    }

    /// The coach works on the newest plan.
    func sendCoachMessage(_ message: String, sessionID: String?, turnID: String) async throws -> SendCoachMessageResponse {
        // `tracksUnread`: replies start unread, since this app marks them read (`markSessionRead`).
        struct Body: Encodable, Sendable { let message: String; let sessionId: String?; let turnId: String; let tracksUnread = true }
        return try await send(
            .post, "api/coach/chat",
            body: Body(message: message, sessionId: sessionID, turnId: turnID),
            timeout: Self.longRunningTimeout
        )
    }

    /// Nil when the turn has ended, or the server hasn't received it yet.
    func coachTurn(id: String) async throws -> CoachTurnProgress? {
        try await send(.get, "api/coach/chat/turns/\(id)", as: CoachTurnResponse.self).turn
    }

    func stopCoachTurn(id: String) async throws {
        struct Response: Decodable, Sendable { let stopped: Bool }
        _ = try await send(.post, "api/coach/chat/turns/\(id)/stop", as: Response.self)
    }

    func applyProposal(messageID: String) async throws -> ApplyProposalResponse {
        try await send(.post, "api/coach/chat/messages/\(messageID)/apply", timeout: Self.longRunningTimeout)
    }

    func discardProposal(messageID: String) async throws -> CoachChatMessage {
        try await send(.post, "api/coach/chat/messages/\(messageID)/discard", as: MessageResponse.self).message
    }

    func setSessionArchived(id: String, archived: Bool) async throws -> [CoachChatSession] {
        struct Body: Encodable, Sendable { let archived: Bool }
        return try await send(.patch, "api/coach/sessions/\(id)", body: Body(archived: archived), as: CoachSessionsResponse.self).sessions
    }

    func renameSession(id: String, title: String) async throws -> [CoachChatSession] {
        struct Body: Encodable, Sendable { let title: String }
        return try await send(.patch, "api/coach/sessions/\(id)", body: Body(title: title), as: CoachSessionsResponse.self).sessions
    }

    func deleteSession(id: String) async throws -> [CoachChatSession] {
        try await send(.delete, "api/coach/sessions/\(id)", as: CoachSessionsResponse.self).sessions
    }

    func memories() async throws -> CoachMemoriesResponse {
        try await send(.get, "api/coach/memories", as: CoachMemoriesResponse.self)
    }

    func createMemory(content: String, category: String) async throws -> CoachMemoriesResponse {
        struct Body: Encodable, Sendable { let content: String; let category: String }
        return try await send(.post, "api/coach/memories", body: Body(content: content, category: category), as: CoachMemoriesResponse.self)
    }

    func updateMemory(id: String, content: String, category: String) async throws -> CoachMemoriesResponse {
        struct Body: Encodable, Sendable { let content: String; let category: String }
        return try await send(.put, "api/coach/memories/\(id)", body: Body(content: content, category: category), as: CoachMemoriesResponse.self)
    }

    func deleteMemory(id: String) async throws -> CoachMemoriesResponse {
        try await send(.delete, "api/coach/memories/\(id)", as: CoachMemoriesResponse.self)
    }

    func restoreMemory(id: String) async throws -> CoachMemoriesResponse {
        try await send(.post, "api/coach/memories/\(id)/restore", as: CoachMemoriesResponse.self)
    }
}
