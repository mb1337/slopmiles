import Foundation
import Testing
@testable import SlopMiles

@Suite("App session")
@MainActor
struct AppSessionTests {
    @Test func aRefusedReviewStopsWatchingAndCanBeRetried() async {
        let (session, server) = makeSession("refused")
        server.set("POST /api/reviews/generate", status: 400, #"{"error":"No AI CLI is installed."}"#)

        await session.runReview()
        #expect(session.reviewError == "No AI CLI is installed.")
        #expect(!session.isGenerating)
        #expect(!session.isWatchingGeneration)

        await session.runReview()
        #expect(server.count("POST /api/reviews/generate") == 2)
    }

    @Test func aFinishedReviewReloadsRunsAndSettings() async {
        let (session, server) = makeSession("finished")
        server.set("POST /api/reviews/generate", "{}")

        await session.runReview()
        #expect(session.reviewError == nil)
        #expect(!session.isGenerating)
        #expect(!session.isWatchingGeneration)
        for path in ["settings", "runs", "reports", "roadmaps"] {
            #expect(server.count("GET /api/\(path)") == 1, "\(path)")
        }
    }

    /// The server refuses a review while it's amending a plan; the app follows the amendment.
    @Test(.timeLimit(.minutes(1)), arguments: ["amendment", "auto_amendment"])
    func amendmentFailuresAreShown(kind: String) async throws {
        let (session, server) = makeSession("busy-\(kind.replacingOccurrences(of: "_", with: "-"))")
        server.set("POST /api/reviews/generate", status: 400, #"{"error":"A review or assessment is already in progress."}"#)
        server.set("GET /api/scheduler/status", """
        {"enabled":true,"isRunningNow":true,"recentLogs":[],"cronExpression":"",
         "activeJob":{"id":"j1","kind":"\(kind)","startedAt":"2026-12-14T00:00:00Z"}}
        """)
        await session.runReview()
        #expect(session.generationJob?.id == "j1")
        #expect(session.isWatchingGeneration)

        // Let the watcher see the job before it ends.
        let seen = server.count("GET /api/scheduler/status")
        while server.count("GET /api/scheduler/status") <= seen { try await Task.sleep(for: .milliseconds(20)) }
        server.set("GET /api/scheduler/status", """
        {"enabled":true,"isRunningNow":false,"recentLogs":[],"cronExpression":"",
         "lastCompletedJob":{"id":"j1","kind":"\(kind)","startedAt":"","finishedAt":"","status":"error","message":"Codex timed out"}}
        """)
        while session.isWatchingGeneration { try await Task.sleep(for: .milliseconds(20)) }
        #expect(session.amendmentError == "Codex timed out")
        #expect(!session.isGenerating)
        #expect(server.count("GET /api/runs") == 1)
        #expect(server.count("GET /api/settings") == 1)
    }

    @Test func syncProblemsLastUntilASyncWorks() async throws {
        let (session, server) = makeSession("sync")
        server.set("GET /api/runs/live", status: 502, #"{"error":"Server is down"}"#)
        await #expect(throws: APIError.self) { try await session.syncRuns() }
        #expect(session.lastSyncError == "Server is down")
        #expect(session.hasSyncProblem)

        // Loading plans works, but the runs are still out of date.
        await session.loadReports()
        #expect(session.hasSyncProblem)

        server.set("GET /api/runs/live", #"{"source":"demo","fetchedAt":"2026-12-14T00:00:00Z"}"#)
        try await session.syncRuns()
        #expect(!session.hasSyncProblem)

        server.set("GET /api/reports", status: 500, #"{"error":"Offline"}"#)
        await session.loadReports()
        #expect(session.hasSyncProblem)
    }

    @Test func roadmapLoadFailuresLastUntilALoadWorks() async {
        let (session, server) = makeSession("roadmaps")
        server.set("GET /api/roadmaps", status: 500, #"{"error":"Offline"}"#)
        await session.loadRoadmaps()
        #expect(session.hasLoadedRoadmaps)
        #expect(session.roadmapsLoadError == "Offline")

        server.set("GET /api/roadmaps", #"{"roadmaps":[]}"#)
        await session.loadRoadmaps()
        #expect(session.roadmapsLoadError == nil)
    }

    @Test func raceLoadFailuresLastUntilTheListIsCurrent() async throws {
        let (session, server) = makeSession("races")
        let list = #"{"races":[{"id":"r1","name":"Lakefront Half","date":"2027-03-06","distance":"Half Marathon","createdAt":""}]}"#
        #expect(!session.hasLoadedRaces)
        server.set("GET /api/races", status: 500, #"{"error":"Offline"}"#)
        await session.loadRaces()
        #expect(session.hasLoadedRaces)
        #expect(session.racesLoadError == "Offline")

        server.set("GET /api/races", list)
        await session.loadRaces()
        #expect(session.racesLoadError == nil)
        #expect(session.races.map(\.id) == ["r1"])

        // A failed refresh keeps the races it had, and a saved race returns the current list.
        server.set("GET /api/races", status: 500, #"{"error":"Offline"}"#)
        await session.loadRaces()
        #expect(session.racesLoadError == "Offline")
        #expect(session.races.map(\.id) == ["r1"])
        server.set("POST /api/races", list)
        try await session.saveRace(RaceDraft(date: "2027-03-06"), id: nil)
        #expect(session.racesLoadError == nil)
    }

    @Test func usesTheServersTimeZoneOnceSettingsLoad() async {
        let (session, _) = makeSession("zone")
        #expect(session.timeZone == .current)
        await session.loadSettings()
        #expect(session.timeZone.identifier == "Pacific/Kiritimati")
        #expect(session.today == DateFormatting.today(in: session.timeZone))
    }

    @Test func loadsWorkoutEffort() async throws {
        let (session, server) = makeSession("effort")
        let route = "GET /api/reports/r1/workouts/w1/effort"
        func load() async throws -> WorkoutEffort? {
            try await session.call { try await $0.workoutEffort(reportID: "r1", workoutID: "w1") }
        }
        server.set(route, #"{"effort":{"score":3.2,"confidence":0.81}}"#)
        #expect(try await load()?.verdict == .littleHarder)

        // Scoring is off on the server.
        server.set(route, #"{"effort":null}"#)
        #expect(try await load() == nil)

        server.set(route, status: 502, #"{"error":"Google is down"}"#)
        await #expect(throws: APIError.server(status: 502, message: "Google is down")) { try await load() }
    }

    /// A note from the watch is often there before its run, and there's no other copy of it.
    @Test func aWatchNoteWaitsForItsRun() async throws {
        let link = WatchLink()
        let (session, server) = StubServer.makeSession("watch-note", watchLink: link)
        let start = try #require(DateFormatting.parseTimestamp("2026-12-14T07:00:00Z")).addingTimeInterval(0.6)
        let note = WatchNote(text: "Calf was tight", workoutStart: start, isStrength: false, workoutID: "w1", receivedAt: .now)
        link.pendingNotes = [note]
        defer { link.pendingNotes = [] }
        func isPending() -> Bool { !link.pendingNotes.isEmpty }
        func setRun(at start: String) {
            server.set("GET /api/runs", """
            {"source":"apple_health","totalCount":1,"runs":[{"id":"run1","name":"Run","sportType":"Run","startDate":"\(start)",
             "distanceMeters":5000,"movingTimeSeconds":1500,"elapsedTimeSeconds":1500,"totalElevationGainMeters":0,
             "averageSpeedMps":3.3,"source":"apple_health"}]}
            """)
        }
        let route = "POST /api/runs/run1/notes"

        setRun(at: "2026-12-13T07:00:00Z")
        try await session.loadRuns()
        #expect(isPending() && server.count(route) == 0)

        setRun(at: "2026-12-14T07:00:00Z")
        server.fail(route, URLError(.notConnectedToInternet))
        try await session.loadRuns()
        #expect(isPending() && server.count(route) == 1)

        server.set(route, status: 201, """
        {"notes":[{"id":"n1","runId":"run1","content":"Calf was tight","source":"manual","createdAt":"2026-12-14T08:00:00Z","updatedAt":"2026-12-14T08:00:00Z"}]}
        """)
        try await session.loadRuns()
        #expect(!isPending() && session.runs.first?.notes?.map(\.content) == ["Calf was tight"])
        #expect(try server.sent(route, as: [String: String].self) == ["content": "Calf was tight"])

        // Strength, and a run that can't come in, go with the planned workout.
        var strength = note
        strength.isStrength = true
        #expect(strength.place(in: session.runs, dataSource: "apple_health") == .workout(id: "w1"))
        #expect(note.place(in: [], dataSource: "garmin") == .workout(id: "w1"))
        #expect(note.place(in: [], dataSource: "apple_health", now: .now + 4 * 86400) == .workout(id: "w1"))
        #expect(note.place(in: [], dataSource: "apple_health", now: .now + 31 * 86400) == .nowhere)
    }

    private func makeSession(_ name: String) -> (AppSession, StubServer) { StubServer.makeSession(name) }
}

@Suite("Run sources and time zones")
struct RunSourceTests {
    private func run(_ id: String, source: String, start: String = "2026-12-09T13:00:00Z", local: String? = "2026-12-09T07:00:00Z") -> SyncedRun {
        SyncedRun(
            id: id, name: id, sportType: "Run", startDate: start, startDateLocal: local,
            distanceMeters: 8000, movingTimeSeconds: 2400, elapsedTimeSeconds: 2400,
            totalElevationGainMeters: 30, averageSpeedMps: 3.33, source: source
        )
    }

    @Test func startTimeIsTheRunsOwnClock() throws {
        let newYork = try #require(TimeZone(identifier: "America/New_York"))
        #expect(run("own", source: "demo").localTime(in: newYork) == "07:00")
        #expect(run("zone", source: "apple_health", local: nil).localTime(in: newYork) == "08:00")
        #expect(run("day", source: "demo", local: "2026-12-09").localTime(in: newYork) == nil)
    }

    /// Demo runs and Apple Health runs are never mixed.
    @Test(arguments: ["apple_health", "demo"])
    func countsOnlyRunsFromTheActiveSource(source: String) throws {
        let runs = ["apple_health", "demo"].map { run($0, source: $0) }
        let weeks = TrainingWeekBuilder.build(
            reports: [], runs: runs, races: [], today: "2026-12-10", reviewDayOfWeek: 0, dataSource: source
        )
        #expect(weeks.flatMap(\.runs).map(\.id) == [source])

        let roadmap = try JSONDecoder().decode(MacrocycleRoadmap.self, from: Data("""
        {"id":"r1","createdAt":"2026-12-01T00:00:00Z","generatorMode":"ai","modelUsed":"m",
         "title":"T","summary":"","startDate":"2026-12-07","endDate":"2027-02-28","phases":[]}
        """.utf8))
        let cycle = RoadmapCycle.build(roadmaps: [roadmap], assessments: [], dataSource: source, today: "2026-12-10")[0]
        #expect(cycle.stats(runs: runs, dataSource: source, today: "2026-12-10").runsCount == 1)
    }

    @Test func runDaysFallBackToTheServersTimeZone() throws {
        let chicago = try #require(TimeZone(identifier: "America/Chicago"))
        let tokyo = try #require(TimeZone(identifier: "Asia/Tokyo"))
        let unknown = run("r", source: "demo", start: "2026-12-10T03:00:00Z", local: nil)
        #expect(unknown.localDay(in: chicago) == "2026-12-09")
        #expect(unknown.localDay(in: tokyo) == "2026-12-10")
        // A known wall clock wins, so runs while traveling keep their day.
        #expect(run("r", source: "demo").localDay(in: tokyo) == "2026-12-09")
    }
}

@Suite("Syncing with a server, and without one")
struct SyncTransportTests {
    private struct Sent: Decodable { var cursor: Int; var changes: SyncMutationBatch }

    /// Apple Health and the watch stay on, or off, as they were on the server.
    @Test func leavingAServerKeepsHealthAndWatchAsTheyWere() throws {
        let name = "slopmiles-leave-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: name))
        let folder = URL.temporaryDirectory.appending(path: name, directoryHint: .isDirectory)
        defer {
            defaults.removePersistentDomain(forName: name)
            try? FileManager.default.removeItem(at: folder)
        }
        let phone = APIClient.localBaseURL
        let keys = { (url: URL) in ["appleHealth", "watchWorkouts"].map { "\($0).\(url.absoluteString).enabled" } }
        for isOn in [true, false] {
            let server = try #require(URL(string: "https://gone-\(isOn).test"))
            defaults.set(server.absoluteString, forKey: "serverURL")
            for key in keys(server) { defaults.set(isOn, forKey: key) }
            for key in keys(phone) { defaults.set(!isOn, forKey: key) }
            let store = LocalTrainingStore(db: LocalDatabase(folder: folder))
            AppModel(defaults: defaults, localStore: store, sync: SyncCoordinator(store: store)).useWithoutServer()
            #expect(keys(phone).allSatisfy { defaults.bool(forKey: $0) == isOn })
        }
    }

    /// A server this device doesn't know gets everything, and one that can't be reached isn't connected to.
    @Test func theFirstSyncWithAServerSendsEverything() async throws {
        let folder = URL.temporaryDirectory.appending(path: "slopmiles-first-sync-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = LocalTrainingStore(db: LocalDatabase(folder: folder))
        _ = try await store.createRace(RaceDraft(name: "Race", date: "2027-05-01"))
        let deleted = try await store.createRace(RaceDraft(name: "Gone", date: "2027-06-01")).last
        // As another server left it.
        try await store.db.markSent(try await store.db.collectDirtyMutations())
        try await store.db.setServerCursor(50)
        try await store.db.setSyncMetaString("server_url", "https://other.test")
        _ = try await store.deleteRace(id: #require(deleted).id)

        let server = StubServer(host: "first-sync.test")
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        let client = APIClient(baseURL: URL(string: "https://first-sync.test")!, token: "t", session: URLSession(configuration: configuration))
        let route = "POST /api/sync"
        server.fail(route, URLError(.timedOut))
        let coordinator = SyncCoordinator(store: store)
        await #expect(throws: APIError.self) { try await coordinator.transitionToServer(client: client) }
        #expect(coordinator.transport == .none)
        #expect(await coordinator.knowsServer(client) == false)

        var answer = #"{"cursor":7,"serverTime":"","tombstones":[],"conflicts":[],"serverState":{"coachEnabled":true,"dataSource":"apple_health","garminConnected":false,"onboardingCompleted":true},"upserts":{"plannedWorkouts":[],"savedWorkouts":[],"shoes":[],"courses":[],"races":[],"vdotEntries":[],"runShoes":[],"runNotes":[],"runCorrections":[],"activityRuns":[],"activityOthers":[],"dailyMetrics":[],"weeklyReviews":[],"assessments":[],"roadmaps":[],"coachMemories":[],"coachChatSessions":[],"coachChatMessages":[]}}"#
        server.set(route, answer)
        let backend = ServerSyncBackend(store: store)
        try await backend.sync(client: client, deviceId: nil)
        var sent = try server.sent(route, as: Sent.self)
        #expect(sent.cursor == 0)
        #expect(sent.changes.races?.map(\.name) == ["Race"])
        #expect(sent.changes.tombstones == nil)

        try await backend.sync(client: client, deviceId: nil)
        sent = try server.sent(route, as: Sent.self)
        #expect(sent.cursor == 7)
        #expect(sent.changes.isEmpty)

        // The server started over with an empty database: retry drops old coach copies and sends no tombstones.
        let staleReview = SyncWeeklyReview(
            id: "old-coach-review", createdAt: "2026-12-01T00:00:00Z", amendedAt: nil, assessmentId: nil,
            weekStartDate: "2026-11-23", weekEndDate: "2026-11-29", planStartDate: "2026-11-30", planEndDate: "2026-12-06",
            dataSource: "apple_health", generatorMode: "codex", modelUsed: "test", triggerType: "manual",
            runsCount: 0, totalDistanceKm: 0, totalMovingSeconds: 0, totalElevationMeters: 0, avgHeartrate: nil,
            reviewMarkdown: "old", nextWeekTargetDistanceKm: nil, nextWeekTargetMinutes: nil, followUpQuestions: nil,
            planVdot: nil, unread: false
        )
        try await store.db.saveWeeklyReview(staleReview)
        let extra = try await store.createRace(RaceDraft(name: "DeletedBeforeReset", date: "2027-07-01")).last
        try await store.db.markSent(try await store.db.collectDirtyMutations())
        _ = try await store.deleteRace(id: #require(extra).id)
        answer.replace(#""cursor":7"#, with: #""cursor":2"#)
        server.set(route, answer)
        try await backend.sync(client: client, deviceId: nil)
        let resent = try server.sent(route, as: Sent.self)
        #expect(resent.cursor == 0)
        #expect(resent.changes.races?.map(\.name) == ["Race"])
        #expect(resent.changes.tombstones == nil)
        #expect(try await store.db.listWeeklyReviews().isEmpty)
    }

    /// Defaults with the current time would replace what the athlete set on another device.
    @Test func startingWithoutAServerSavesNoDefaults() async throws {
        let folder = URL.temporaryDirectory.appending(path: "slopmiles-first-run-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = LocalTrainingStore(db: LocalDatabase(folder: folder))
        let session = AppSession(
            client: .onThisPhone(store), localStore: store, sync: SyncCoordinator(store: store), onAuthLost: {}
        )
        await session.refreshAll()
        #expect(session.settings?.onboardingCompleted == true)
        #expect(try await store.db.loadSyncedSettings().isEmpty)
        session.stop()
    }
}

/// Canned JSON responses per "METHOD /path" (or "METHOD /path?query"), for one host.
nonisolated final class StubServer: @unchecked Sendable {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var servers: [String: StubServer] = [:]

    private var requests: [String] = []
    private var bodies: [String: Data] = [:]
    private var failures: [String: any Error] = [:]
    private var responses: [String: (Int, String)] = [
        "GET /api/reports": (200, #"{"reports":[]}"#),
        "GET /api/roadmaps": (200, #"{"roadmaps":[]}"#),
        "GET /api/shoes": (200, #"{"shoes":[]}"#),
        "GET /api/runs": (200, #"{"source":"demo","runs":[],"totalCount":0}"#),
        "GET /api/scheduler/status": (200, #"{"enabled":true,"isRunningNow":false,"recentLogs":[],"cronExpression":""}"#),
        "GET /api/settings": (200, """
        {"dataSource":"demo","aiProvider":"codex_cli","themeColor":"grape","onboardingCompleted":true,
         "athlete":{"name":"Runner","units":"km"},
         "schedule":{"enabled":true,"dayOfWeek":0,"hour":18,"minute":30,"timezone":"Pacific/Kiritimati","lookbackDays":7}}
        """),
    ]

    /// A session talking to its own stub server, so tests can run in parallel.
    @MainActor static func makeSession(_ name: String, watchLink: WatchLink = .shared) -> (AppSession, StubServer) {
        let url = URL(string: "https://\(name).session.test")!
        let server = StubServer(host: url.host()!)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        let client = APIClient(baseURL: url, token: "test", session: URLSession(configuration: configuration))
        let dbFolder = FileManager.default.temporaryDirectory.appendingPathComponent("slopmiles-session-\(UUID().uuidString)", isDirectory: true)
        let db = LocalDatabase(folder: dbFolder)
        let store = LocalTrainingStore(db: db)
        let sync = SyncCoordinator(store: store)
        return (AppSession(client: client, localStore: store, sync: sync, watchLink: watchLink, onAuthLost: {}), server)
    }

    init(host: String) { Self.lock.withLock { Self.servers[host] = self } }

    func set(_ route: String, status: Int = 200, _ json: String) {
        Self.lock.withLock {
            failures.removeValue(forKey: route)
            responses[route] = (status, json)
        }
    }

    func fail(_ route: String, _ error: any Error) {
        Self.lock.withLock { failures[route] = error }
    }

    /// What the last request to a route sent.
    func sent<T: Decodable>(_ route: String, as _: T.Type) throws -> T {
        try JSONDecoder().decode(T.self, from: Self.lock.withLock { bodies[route] } ?? Data())
    }

    func count(_ route: String) -> Int { Self.lock.withLock { requests.count { $0 == route } } }

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(contentsOf: buffer[..<count]) }
        return data
    }

    static func respond(to request: URLRequest) -> Result<(Int, String), any Error> {
        let route = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
        let body = request.httpBody ?? request.httpBodyStream.map(read)
        return lock.withLock {
            guard let server = servers[request.url?.host() ?? ""] else { return .success((500, "{}")) }
            server.requests.append(route)
            server.bodies[route] = body
            let query = request.url?.query.map { "\(route)?\($0)" }
            if let error = query.flatMap({ server.failures[$0] }) ?? server.failures[route] {
                return .failure(error)
            }
            return .success(query.flatMap { server.responses[$0] } ?? server.responses[route] ?? (404, #"{"error":"Not found"}"#))
        }
    }
}

nonisolated final class StubProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        switch StubServer.respond(to: request) {
        case .failure(let error):
            client?.urlProtocol(self, didFailWithError: error)
        case .success(let (status, json)):
            let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(json.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    override func stopLoading() {}
}
