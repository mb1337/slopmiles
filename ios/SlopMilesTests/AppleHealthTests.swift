import CoreLocation
import Foundation
import HealthKit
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
        #expect(session.settings?.dataSource == "demo")
        #expect(controller.status?.hasData == false)
        #expect(!controller.isEnabled)

        let relaunched = HealthSyncController(serverURL: url, defaults: defaults)
        #expect(!relaunched.isEnabled)
        #expect(relaunched.lastSyncedAt == nil)
        #expect(defaults.object(forKey: prefix + "dailySyncedThrough") == nil)
        #expect(defaults.object(forKey: prefix + "workoutAnchor") == nil)
    }

    /// The watch app asking Health for its own access can take away the iPhone app's, which only asking again brings back.
    @MainActor
    @Test func outdoorRunsAskForRoutesEvenWithUploadsOn() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://health.test")!
        defaults.set(true, forKey: "appleHealth.\(url.absoluteString).enabled")
        let reader = MockHealthReader()
        let controller = HealthSyncController(serverURL: url, defaults: defaults, reader: reader, observer: MockHealthObserver())
        #expect(controller.isEnabled)
        let run = try JSONDecoder().decode(SyncedRun.self, from: Data("""
        {"id":"\(UUID().uuidString)","name":"Morning Run","sportType":"Run","startDate":"2026-12-10T12:00:00.000Z",
         "distanceMeters":8000,"movingTimeSeconds":2400,"elapsedTimeSeconds":2450,"totalElevationGainMeters":40,
         "averageSpeedMps":3.33,"source":"apple_health"}
        """.utf8))
        _ = await controller.route(for: run)
        #expect(await reader.routeRequests == 1)
    }

    @Test func demoAndWatchSourcesKeepExpectedHistories() {
        #expect(DataSources.sharesHistory("apple_health", "apple_health"))
        #expect(DataSources.sharesHistory("apple_health", "garmin"))
        #expect(DataSources.sharesHistory("garmin", "apple_health"))
        #expect(!DataSources.sharesHistory("demo", "apple_health"))
        #expect(!DataSources.sharesHistory("demo", "garmin"))
        #expect(DataSources.sharesHistory(nil, "demo"))
        #expect(DataSources.label("apple_health") == "Apple Health")
        #expect(DataSources.label("garmin") == "Garmin")
        #expect(DataSources.watchLabel("apple_health") == "Apple Watch")
        #expect(DataSources.watchLabel("garmin") == "Garmin")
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
        let decoded = try JSONDecoder().decode(SyncedRun.self, from: Data(run.utf8))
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

        // Samples slightly before workout.startDate clamp to >= 0 so the server never drops them.
        let clamped = try #require(HealthKitReader.bucketed([(-2.5, 90), (-0.6, 120), (2.0, 130), (5.0, 140)]))
        #expect(clamped == [[0, 125], [5, 140]])
        #expect(HealthKitReader.bucketed([(-0.8, 115)]) == [[0, 115]])

        let cumulative = try #require(HealthKitReader.cumulative([(t: 0, span: 3, v: 10), (t: 3, span: 3, v: 10), (t: 6, span: 6, v: 20)]))
        #expect(cumulative.last == [12, 40])
        #expect(cumulative.map { $0[1] } == cumulative.map { $0[1] }.sorted())
    }

    @Test func routeSkipsBadFixesAndBreaksAtLongGaps() throws {
        let start = Date(timeIntervalSince1970: 1_765_400_000)
        /// `north` meters from the start, `t` seconds in.
        func fix(_ t: Double, north: Double, accuracy: Double = 5, altitude: Double = 1600) -> CLLocation {
            CLLocation(
                coordinate: .init(latitude: 40 + north / 111_000, longitude: -105), altitude: altitude,
                horizontalAccuracy: accuracy, verticalAccuracy: 5, timestamp: start.addingTimeInterval(t)
            )
        }
        let route = try #require(RunRoute(locations: [
            fix(10, north: 30), fix(0, north: 0), // out of order
            fix(12, north: 5000, accuracy: 400), fix(13, north: 5000, accuracy: -1), // unusable
            fix(20, north: 60), fix(20.5, north: 61), // too close to matter, but it ends the stretch
            fix(600, north: 2000), fix(610, north: 2030), // carried away while paused
        ], workoutStart: start, pauses: [25...595],
           heartRate: [[0, 120], [20, 150], [600, 130]],
           distance: [[5, 15], [10, 30], [20, 60], [25, 75], [600, 90], [610, 110]]))
        #expect(route.segments.map(\.count) == [4, 2])
        func norths(_ parts: [[RunRoute.Point]]) -> [[Double]] {
            parts.map { $0.map { (($0.coordinate.latitude - 40) * 111_000).rounded() } }
        }
        let whole = norths(route.segments)
        #expect(whole == [[0, 30, 60, 61], [2000, 2030]])

        #expect(RunRoute(locations: [], workoutStart: start) == nil)
        #expect(RunRoute(locations: [fix(0, north: 0)], workoutStart: start) == nil)
        #expect(RunRoute(locations: [fix(0, north: 0), fix(10, north: 0)], workoutStart: start) == nil)

        // Durations leave out the pause: this split starts 5 s in and has 25 s of running, 20 before the pause.
        let split = BreakdownRow(n: 1, start: .moving(5), seconds: 25)
        #expect(route.window(of: split) == 5...600)
        #expect(norths(route.part(in: 5...600)) == [[15, 30, 60, 61]])
        // The next one, and a lap timed by the clock, start after it.
        #expect(route.window(of: BreakdownRow(n: 2, start: .moving(35), seconds: 5)) == 605...610)
        #expect(route.window(of: BreakdownRow(n: 2, start: .elapsed(605), seconds: 5)) == 605...610)
        #expect(norths(route.part(in: 605...610)) == [[2015, 2030]])
        #expect(!route.covers(100...500))
        #expect(route.part(in: 100...500).isEmpty)
        #expect(!route.covers(10...10))
        #expect(route.part(in: 10...10).isEmpty)

        // The line's colors: each stretch has its own samples, and the pause doesn't slow the pace.
        #expect(route.efforts.map { $0.first?.heartRate } == [120, 130])
        #expect(route.efforts.allSatisfy { $0.allSatisfy { ($0.speed ?? 0) > 1.5 } })
        let climbed = try #require(RunRoute(locations: [
            fix(0, north: 0), fix(10, north: 30), fix(600, north: 2000, altitude: 1700), fix(610, north: 2030, altitude: 1700),
        ], workoutStart: start))
        #expect(climbed.efforts.map { $0.first?.altitude } == [1600, 1700])
        #expect(route.efforts.last?.last?.distance == route.segments.last?.last?.distance)

        // The elevation graph covers the same part. Being carried away adds no distance.
        let graph = route.elevation(of: route.part(in: 605...610))
        #expect(graph.count == 1)
        #expect(graph.first?.first.map { ($0.distance).rounded() } == 76)
        #expect(graph.first?.last.map { ($0.distance).rounded() } == 91)
        #expect(route.elevation.joined().allSatisfy { $0.altitude == 1600 })

        // Sliding along the graph: the point, its heart rate, and a pace the pause doesn't slow down.
        let point = try #require(route.point(atDistance: 45))
        #expect(point.offset.rounded() == 15)
        #expect(norths([[point]]) == [[45]])
        #expect(route.heartRate(at: 16) == 150)
        #expect(route.heartRate(at: 300) == nil)
        #expect(route.speed(at: 10) == 3)
        #expect(route.speed(at: 600).map { ($0 * 100).rounded() } == 260) // 65 m in the 25 s from 0:15 to 0:40 of running
    }

    @Test func pausesMatchTheServers() {
        let start = Date(timeIntervalSince1970: 1_765_400_000)
        func event(_ type: HKWorkoutEventType, _ t: Double) -> HKWorkoutEvent {
            HKWorkoutEvent(type: type, dateInterval: DateInterval(start: start.addingTimeInterval(t), duration: 0), metadata: nil)
        }
        let pauses = HealthKitReader.pausedIntervals(
            [event(.resume, 90), event(.pause, 60), event(.motionPaused, 70), event(.lap, 80), event(.pause, 200)],
            start: start, end: start.addingTimeInterval(230)
        )
        #expect(pauses == [60...90, 200...230])
    }

    @Test func chunksArrays() {
        #expect([1, 2, 3, 4, 5].chunked(into: 2) == [[1, 2], [3, 4], [5]])
        #expect([Int]().chunked(into: 3).isEmpty)
    }

    @Test func sleepByNightAvoidsDoubleCountingUnspecifiedAlongsideStages() throws {
        let calendar = Calendar.current
        let base = try #require(calendar.date(from: DateComponents(year: 2026, month: 12, day: 10, hour: 23, minute: 0)))
        func at(_ minutes: Double) -> Date { base.addingTimeInterval(minutes * 60) }

        let core = HKCategoryValueSleepAnalysis.asleepCore.rawValue
        let deep = HKCategoryValueSleepAnalysis.asleepDeep.rawValue
        let rem = HKCategoryValueSleepAnalysis.asleepREM.rawValue
        let awake = HKCategoryValueSleepAnalysis.awake.rawValue
        let unspecified = HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue
        let inBed = HKCategoryValueSleepAnalysis.inBed.rawValue

        // Source A logs both full-night asleepUnspecified and detailed stages + overlapping inBed.
        let samples: [HealthKitReader.SleepSample] = [
            .init(sourceBundleID: "com.watch.sleep", value: inBed, startDate: at(0), endDate: at(480)),
            .init(sourceBundleID: "com.watch.sleep", value: inBed, startDate: at(10), endDate: at(460)),
            .init(sourceBundleID: "com.watch.sleep", value: unspecified, startDate: at(0), endDate: at(440)),
            .init(sourceBundleID: "com.watch.sleep", value: core, startDate: at(0), endDate: at(240)),
            .init(sourceBundleID: "com.watch.sleep", value: awake, startDate: at(240), endDate: at(260)),
            .init(sourceBundleID: "com.watch.sleep", value: deep, startDate: at(260), endDate: at(350)),
            .init(sourceBundleID: "com.watch.sleep", value: rem, startDate: at(350), endDate: at(440)),
            // Separate non-overlapping evening sleep segment in the same night bucket should still count.
            .init(sourceBundleID: "com.watch.sleep", value: unspecified, startDate: at(-60), endDate: at(-30)),
            // Competing source with only unspecified sleep (longer raw duration than true stages, but no stages).
            .init(sourceBundleID: "com.phone.sleep", value: unspecified, startDate: at(0), endDate: at(460)),
        ]

        let summary = HealthKitReader.summarizeSleepByNight(samples)
        #expect(summary.count == 1)
        let night = try #require(summary["2026-12-11"])
        #expect(night.inBedMinutes == 480)
        #expect(night.coreMinutes == 240)
        #expect(night.deepMinutes == 90)
        #expect(night.remMinutes == 90)
        #expect(night.awakeMinutes == 20)
        #expect(night.asleepMinutes == 450)
    }

    @Test func bestEffortScorePicksBestTimeOverlapInsteadOfLatestEndDate() {
        let start = Date(timeIntervalSince1970: 1_765_400_000)
        let end = start.addingTimeInterval(30 * 60)

        // Back-to-back next workout within the +60s query window must not win over the workout's own sample.
        let withAdjacent = [
            HealthKitReader.EffortSample(startDate: start, endDate: end, value: 7),
            HealthKitReader.EffortSample(startDate: end.addingTimeInterval(10), endDate: end.addingTimeInterval(910), value: 3),
        ]
        #expect(HealthKitReader.bestEffortScore(for: start, end, from: withAdjacent) == 7)

        // Adjacent sample alone with zero overlap must not match.
        let onlyAdjacent = [
            HealthKitReader.EffortSample(startDate: end.addingTimeInterval(10), endDate: end.addingTimeInterval(910), value: 3),
        ]
        #expect(HealthKitReader.bestEffortScore(for: start, end, from: onlyAdjacent) == nil)

        // Slightly trimmed match (high IoU) beats a much longer enclosing workout sample.
        let trimmedVsEnclosing = [
            HealthKitReader.EffortSample(startDate: start.addingTimeInterval(5), endDate: end.addingTimeInterval(-5), value: 8),
            HealthKitReader.EffortSample(startDate: start.addingTimeInterval(-1800), endDate: end.addingTimeInterval(1800), value: 4),
        ]
        #expect(HealthKitReader.bestEffortScore(for: start, end, from: trimmedVsEnclosing) == 8)
    }

    @Test func sourceFallbackUsesAnySourceOnlyWhenSameSourceIsEmpty() async {
        var fallbackCalls = 0
        let primaryResult = await HealthKitReader.withSourceFallback(
            sameSource: { [1, 2] },
            anySource: {
                fallbackCalls += 1
                return [3]
            }
        )
        #expect(primaryResult == [1, 2])
        #expect(fallbackCalls == 0)

        let fallbackResult = await HealthKitReader.withSourceFallback(
            sameSource: { [Int]() },
            anySource: {
                fallbackCalls += 1
                return [3, 4]
            }
        )
        #expect(fallbackResult == [3, 4])
        #expect(fallbackCalls == 1)
    }

    @Test func distanceTypeMatchesSubActivityType() {
        #expect(HealthKitReader.distanceType(for: .swimming) == .distanceSwimming)
        #expect(HealthKitReader.distanceType(for: .cycling) == .distanceCycling)
        #expect(HealthKitReader.distanceType(for: .handCycling) == .distanceCycling)
        #expect(HealthKitReader.distanceType(for: .running) == .distanceWalkingRunning)
        #expect(HealthKitReader.distanceType(for: .walking) == .distanceWalkingRunning)
        #expect(HealthKitReader.distanceType(for: .transition) == .distanceWalkingRunning)
    }

    @MainActor
    @Test func runsEndpointDefaultsToFullHistoryLimit() async throws {
        let server = MockHealthServer()
        let client = server.makeClient(url: URL(string: "https://runs-limit.test")!)
        _ = try await client.runs()
        let query = await server.lastRunsQuery
        #expect(query?.contains("limit=2000") == true)
    }

    @MainActor
    @Test func disableFailureKeepsEnabledAndRestoresObserversAndCancelsInFlightSync() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://disable-fail.test")!
        let prefix = "appleHealth.\(url.absoluteString)."
        defaults.set(true, forKey: prefix + "enabled")

        let server = MockHealthServer()
        await server.setDisableStatusCode(500)
        let reader = MockHealthReader()
        let observer = MockHealthObserver()
        let client = server.makeClient(url: url)
        let controller = HealthSyncController(serverURL: url, defaults: defaults, reader: reader, observer: observer)
        let session = AppSession(client: client, health: controller, onAuthLost: {})

        controller.start()
        await reader.waitForSyncStart()

        await #expect(throws: (any Error).self) {
            try await controller.disable()
        }

        // In-flight sync must have finished/cancelled before disable hit the server.
        let syncWasActiveDuringDisable = await server.syncActiveWhenDisableArrived
        #expect(syncWasActiveDuringDisable == false)
        // Server failed, so local enabled state and observers must remain intact.
        #expect(controller.isEnabled)
        #expect(defaults.bool(forKey: prefix + "enabled"))
        #expect(observer.isObserving)

        // Once the server confirms, local sync turns off.
        await server.setDisableStatusCode(200)
        try await controller.disable()
        #expect(!controller.isEnabled)
        #expect(!defaults.bool(forKey: prefix + "enabled"))
        #expect(!observer.isObserving)
        _ = session
    }

    @MainActor
    @Test func concurrentSyncsDoNotOverlapAndManualSurvivesBackgroundError() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://sync-race.test")!
        defaults.set(true, forKey: "appleHealth.\(url.absoluteString).enabled")

        let server = MockHealthServer()
        let reader = MockHealthReader()
        let observer = MockHealthObserver()
        let controller = HealthSyncController(serverURL: url, defaults: defaults, reader: reader, observer: observer)
        let session = AppSession(client: server.makeClient(url: url), health: controller, onAuthLost: {})

        await reader.setNextSyncError(URLError(.timedOut))
        let background = Task { try await controller.sync(reason: .background) }
        await reader.waitForSyncStart()

        // Queue two manual syncs and one foreground sync while the failing background sync is in flight.
        async let manual1: Void = controller.sync(reason: .manual)
        async let manual2: Void = controller.sync(reason: .manual)
        let foreground = Task { try await controller.sync(reason: .foreground) }

        await reader.releasePausedSync()
        await #expect(throws: (any Error).self) { try await background.value }
        await #expect(throws: (any Error).self) { try await foreground.value }

        // Both manual callers must run sequentially without overlapping and succeed cleanly.
        try await manual1
        try await manual2

        #expect(await reader.maxConcurrentSyncs == 1)
        #expect(await reader.completedSyncCount == 2)
        #expect(controller.lastError == nil)
        #expect(controller.lastSyncedAt != nil)
        _ = session
    }

    @MainActor
    @Test func backgroundDeliveryReloadsRunsOnlyWhileAppIsOpen() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://background-delivery.test")!
        defaults.set(true, forKey: "appleHealth.\(url.absoluteString).enabled")

        let server = MockHealthServer()
        var inBackground = true
        let controller = HealthSyncController(
            serverURL: url,
            defaults: defaults,
            reader: MockHealthReader(),
            observer: MockHealthObserver(),
            isAppInBackground: { inBackground }
        )
        let session = AppSession(client: server.makeClient(url: url), health: controller, onAuthLost: {})
        await session.loadSettings()

        try await controller.sync(reason: .background)
        #expect(!session.hasLoadedRuns)

        inBackground = false
        try await controller.sync(reason: .background)
        #expect(session.hasLoadedRuns)
    }

    @MainActor
    @Test func enableReloadsRoadmapsWhenSourceChangesAndTracksIsEnabling() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://enable-roadmap.test")!

        let server = MockHealthServer()
        await server.setInitialDataSource("demo")
        let reader = MockHealthReader()
        await reader.setPauseAuthorization(true)
        let observer = MockHealthObserver()
        let controller = HealthSyncController(serverURL: url, defaults: defaults, reader: reader, observer: observer)
        let session = AppSession(client: server.makeClient(url: url), health: controller, onAuthLost: {})
        await session.loadSettings()
        #expect(session.settings?.dataSource == "demo")

        let enableTask = Task { try await controller.enable() }
        await reader.waitForAuthorizationStart()
        #expect(controller.isEnabling)
        #expect(!controller.isEnabled)
        #expect(AppleHealthSection.toggleIsOn(isEnabled: controller.isEnabled, isEnabling: controller.isEnabling))

        await reader.releaseAuthorization()
        try await enableTask.value

        #expect(!controller.isEnabling)
        #expect(controller.isEnabled)
        #expect(observer.isObserving)
        #expect(session.settings?.dataSource == "apple_health")
        #expect(await server.roadmapsGetCount == 1)
        #expect(session.roadmaps.map(\.id) == ["rm-health"])

        // Subsequent manual sync with unchanged source does not reload roadmaps unnecessarily.
        try await controller.sync(reason: .manual)
        #expect(await server.roadmapsGetCount == 1)
    }

    @MainActor
    @Test func onlyOneDeviceUploadsAndTheReplacedOneTurnsItselfOff() async throws {
        let server = MockHealthServer()
        let url = URL(string: "https://one-device.test")!
        let client = server.makeClient(url: url)
        func device(_ id: String) throws -> (HealthSyncController, AppSession, () -> Void) {
            let suite = UUID().uuidString
            let defaults = try #require(UserDefaults(suiteName: suite))
            let controller = HealthSyncController(
                serverURL: url, defaults: defaults, reader: MockHealthReader(), observer: MockHealthObserver(), deviceID: { id }
            )
            return (controller, AppSession(client: client, health: controller, onAuthLost: {}), { defaults.removePersistentDomain(forName: suite) })
        }
        let (phone, phoneSession, cleanPhone) = try device("PHONE")
        let (pad, padSession, cleanPad) = try device("PAD")
        defer { cleanPhone(); cleanPad() }

        try await phone.enable()
        #expect(phone.isEnabled)

        await #expect(throws: (any Error).self) { try await pad.enable() }
        #expect(!pad.isEnabled)
        #expect(pad.lastError == nil)
        #expect(pad.otherUploader(in: pad.status)?.id == "PHONE")

        try await pad.enable(takeOver: true)
        #expect(pad.isEnabled)

        // Not a failure to show: the athlete chose the other device.
        try await phone.sync(reason: .background)
        #expect(!phone.isEnabled)
        #expect(phone.lastError == nil)
        #expect(phone.otherUploader(in: phone.status)?.id == "PAD")
        _ = (phoneSession, padSession)
    }

    @MainActor
    @Test func deleteAllDataResetsHealthSyncStateAndRefreshesStatus() async throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = URL(string: "https://delete-all.test")!
        let prefix = "appleHealth.\(url.absoluteString)."
        defaults.set(true, forKey: prefix + "enabled")
        defaults.set(Date.now, forKey: prefix + "lastSyncedAt")
        defaults.set(Date.now, forKey: prefix + "dailySyncedThrough")
        defaults.set(Data([1, 2, 3]), forKey: prefix + "workoutAnchor")

        let server = MockHealthServer()
        await server.setStatusCounts(workouts: 14, runs: 10, dailyMetrics: 90)
        let reader = MockHealthReader()
        let observer = MockHealthObserver()
        let controller = HealthSyncController(serverURL: url, defaults: defaults, reader: reader, observer: observer)
        let session = AppSession(client: server.makeClient(url: url), health: controller, onAuthLost: {})

        await controller.refreshStatus()
        #expect(controller.status?.workoutsCount == 14)
        #expect(controller.lastSyncedAt != nil)

        try await session.deleteAllData()

        #expect(controller.isEnabled) // deleteAllData keeps connections/settings
        #expect(controller.lastSyncedAt == nil)
        #expect(controller.lastError == nil)
        #expect(defaults.object(forKey: prefix + "lastSyncedAt") == nil)
        #expect(defaults.object(forKey: prefix + "dailySyncedThrough") == nil)
        #expect(defaults.object(forKey: prefix + "workoutAnchor") == nil)
        #expect(controller.status?.hasData == false)
        #expect(controller.status?.workoutsCount == 0)
        #expect(controller.status?.runsCount == 0)
        #expect(controller.status?.dailyMetricsCount == 0)
    }

    @Test func activeStatusTextUpdatesOverTime() {
        let syncedAt = Date(timeIntervalSince1970: 1_765_400_000)
        let atSync = AppleHealthSection.activeStatusText(lastSyncedAt: syncedAt, relativeTo: syncedAt)
        let twoMinutesLater = AppleHealthSection.activeStatusText(
            lastSyncedAt: syncedAt,
            relativeTo: syncedAt.addingTimeInterval(120)
        )
        #expect(atSync != twoMinutesLater)
        #expect(atSync.contains("Active · synced"))
        #expect(twoMinutesLater.contains("Active · synced"))
    }
}

@MainActor
private final class MockHealthObserver: HealthChangeObserving {
    private(set) var isObserving = false

    func start(onUpdate: @escaping @MainActor @Sendable () async -> Void) {
        isObserving = true
    }

    func stop() {
        isObserving = false
    }
}

private actor MockHealthReader: HealthDataReading {
    nonisolated var isAvailable: Bool { true }

    private var pauseAuth = false
    private var authorizationStarted = false
    private var authStartedWaiters: [CheckedContinuation<Void, Never>] = []
    private var authReleaseWaiters: [CheckedContinuation<Void, Never>] = []

    private var nextSyncError: (any Error)?
    private var syncStartedWaiters: [CheckedContinuation<Void, Never>] = []
    private var syncReleaseWaiters: [CheckedContinuation<Void, Never>] = []
    private var activeSyncCount = 0
    private(set) var maxConcurrentSyncs = 0
    private(set) var completedSyncCount = 0

    func setPauseAuthorization(_ value: Bool) { pauseAuth = value }
    func setNextSyncError(_ error: (any Error)?) { nextSyncError = error }

    func waitForAuthorizationStart() async {
        if authorizationStarted { return }
        await withCheckedContinuation { authStartedWaiters.append($0) }
    }

    func releaseAuthorization() {
        let waiters = authReleaseWaiters
        authReleaseWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    func waitForSyncStart() async {
        if activeSyncCount > 0 { return }
        await withCheckedContinuation { syncStartedWaiters.append($0) }
    }

    func releasePausedSync() {
        let waiters = syncReleaseWaiters
        syncReleaseWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    func requestAuthorization() async throws {
        if pauseAuth {
            authorizationStarted = true
            for waiter in authStartedWaiters { waiter.resume() }
            authStartedWaiters.removeAll()
            await withCheckedContinuation { authReleaseWaiters.append($0) }
        }
    }

    private(set) var routeRequests = 0
    func requestRouteAuthorization() async throws { routeRequests += 1 }

    func route(forWorkout id: UUID) async -> RunRoute? { nil }

    func canReadRoutes() async -> Bool { true }

    func syncWorkouts(
        since anchorData: Data?,
        batchSize: Int,
        progress: @escaping @Sendable (Int, Int) async -> Void,
        send: @escaping @Sendable ([HealthWorkoutUpload]) async throws -> Void
    ) async throws -> HealthKitReader.WorkoutSyncResult {
        activeSyncCount += 1
        maxConcurrentSyncs = max(maxConcurrentSyncs, activeSyncCount)
        defer { activeSyncCount -= 1 }

        for waiter in syncStartedWaiters { waiter.resume() }
        syncStartedWaiters.removeAll()

        if let error = nextSyncError {
            nextSyncError = nil
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                syncReleaseWaiters.append(continuation)
            }
            try Task.checkCancellation()
            throw error
        }

        // Yield once so cancellation from concurrent disable/delete tests is observed cleanly.
        try await Task.sleep(for: .milliseconds(20))
        try Task.checkCancellation()
        completedSyncCount += 1
        return HealthKitReader.WorkoutSyncResult(uploadedCount: 1, deletedIDs: [], anchorData: Data([9]))
    }

    func dailyMetrics(from: Date, to: Date) async -> [HealthDailyUpload] {
        [HealthDailyUpload(date: "2026-12-12", restingHeartRate: 52)]
    }

    func characteristics() async -> HealthCharacteristicsUpload? { nil }
}

private actor MockHealthServer {
    private static let lock = NSLock()
    private nonisolated(unsafe) static var servers: [String: MockHealthServer] = [:]

    var dataSource = "apple_health"
    var disableStatusCode = 200
    var workoutsCount = 0
    var runsCount = 0
    var dailyMetricsCount = 0
    var roadmapsGetCount = 0
    var lastRunsQuery: String?
    var uploaderID: String?
    var syncActiveCount = 0
    var syncActiveWhenDisableArrived = false

    func setInitialDataSource(_ source: String) { dataSource = source }
    func setDisableStatusCode(_ code: Int) { disableStatusCode = code }
    func setStatusCounts(workouts: Int, runs: Int, dailyMetrics: Int) {
        workoutsCount = workouts
        runsCount = runs
        dailyMetricsCount = dailyMetrics
    }

    @MainActor
    func makeClient(url: URL) -> APIClient {
        Self.lock.withLock { Self.servers[url.host() ?? ""] = self }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockHealthServerProtocol.self]
        return APIClient(baseURL: url, token: "test", session: URLSession(configuration: config))
    }

    nonisolated static func server(for url: URL?) -> MockHealthServer? {
        guard let host = url?.host() else { return nil }
        return lock.withLock { servers[host] }
    }

    func handle(method: String, path: String, query: String?, body: Data?) -> (Int, String) {
        switch (method, path) {
        case ("GET", "/api/runs"):
            lastRunsQuery = query
            return (200, #"{"source":"\#(dataSource)","runs":[],"totalCount":0}"#)
        case ("GET", "/api/reports"):
            return (200, #"{"reports":[]}"#)
        case ("GET", "/api/races"):
            return (200, #"{"races":[]}"#)
        case ("GET", "/api/shoes"):
            return (200, #"{"shoes":[]}"#)
        case ("GET", "/api/scheduler/status"):
            return (200, #"{"cronExpression":"0 18 * * 0","enabled":true,"isRunningNow":false,"recentLogs":[]}"#)
        case ("GET", "/api/meta"):
            return (200, #"{"app":"slopmiles","apiVersion":4,"minSupportedApiVersion":3,"authRequired":false,"authMethods":[],"serverTime":"2026-12-12T00:00:00Z"}"#)
        case ("GET", "/api/coach/chat"):
            return (200, #"{"activeSessionId":"s1","messages":[],"sessions":[],"memories":[]}"#)
        case ("GET", "/api/settings"):
            return (200, settingsJSON())
        case ("GET", "/api/roadmaps"):
            roadmapsGetCount += 1
            let roadmap = dataSource == "apple_health"
                ? #"[{"id":"rm-health","createdAt":"2026-12-12T00:00:00Z","generatorMode":"ai","modelUsed":"m","title":"Health Cycle","summary":"","startDate":"2026-12-14","endDate":"2027-03-07","phases":[]}]"#
                : #"[]"#
            return (200, #"{"roadmaps":\#(roadmap),"assessments":[]}"#)
        case ("GET", "/api/apple-health/status"):
            return (200, #"{"status":\#(statusJSON())}"#)
        case ("POST", "/api/apple-health/sync"):
            syncActiveCount += 1
            defer { syncActiveCount -= 1 }
            if let body, let payload = try? JSONSerialization.jsonObject(with: body) as? [String: Any] {
                let id = (payload["device"] as? [String: Any])?["id"] as? String
                if let uploaderID, uploaderID != id, payload["takeOver"] as? Bool != true {
                    return (409, #"{"error":"Another device uploads","code":"HEALTH_OTHER_DEVICE"}"#)
                }
                uploaderID = id
                if payload["enable"] as? Bool == true { dataSource = "apple_health" }
            }
            workoutsCount = max(workoutsCount, 1)
            dailyMetricsCount = max(dailyMetricsCount, 1)
            return (200, #"{"status":\#(statusJSON()),"settings":\#(settingsJSON())}"#)
        case ("POST", "/api/apple-health/disable"):
            syncActiveWhenDisableArrived = syncActiveCount > 0
            if disableStatusCode != 200 {
                return (disableStatusCode, #"{"error":"Server unavailable"}"#)
            }
            dataSource = "demo"
            return (200, #"{"status":\#(statusJSON()),"settings":\#(settingsJSON())}"#)
        case ("DELETE", "/api/data"):
            workoutsCount = 0
            runsCount = 0
            dailyMetricsCount = 0
            return (200, #"{"ok":true}"#)
        default:
            return (404, #"{"error":"Not found"}"#)
        }
    }

    private func statusJSON() -> String {
        let hasData = workoutsCount > 0 || runsCount > 0 || dailyMetricsCount > 0
        let uploader = uploaderID.map { #""uploader":{"id":"\#($0)"},"# } ?? ""
        return """
        {\(uploader)"enabled":\(dataSource == "apple_health"),"hasData":\(hasData),"workoutsCount":\(workoutsCount),"runsCount":\(runsCount),"dailyMetricsCount":\(dailyMetricsCount)}
        """
    }

    private func settingsJSON() -> String {
        """
        {"dataSource":"\(dataSource)","aiProvider":"codex_cli","themeColor":"grape","onboardingCompleted":true,
         "athlete":{"name":"Runner","units":"km"},
         "schedule":{"enabled":true,"dayOfWeek":0,"hour":18,"minute":30,"timezone":"UTC","lookbackDays":7}}
        """
    }
}

private nonisolated final class MockHealthServerProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let url = request.url
        let method = request.httpMethod ?? "GET"
        let path = url?.path ?? ""
        let query = url?.query
        let body = Self.readBody(from: request)
        Task { @Sendable in
            guard let url, let server = MockHealthServer.server(for: url) else {
                self.client?.urlProtocol(self, didFailWithError: URLError(.badURL))
                return
            }
            let (statusCode, json) = await server.handle(method: method, path: path, query: query, body: body)
            let response = HTTPURLResponse(url: url, statusCode: statusCode, httpVersion: nil, headerFields: nil)!
            self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            self.client?.urlProtocol(self, didLoad: Data(json.utf8))
            self.client?.urlProtocolDidFinishLoading(self)
        }
    }

    private static func readBody(from request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }

    override func stopLoading() {}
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
             "settings":{"dataSource":"demo","aiProvider":"codex_cli","themeColor":"grape","onboardingCompleted":true,
               "athlete":{"name":"Runner","units":"km"},
               "schedule":{"enabled":true,"dayOfWeek":0,"hour":18,"minute":30,"timezone":"UTC","lookbackDays":7}}}
            """
        case ("GET", "/api/runs"): json = #"{"source":"demo","runs":[],"totalCount":0}"#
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
