import Foundation
import Testing
@testable import SlopMiles

@Suite("Apple Health")
struct AppleHealthTests {
    @MainActor
    @Test func deletingUploadedDataStopsSyncAcrossLaunches() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://health.test")!
        let prefix = "appleHealth.\(url.absoluteString)."
        defaults.set(true, forKey: prefix + "enabled")
        defaults.set(Date.now, forKey: prefix + "lastSyncedAt")
        defaults.set(Date.now, forKey: prefix + "dailySyncedThrough")
        defaults.set(Data([1]), forKey: prefix + "workoutAnchor")

        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HealthDeleteProtocol.self]
        let client = APIClient(baseURL: url, token: "test", session: URLSession(configuration: configuration))
        let session = AppSession(client: client, onAuthLost: {})
        let controller = HealthSyncController(serverURL: url, defaults: defaults)
        controller.session = session
        #expect(controller.isEnabled)
        try await controller.deleteUploadedData()
        #expect(session.settings?.dataSource == "strava_api")
        #expect(controller.status?.hasData == false)
        #expect(!controller.isEnabled)

        let relaunched = HealthSyncController(serverURL: url, defaults: defaults)
        #expect(!relaunched.isEnabled)
        #expect(relaunched.lastSyncedAt == nil)
        #expect(defaults.object(forKey: prefix + "dailySyncedThrough") == nil)
        #expect(defaults.object(forKey: prefix + "workoutAnchor") == nil)
    }

    @Test func stravaAndAppleHealthShareHistory() {
        #expect(DataSources.sharesHistory("strava_api", "apple_health"))
        #expect(DataSources.sharesHistory("apple_health", "apple_health"))
        #expect(!DataSources.sharesHistory("demo", "apple_health"))
        #expect(DataSources.sharesHistory(nil, "demo"))
        #expect(DataSources.label("apple_health") == "Apple Health")
    }

    @Test func decodesHealthRunAndStatus() throws {
        let run = """
        {"id":"A1","name":"Morning Run","sportType":"Run","startDate":"2026-12-10T12:00:00.000Z",
         "distanceMeters":8000,"movingTimeSeconds":2400,"elapsedTimeSeconds":2450,"totalElevationGainMeters":40,
         "averageSpeedMps":3.33,"source":"apple_health",
         "health":{"activityType":"running","hrZoneSeconds":[60,1800,400,100,0],"trimp":61.2,
                   "averagePowerWatts":240,"laps":[{"index":1,"kind":"lap","startOffsetSeconds":0,"durationSeconds":600}],
                   "someFutureField":true}}
        """
        let decoded = try JSONDecoder().decode(StravaRun.self, from: Data(run.utf8))
        #expect(decoded.health?.hrZoneSeconds?.count == 5)
        #expect(decoded.health?.laps?.first?.kind == "lap")

        let status = """
        {"enabled":true,"hasData":true,"workoutsCount":12,"runsCount":9,"dailyMetricsCount":300,"lastSyncAt":"2026-12-12T08:00:00.000Z"}
        """
        let decodedStatus = try JSONDecoder().decode(AppleHealthStatus.self, from: Data(status.utf8))
        #expect(decodedStatus.runsCount == 9)
    }

    @Test func encodesSeriesAsPairs() throws {
        let upload = HealthWorkoutUpload(
            id: "W1", activityType: "running", startDate: "2026-12-10T12:00:00Z", endDate: "2026-12-10T12:40:00Z",
            durationSeconds: 2400, series: .init(heartRate: [[0, 120], [5, 125]])
        )
        let json = try #require(String(data: JSONEncoder().encode(upload), encoding: .utf8))
        #expect(json.contains("\"heartRate\":[[0,120],[5,125]]"))
        #expect(!json.contains("distanceMeters"))
    }

    @Test func bucketsSeries() throws {
        let points: [(Double, Double)] = [(0, 100), (2, 110), (5, 120), (7, 130), (12, 140)]
        let bucketed = try #require(HealthKitReader.bucketed(points))
        #expect(bucketed == [[0, 105], [5, 125], [12, 140]])

        let cumulative = try #require(HealthKitReader.cumulative([(t: 0, span: 3, v: 10), (t: 3, span: 3, v: 10), (t: 6, span: 6, v: 20)]))
        #expect(cumulative.last == [12, 40])
        #expect(cumulative.map { $0[1] } == cumulative.map { $0[1] }.sorted())
    }

    @Test func chunksArrays() {
        #expect([1, 2, 3, 4, 5].chunked(into: 2) == [[1, 2], [3, 4], [5]])
        #expect([Int]().chunked(into: 3).isEmpty)
    }
}

private nonisolated final class HealthDeleteProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let json: String
        switch (request.httpMethod, request.url?.path) {
        case ("DELETE", "/api/apple-health/data"):
            json = """
            {"ok":true,"deleted":{"workouts":2,"dailyMetrics":30,"runs":1},
             "status":{"enabled":false,"hasData":false,"workoutsCount":0,"runsCount":0,"dailyMetricsCount":0},
             "settings":{"dataSource":"strava_api","aiProvider":"codex_cli","themeColor":"grape","stravaConnected":true,"onboardingCompleted":true,
               "athlete":{"name":"Runner","units":"km"},
               "schedule":{"enabled":true,"dayOfWeek":0,"hour":18,"minute":30,"timezone":"UTC","lookbackDays":7}}}
            """
        case ("GET", "/api/runs"): json = #"{"source":"strava_api","runs":[],"totalCount":0}"#
        case ("GET", "/api/reports"): json = #"{"reports":[]}"#
        case ("GET", "/api/roadmaps"): json = #"{"roadmaps":[]}"#
        default:
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
