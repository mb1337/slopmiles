import Foundation
@testable import SlopMiles
import Testing

@Suite("Local-first native Swift SQLite database and sync")
struct LocalDatabaseTests {
    private let folder = URL.temporaryDirectory.appending(path: "slopmiles-localdb-\(UUID().uuidString)", directoryHint: .isDirectory)

    private func makeStore(in dir: URL? = nil) -> LocalTrainingStore {
        LocalTrainingStore(db: LocalDatabase(folder: dir ?? folder))
    }

    private func review(_ id: String, created: String, day: String, minutes: Double? = nil) -> SyncWeeklyReview {
        let start = TrainingWeekBuilder.weekStart(for: day, weekStartDow: 1)
        return SyncWeeklyReview(
            id: id, createdAt: created, weekStartDate: TrainingWeekBuilder.addDays(start, -7),
            weekEndDate: TrainingWeekBuilder.addDays(start, -1), planStartDate: start, planEndDate: TrainingWeekBuilder.addDays(start, 6),
            dataSource: "apple_health", generatorMode: "codex_cli", modelUsed: "test", triggerType: "manual",
            runsCount: 0, totalDistanceKm: 0, totalMovingSeconds: 0, totalElevationMeters: 0,
            reviewMarkdown: "r", nextWeekTargetMinutes: minutes, unread: true
        )
    }

    private func coachWorkout(_ id: String, report: String, day: String) -> SyncPlannedWorkout {
        SyncPlannedWorkout(
            id: id, date: day, reportId: report, dataSource: "apple_health", origin: "coach",
            workout: PlannedWorkout(
                id: id, dayOfWeek: "", date: day, scheduledTime: "06:30", title: id, workoutType: .easy,
                targetDistanceKm: 6, targetDurationMinutes: 30
            ),
            createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z"
        )
    }

    /// What the coach on a server wrote goes on working once the device left that server.
    @Test func coachWeeksStayRightWithoutTheirServer() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let client = APIClient.onThisPhone(store)
        let today = DateFormatting.today(in: .current)
        for (id, created) in [("old", "2026-12-01T00:00:00.000Z"), ("new", "2026-12-02T00:00:00.000Z")] {
            try await store.db.saveWeeklyReview(review(id, created: created, day: today, minutes: 240))
            // The older plan's workout comes first by ID.
            try await store.db.savePlannedWorkout(coachWorkout(id == "old" ? "a" : "b", report: id, day: today), markDirty: false)
        }
        _ = try await client.appleHealthSync(AppleHealthSyncRequest(enable: true, workouts: [
            HealthWorkoutUpload(
                id: "hk", activityType: "running", isIndoor: false, startDate: "\(today)T12:00:00Z", endDate: "\(today)T12:30:00Z",
                timeZone: TimeZone.current.identifier, durationSeconds: 1800, distanceMeters: 6000
            ),
        ], dailyMetrics: [], final: true))
        let shown = try #require(try await store.loadReports().first)
        #expect(shown.id == "new")
        #expect(shown.analysis.plan.first?.completed == true)
        #expect(shown.analysis.nextWeekTargetMinutes == 240)

        // Older ones count as read too.
        #expect(try await client.markReportRead(id: "new").reportIds.isEmpty)
        #expect(try await client.unread().reportIds.isEmpty)

        let tomorrow = TrainingWeekBuilder.addDays(today, 1)
        try await store.db.savePlannedWorkout(coachWorkout("c", report: "new", day: tomorrow), markDirty: false)
        let changed = try await store.changePlanDays([
            PlanDayChange(date: tomorrow, workout: WorkoutTemplate(title: "Short", workoutType: .easy, targetDurationMinutes: 15)),
        ])
        #expect(changed.first { $0.id == "new" }?.analysis.nextWeekTargetMinutes == nil)
        #expect(changed.first { $0.id == "old" }?.analysis.nextWeekTargetMinutes == 240)
    }

    /// A move that lost its new day on the server comes back on the old one, no newer than what was sent.
    @Test func aMoveTheServerUndidIsUndoneHere() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        var moved = coachWorkout("w", report: "r", day: "2027-01-07")
        moved.updatedAt = "2027-01-01T00:00:00.000Z"
        try await store.db.savePlannedWorkout(moved)
        try await store.db.markSent(try await store.db.collectDirtyMutations())
        var back = moved
        (back.date, back.workout.date) = ("2027-01-05", "2027-01-05")
        try await store.db.applyRemoteSync(upserts: SyncEntityBatch(plannedWorkouts: [back]), tombstones: [])
        #expect(try await store.db.listPlannedWorkouts().map(\.workout.date) == ["2027-01-05"])
    }

    /// iCloud doesn't hear of what was deleted while this device was on a server, so other devices would keep it.
    @Test func deletionsMadeOnAServerGoToICloudAfterwards() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let race = try #require(try await store.createRace(RaceDraft(name: "Deleted", date: "2027-05-01")).first)
        let kept = try #require(try await store.createRace(RaceDraft(name: "Kept", date: "2027-06-01")).first { $0.name == "Kept" })
        for id in [race.id, kept.id] {
            try await store.db.saveCloudKitSystemFields(zone: "TrainingZone", recordType: "Race", recordName: "race|\(id)", data: Data([1]))
        }
        // The only thing known of Health is in iCloud: this device's cache was just made anew.
        try await store.db.saveCloudKitSystemFields(zone: "TelemetryZone", recordType: "ActivityRun", recordName: "activity_run|r", data: Data([1]))
        try await store.db.markSent(try await store.db.collectDirtyMutations())
        try await store.db.applyRemoteSync(
            upserts: SyncEntityBatch(), tombstones: [SyncTombstone(entityType: .race, entityId: race.id, deletedAt: "2099-01-01T00:00:00.000Z")]
        )
        try await store.db.queueDeletionsICloudMissed(includingHealth: true)
        #expect(try await store.db.collectDirtyMutations().tombstones?.map(\.entityId) == [race.id])

        // Another account has none of it.
        try await store.db.forgetCloudKitRecords()
        #expect(try await store.db.cloudKitSystemFields(zone: "TrainingZone", recordType: "Race", recordName: "race|\(kept.id)") == nil)
    }

    /// The server only removes a photo that the phone says was removed after it was taken.
    @Test func aRemovedShoePhotoSaysWhen() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let shoe = try #require(try await store.createShoe(ShoeDraft(name: "Daily")).first)
        _ = try await store.uploadShoeImage(id: shoe.id, imageData: Data([0xFF, 0xD8, 0xFF, 0xD9]))
        // By a clock that's ahead.
        var record = try #require(try await store.db.shoeRecord(id: shoe.id))
        record.imageUpdatedAt = "2098-01-01T00:00:00.000Z"
        try await store.db.saveShoeRecord(record)
        _ = try await store.deleteShoeImage(id: shoe.id)
        let sent = try #require(try await store.db.collectDirtyMutations().shoes?.first)
        #expect(!sent.hasImage && sent.imageHash == nil)
        #expect(try #require(sent.imageUpdatedAt) > "2098-01-01T00:00:00.000Z")
    }

    /// The server's checks, with the same results as shared/races.ts and shared/courses.ts.
    @Test func racesAndCoursesAreCheckedWithoutAServer() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        func finish(_ time: String, on date: String = "2026-01-01") async throws -> String? {
            try await store.createRace(RaceDraft(name: time, date: date, distance: "Half Marathon", finishTime: time)).first { $0.name == time }?.finishTime
        }
        for wrong in ["1.45.30", "1:75:00", "fast", "0:00", "22:31"] {
            await #expect(throws: APIError.self, "\(wrong)") { try await finish(wrong) }
        }
        await #expect(throws: APIError.self) { try await finish("1:45:30", on: "2099-01-01") }
        #expect(try await finish("01:45:30.4") == "1:45:30")

        // About 111 m north of the start.
        let (start, end) = (Coordinate(latitude: 41, longitude: -87), Coordinate(latitude: 41.001, longitude: -87))
        func course(_ meters: Double, splits: [Double] = []) -> CourseDraft {
            CourseDraft(
                name: " River  path ", distanceMeters: meters, start: start, end: end,
                splits: splits.map { Course.Split(meters: $0, latitude: 41.0005, longitude: -87) }, notes: ""
            )
        }
        for wrong in [course(50), course(60_000), course(400, splits: [20]), course(400, splits: [500])] {
            await #expect(throws: APIError.self) { try await store.createCourse(wrong) }
        }
        var tooFar = course(400)
        tooFar.end.latitude = 41.01
        await #expect(throws: APIError.self) { try await store.createCourse(tooFar) }
        #expect(try await store.createCourse(course(400, splits: [200])).map(\.name) == ["River path"])
    }

    /// The same rule as `splitRunsBetweenWorkouts` in shared/workoutSession.ts.
    @Test func sharesADaysRunsOutBetweenItsWorkouts() throws {
        func run(_ id: String, minutes: Double) throws -> SyncedRun {
            try JSONDecoder().decode(SyncedRun.self, from: Data("""
            {"id":"\(id)","name":"\(id)","sportType":"Run","startDate":"2026-12-12T15:00:00Z","distanceMeters":5000,
             "movingTimeSeconds":\(minutes * 60),"elapsedTimeSeconds":\(minutes * 60),"totalElevationGainMeters":0,
             "averageSpeedMps":3,"source":"apple_health"}
            """.utf8))
        }
        func planned(_ minutes: Double, at time: String) throws -> PlannedWorkout {
            try JSONDecoder().decode(PlannedWorkout.self, from: Data("""
            {"id":"\(time)","dayOfWeek":"Saturday","date":"2026-12-12","title":"Run","workoutType":"easy","scheduledTime":"\(time)",
             "targetDistanceKm":0,"targetDurationMinutes":\(minutes)}
            """.utf8))
        }
        func split(_ runs: [SyncedRun], _ workouts: [PlannedWorkout]) -> [[String]] {
            DayRunSharing.split(runs, between: workouts).map { $0.map(\.id) }
        }
        let (long, short) = (try planned(60, at: "17:00"), try planned(25, at: "07:00"))
        let (first, second, third) = (try run("a", minutes: 26), try run("b", minutes: 15), try run("c", minutes: 46))
        #expect(split([first, second, third], [long, short]) == [["b", "c"], ["a"]])
        #expect(split([try run("only", minutes: 58)], [long, short]) == [["only"], []])
        #expect(split([try run("only", minutes: 24)], [long, short]) == [[], ["only"]])
    }

    @Test func storesPlansMatchesHealthRunsAndComputesFitness() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let client = APIClient.onThisPhone(store)
        let today = DateFormatting.today(in: .current)
        let tomorrow = TrainingWeekBuilder.addDays(today, 1)

        // Plan a workout by hand directly into `planned_workouts` (no fake manual report table row!).
        let reports = try await client.changePlanDays([
            PlanDayChange(date: today, workout: WorkoutTemplate(title: "Easy 30", workoutType: .easy, targetDurationMinutes: 30)),
            PlanDayChange(date: tomorrow, workout: WorkoutTemplate(title: "Track 6x400", workoutType: .intervals, targetDurationMinutes: 45, track: true)),
        ])
        let planned = reports.flatMap(\.analysis.plan)
        #expect(planned.map(\.title).contains("Easy 30"))
        #expect(planned.map(\.title).contains("Track 6x400"))

        // Create a shoe with a content-addressed JPEG blob.
        let jpeg = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9])
        let shoes = try await client.createShoe(ShoeDraft(name: "Daily Trainer"))
        let shoe = try #require(shoes.first)
        let uploaded = try await client.uploadShoeImage(id: shoe.id, imageData: jpeg)
        #expect(uploaded.shoe?.hasImage == true)
        #expect(uploaded.shoe?.imageHash == LocalDatabase.sha256Hex(jpeg))
        #expect(try await client.shoeImageData(id: shoe.id, version: nil) == jpeg)

        // Ingest an Apple Health run tagged with that shoe and verify automatic matching + shoe mileage.
        let runStart = "\(today)T12:00:00Z"
        let runEnd = "\(today)T12:30:00Z"
        let syncRes = try await client.appleHealthSync(AppleHealthSyncRequest(
            enable: true,
            workouts: [
                HealthWorkoutUpload(
                    id: "hk-run-1",
                    activityType: "running",
                    isIndoor: false,
                    startDate: runStart,
                    endDate: runEnd,
                    timeZone: TimeZone.current.identifier,
                    durationSeconds: 1800,
                    distanceMeters: 6000,
                    shoeId: shoe.id,
                    stats: .init(heartRate: .init(avg: 148, min: 115, max: 168))
                ),
            ],
            dailyMetrics: [
                HealthDailyUpload(date: today, restingHeartRate: 48, hrvSdnnMs: 65, vo2Max: 53.2),
            ],
            final: true
        ))
        #expect(syncRes.status.runsCount == 1)
        #expect(syncRes.status.dailyMetricsCount == 1)

        let afterReports = try await client.reports()
        let todayPlan = try #require(afterReports.flatMap(\.analysis.plan).first { $0.date == today })
        #expect(todayPlan.completed == true)
        #expect(todayPlan.matchedRun?.runId == "hk-run-1")

        // Done can't be skipped. Tomorrow's can, which the widget passes over, and planned again.
        func skip(_ workout: PlannedWorkout, _ isSkipped: Bool) async throws -> PlannedWorkout? {
            try await client.updateWorkout(reportID: "", workoutID: workout.id, patch: .init(skip: [.main: isSkipped]))
                .analysis.plan.first { $0.id == workout.id }
        }
        func nextOnWidget() -> String? {
            WidgetDatabaseReader.readSummary(todayIso: today, weekStartIso: today, weekEndIso: today, folder: folder)?.nextWorkoutTitle
        }
        await #expect(throws: APIError.self) { try await skip(todayPlan, true) }
        let tomorrowPlan = try #require(afterReports.flatMap(\.analysis.plan).first { $0.date == tomorrow })
        #expect(try await skip(tomorrowPlan, true)?.isSkipped(.main) == true && nextOnWidget() == nil)
        #expect(try await skip(tomorrowPlan, false)?.skipped == nil && nextOnWidget() == "Track 6x400")

        // A second run once the first is done. It gets the evening's run, has its own results, and can be skipped alone.
        let double = try await client.changePlanDays([PlanDayChange(
            date: today, secondRun: .set(WorkoutTemplate(title: "Shakeout", workoutType: .recovery, targetDurationMinutes: 20))
        )]).flatMap(\.analysis.plan).first { $0.date == today }
        let shakeout = try #require(double?.second)
        #expect(double?.completed == true && shakeout.completed != true && shakeout.scheduledTime == "17:00")
        #expect(nextOnWidget() == "Shakeout")
        let sent = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(double)) as? [String: Any])
        #expect((sent["secondRun"] as? [String: Any])?["title"] as? String == "Shakeout")
        func second(_ patch: APIClient.WorkoutPatch) async throws -> PlannedWorkout? {
            try await client.updateWorkout(reportID: "", workoutID: shakeout.id, patch: patch).analysis.plan.first { $0.date == today }
        }
        let skipped = try await second(.init(skip: [.main: true]))
        #expect(skipped?.second?.isSkipped(.main) == true && skipped?.skipped == nil && skipped?.completed == true)
        #expect(try await second(.init(skip: [.main: false]))?.second?.skipped == nil)
        #expect(try await second(.init(scheduledTime: .set("19:15")))?.second?.scheduledTime == "19:15")
        #expect(try await second(.init(scheduledTime: .reset))?.second?.scheduledTime == "17:00")
        // A change to the first keeps it, and it can go again.
        #expect(try await client.changePlanDays([PlanDayChange(
            date: today, strength: .set(WorkoutTemplate(title: "Core", workoutType: .strength))
        )]).flatMap(\.analysis.plan).workout(id: shakeout.id)?.title == "Shakeout")
        #expect(try await client.changePlanDays([PlanDayChange(date: today, strength: .remove)]).flatMap(\.analysis.plan).workout(id: shakeout.id) != nil)
        #expect(try await client.changePlanDays([PlanDayChange(date: today, secondRun: .remove)]).flatMap(\.analysis.plan).workout(id: shakeout.id) == nil)

        let afterShoes = try await client.shoes()
        #expect(afterShoes.first?.loggedDistanceMeters == 6000)

        // Fitness & VDOT computation natively in Swift.
        _ = try await client.saveVdot(VdotUpdate(value: 52, source: "manual", detail: "5K", effortDate: today))
        let fitness = try await client.fitness()
        #expect(fitness.currentVdot?.value == 52)
        #expect(fitness.predictions.count == 4)
        #expect(fitness.health?.maxHeartRate == 168)

        // WidgetDatabaseReader reads the shared SQLite files directly in read-only WAL mode.
        let weekStart = TrainingWeekBuilder.addDays(today, -3)
        let weekEnd = TrainingWeekBuilder.addDays(today, 3)
        let widgetSummary = try #require(WidgetDatabaseReader.readSummary(todayIso: today, weekStartIso: weekStart, weekEndIso: weekEnd, folder: folder))
        #expect(widgetSummary.nextWorkoutTitle == "Track 6x400")
        #expect(widgetSummary.loggedMinutesThisWeek == 30)
    }

    @Test func healthCacheIsExcludedFromBackupsAndRebuildsIfDamaged() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store1 = makeStore()
        #expect(try await store1.db.takeHealthStartedEmpty() == true)
        #expect(try await store1.db.takeHealthStartedEmpty() == false)

        let healthDir = AppGroupContainer.healthFolderURL(in: folder)
        let excluded = try healthDir.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup
        #expect(excluded == true)

        // Corrupt health_cache.db (removing any WAL sidecar) while keeping slopmiles.db intact.
        _ = try await store1.createShoe(ShoeDraft(name: "Kept Shoe"))
        let healthDB = AppGroupContainer.healthDatabaseURL(in: folder)
        SQLiteConnection.removeDatabaseFiles(healthDB)
        try Data("corrupted bytes".utf8).write(to: healthDB)

        let store2 = makeStore()
        #expect(try await store2.loadShoes().map(\.name) == ["Kept Shoe"])
        #expect(try await store2.db.takeHealthStartedEmpty() == true)
    }

    @Test func corruptMainDatabaseIsSetAsideWithoutDataLoss() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        try AppGroupContainer.prepareDirectories(in: folder)
        let mainURL = AppGroupContainer.mainDatabaseURL(in: folder)
        try Data("not a sqlite database".utf8).write(to: mainURL)

        let store = makeStore()
        #expect(try await store.loadRaces().isEmpty)
        #expect(await store.db.wasMainSetAside == true)
        #expect(await store.db.problem != nil)

        let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        #expect(files.contains { $0.lastPathComponent.hasPrefix("slopmiles-unreadable-") })
    }

    /// Opening doesn't read every page, so damage further in is found later and recovered from at the next launch.
    @Test(arguments: [true, false]) func damageInsideADatabaseIsRecoveredFromAtTheNextLaunch(isMain: Bool) async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let note = folder.appending(path: "damaged")
        do {
            let store = makeStore()
            _ = try await store.createShoe(ShoeDraft(name: "Kept Shoe"))
            await store.db.checkForDamage()
            #expect(!FileManager.default.fileExists(atPath: note.path))
        }
        let file = isMain ? AppGroupContainer.mainDatabaseURL(in: folder) : AppGroupContainer.healthDatabaseURL(in: folder)
        let table = isMain ? "races" : "activities"
        let offset: Int
        do {
            let db = try SQLiteConnection(url: file)
            try db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            let page = try #require(try db.query("SELECT rootpage FROM sqlite_master WHERE name = ?", [.text(table)]).first?.int("rootpage"))
            let size = try #require(try db.query("PRAGMA page_size").first?.int("page_size"))
            offset = (page - 1) * size
        }
        let handle = try FileHandle(forWritingTo: file)
        try handle.seek(toOffset: UInt64(offset))
        try handle.write(contentsOf: Data(repeating: 0xFF, count: 512))
        try handle.close()

        do {
            let store = makeStore()
            #expect(try await store.loadShoes().map(\.name) == ["Kept Shoe"])
            await store.db.checkForDamage()
            #expect(FileManager.default.fileExists(atPath: note.path))
        }
        let store = makeStore()
        #expect(try await store.loadShoes().map(\.name) == (isMain ? [] : ["Kept Shoe"]))
        #expect(await store.db.wasMainSetAside == isMain)
        #expect(try await store.db.takeHealthStartedEmpty() == !isMain)
        #expect(!FileManager.default.fileExists(atPath: note.path))
    }

    @Test func dirtyOutboxAndTombstonesReplicateCleanlyBetweenDevices() async throws {
        let dirA = folder.appending(path: "deviceA", directoryHint: .isDirectory)
        let dirB = folder.appending(path: "deviceB", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }

        let storeA = makeStore(in: dirA)
        let storeB = makeStore(in: dirB)

        let racesA = try await storeA.createRace(RaceDraft(name: "Autumn Marathon", date: "2027-10-10", distance: "Marathon"))
        let race = try #require(racesA.first)

        // Collect dirty batch from Device A and apply on Device B (simulating CloudKit/Server sync).
        let mutations = try await storeA.db.collectDirtyMutations()
        #expect(mutations.races?.count == 1)

        var batch = SyncEntityBatch()
        batch.races = mutations.races ?? []
        try await storeB.db.applyRemoteSync(upserts: batch, tombstones: [])
        #expect(try await storeB.loadRaces().map(\.name) == ["Autumn Marathon"])

        // Delete on Device A -> tombstone deletes on Device B.
        try await storeA.db.markSent(mutations)
        _ = try await storeA.deleteRace(id: race.id)
        let delMutations = try await storeA.db.collectDirtyMutations()
        #expect(delMutations.tombstones?.contains { $0.entityType == .race && $0.entityId == race.id } == true)

        try await storeB.db.applyRemoteSync(upserts: SyncEntityBatch(), tombstones: delMutations.tombstones ?? [])
        #expect(try await storeB.loadRaces().isEmpty)
    }

    // MARK: Nothing the athlete planned or wrote gets lost

    @Test func movedAndSwappedDaysKeepTheirWorkouts() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let days = (1...4).map { TrainingWeekBuilder.addDays(DateFormatting.today(in: .current), $0) }
        func plan(_ title: String, on day: String) -> PlanDayChange {
            PlanDayChange(date: day, workout: WorkoutTemplate(title: title, workoutType: .easy, targetDurationMinutes: 30))
        }
        func titles(_ reports: [WeeklyReport]) -> [String: String] {
            Dictionary(uniqueKeysWithValues: reports.flatMap(\.analysis.plan).map { ($0.date, $0.title) })
        }
        _ = try await store.changePlanDays([plan("A", on: days[0]), plan("B", on: days[1])])
        #expect(titles(try await store.changePlanDays([.take(from: days[1], to: days[0]), .take(from: days[0], to: days[1])]))
            == [days[0]: "B", days[1]: "A"])
        // The cleared day first and last.
        #expect(titles(try await store.changePlanDays([.clear(days[0]), .take(from: days[0], to: days[2])])) == [days[1]: "A", days[2]: "B"])
        #expect(titles(try await store.changePlanDays([.take(from: days[2], to: days[3]), .clear(days[2])])) == [days[1]: "A", days[3]: "B"])
        #expect(try await store.db.collectDirtyMutations().tombstones == nil)
    }

    /// The same as in tests/planEditing.test.ts, without a server.
    @Test func zonesAreSavedByNameAndWorkedOutWhenPlanned() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let today = DateFormatting.today(in: .current)
        let days = (1...3).map { TrainingWeekBuilder.addDays(today, $0) }
        func setVdot(_ value: Double) async throws {
            _ = try await store.saveVdot(VdotUpdate(value: value, source: "manual", detail: "Test", effortDate: today))
        }
        func step(_ reports: [WeeklyReport], _ day: String) -> WorkoutStep? {
            reports.flatMap(\.analysis.plan).first { $0.date == day }?.structure?.blocks[0].steps[0]
        }
        func workout(_ step: WorkoutStep) -> WorkoutTemplate {
            WorkoutTemplate(title: "Zones", workoutType: .tempo, structure: WorkoutStructure(blocks: [.init(repeat: 1, steps: [step])]))
        }
        try await setVdot(50)
        let library = WorkoutLibrary(db: await store.db)
        let label = WorkoutStep(distanceMeters: 5000, targetZone: "paceT", purpose: "work")
        var ranged = label
        (ranged.minSpeedMps, ranged.maxSpeedMps) = (3, 3.1)
        let saved = library.save(workout(ranged)).workout
        #expect(saved == workout(label))

        let before = try #require(step(try await store.changePlanDays([PlanDayChange(date: days[0], workout: saved)]), days[0]))
        // `targetZoneRange` on the web gives the same.
        #expect(abs((before.minSpeedMps ?? 0) - 3.7345) < 0.001 && abs((before.maxSpeedMps ?? 0) - 3.9161) < 0.001)

        try await setVdot(55)
        let plan = try await store.changePlanDays([PlanDayChange(date: days[1], workout: saved), .take(from: days[0], to: days[2])])
        #expect(step(plan, days[0]) == before)
        #expect(try #require(step(plan, days[1])?.minSpeedMps) > #require(before.minSpeedMps))
        #expect(step(plan, days[2]) == step(plan, days[1]))
        // The plan's own goes back in the library by name.
        let planned = try #require(plan.flatMap(\.analysis.plan).first { $0.date == days[0] }?.template)
        #expect(planned.structure?.blocks[0].steps[0] == before)
        #expect(library.save(planned).workout.structure == saved.structure)

        // A range in percent goes by the same.
        #expect(TargetZone(rawValue: "vo2max:83-88")?.range(for: AthleteZones(vdot: 50)) == TargetZone.paceT.range(for: AthleteZones(vdot: 50)))
        #expect(TargetZone(rawValue: "hrmax:70-80.5")?.range(for: AthleteZones(maxHeartRate: 200)) == 140...161)
        #expect(TargetZone(rawValue: "hrmax:70-80.5")?.name == "70–80.5% HRmax")

        // Nothing to work a heart rate zone out from yet.
        let unknown = WorkoutStep(durationSeconds: 600, targetZone: "hrZ2", purpose: "work")
        #expect(step(try await store.changePlanDays([PlanDayChange(date: days[0], workout: workout(unknown))]), days[0]) == unknown)
        #expect(UnitFormatter(units: .km).target(of: unknown) == "Z2")
        // The watch gets what the zones are now.
        let athlete = AthleteZones(vdot: 55, heartRateZones: [2: 120...140])
        guard case .run(let run) = workout(unknown).resolved(for: athlete).watchPlan(date: today) else { return }
        #expect(run.structure?.blocks[0].steps[0].minHeartrate == 120)
    }

    /// The server finds a workout by the ID of its week.
    @Test func handPlannedWeeksKeepTheServersID() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let day = TrainingWeekBuilder.addDays(DateFormatting.today(in: .current), 1)
        _ = try await store.changePlanDays([PlanDayChange(date: day, workout: WorkoutTemplate(title: "A", workoutType: .cross, targetDurationMinutes: 30))])
        var item = try #require(try await store.db.listPlannedWorkouts().first)
        item.reportId = "from-server"
        try await store.db.savePlannedWorkout(item, markDirty: false)
        #expect(try await store.loadReports().map(\.id) == ["from-server"])
        #expect(try await store.changePlanDays([PlanDayChange(date: day, strength: .set(WorkoutTemplate(title: "S", workoutType: .strength)))]).map(\.id) == ["from-server"])
    }

    @Test func editsMadeDuringASyncStillGetSent() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let db = await makeStore().db
        func race(_ name: String, _ updatedAt: String) -> RaceEvent {
            RaceEvent(id: "r", name: name, date: "2027-05-01", distance: "10K", createdAt: "2026-01-01", updatedAt: updatedAt)
        }
        var saved = SavedWorkout(id: "s", workout: WorkoutTemplate(title: "S", workoutType: .easy), createdAt: "2026-01-01", updatedAt: "2026-01-01")
        try await db.saveRace(race("old", "2026-01-01"))
        try await db.saveSavedWorkout(saved)
        let sent = try await db.collectDirtyMutations()
        try await db.saveRace(race("new", "2026-01-02"))
        saved.lastUsedAt = "2026-01-03"
        try await db.saveSavedWorkout(saved)

        // The answer has what was sent, and a deletion from before the edit.
        var echo = SyncEntityBatch()
        (echo.races, echo.savedWorkouts) = (sent.races ?? [], sent.savedWorkouts ?? [])
        try await db.markSent(sent)
        try await db.applyRemoteSync(upserts: echo, tombstones: [SyncTombstone(entityType: .race, entityId: "r", deletedAt: "2026-01-01T12")])
        let left = try await db.collectDirtyMutations()
        #expect(left.races?.map(\.name) == ["new"])
        #expect(left.savedWorkouts?.first?.lastUsedAt == "2026-01-03")

        // One deleted here doesn't come back before the other side knows.
        try await db.deleteSavedWorkout(id: "s", deletedAt: "2026-01-04")
        try await db.applyRemoteSync(upserts: echo, tombstones: [])
        #expect(try await db.listSavedWorkouts().isEmpty)
        try await db.markSent(try await db.collectDirtyMutations())
        #expect(try await db.collectDirtyMutations().isEmpty)
    }

    @Test func worksOutRunsAgainForAppleHealthZonesAndTheAthletesMaximum() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        let today = DateFormatting.today(in: .current)
        func upload(_ workouts: [HealthWorkoutUpload]? = nil, zones: [Int]?) async throws {
            _ = try await store.ingestAppleHealth(AppleHealthSyncRequest(
                enable: true, characteristics: HealthCharacteristicsUpload(biologicalSex: "male", heartRateZoneStarts: zones), workouts: workouts,
                dailyMetrics: [HealthDailyUpload(date: today, restingHeartRate: 50)], final: true
            ))
        }
        func run() async throws -> HealthRunSummary? { try await store.loadRuns().runs.first?.health }
        func setMax(_ bpm: Int?) async throws {
            var athlete = try await store.loadSettings().athlete
            athlete.maxHeartRate = bpm
            _ = try await store.updateSettings(SettingsPatch(athlete: athlete))
        }

        // With a maximum of 190 and a resting heart rate of 50, 150 bpm is in zone 3.
        try await upload([HealthWorkoutUpload(
            id: "run", activityType: "running", startDate: "\(today)T00:10:00Z", endDate: "\(today)T00:40:00Z", durationSeconds: 1800,
            distanceMeters: 5000, stats: .init(heartRate: .init(avg: 150, max: 190)),
            series: .init(heartRate: stride(from: 0, through: 1800, by: 5).map { [Double($0), (900...915).contains($0) ? 190 : 150] })
        )], zones: nil)
        let estimated = try await run()
        #expect(estimated?.hrZoneSeconds == [0, 0, 1780, 0, 20])

        try await upload(zones: [120, 130, 145, 170])
        #expect(try await run()?.hrZoneSeconds == [0, 0, 0, 1780, 20])
        #expect(try await run()?.trimp == estimated?.trimp)
        try await setMax(210)
        #expect(try await run()?.hrZoneSeconds == [0, 0, 0, 1780, 20])
        #expect(try #require(await run()?.trimp) < #require(estimated?.trimp))
        let health = try await store.loadFitness().health
        #expect(health?.maxHeartRate == 210 && health?.zonesSource == "apple_health")
        #expect(health?.zones.map(\.minBpm) == [115, 120, 130, 145, 170])

        // The iPad has the same zones, which only the iPhone reads.
        #expect(try await store.db.collectDirtyMutations().settings?.heartRateZones?.value == [120, 130, 145, 170])

        // Zones that can't be read right now stay. Ones that are gone don't.
        try await upload(zones: nil)
        #expect(try await run()?.hrZoneSeconds == [0, 0, 0, 1780, 20])
        try await upload(zones: [])
        try await setMax(nil)
        #expect(try await run()?.hrZoneSeconds == estimated?.hrZoneSeconds)
        #expect(try await run()?.trimp == estimated?.trimp)
    }

    @Test func deletingAllDataAlsoDeletesItFromICloud() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = makeStore()
        _ = try await store.createShoe(ShoeDraft(name: "Shoe"))
        _ = try await store.ingestAppleHealth(AppleHealthSyncRequest(
            workouts: [
                HealthWorkoutUpload(id: "run", activityType: "running", startDate: "2026-12-01T10:00:00Z", endDate: "2026-12-01T10:30:00Z", durationSeconds: 1800),
                HealthWorkoutUpload(id: "gym", activityType: "strength", startDate: "2026-12-01T10:00:00Z", endDate: "2026-12-01T10:30:00Z", durationSeconds: 1800),
            ],
            dailyMetrics: [HealthDailyUpload(date: "2026-12-01", restingHeartRate: 50)], final: true
        ))
        try await store.deleteAllData()
        let deleted = try await store.db.collectDirtyMutations().tombstones ?? []
        #expect(Set(deleted.map(\.entityType)) == [.shoe, .activityRun, .activityOther, .dailyMetrics])
        try await store.db.markDeletionSent(.activityRun, id: "run")
        #expect(try await store.db.collectDirtyMutations().tombstones?.contains { $0.entityType == .activityRun } == false)
    }

    @Test func bringsOverThePreviousVersionsTrainingOnce() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let base = folder.appending(path: "support", directoryHint: .isDirectory)
        let photos = base.appending(path: "Training/shoe-photos", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: photos, withIntermediateDirectories: true)
        try Data("photo".utf8).write(to: photos.appending(path: "s1.jpg"))
        let old = try SQLiteConnection(url: base.appending(path: "Training/training.db"))
        try old.execute("""
        CREATE TABLE kv_store (key, value, updated_at);
        INSERT INTO kv_store VALUES ('athlete_profile', '{"name":"Runner","units":"km"}', '2026-11-01'), ('theme_color', '"grape"', '2026-11-01');
        CREATE TABLE shoes (id, name, brand, initial_distance_meters, max_distance_meters, retired, retired_at, image_filename, image_updated_at, notes, accent_color, sort_order, created_at, updated_at);
        INSERT INTO shoes VALUES ('s1', 'Old Shoe', NULL, 1000, NULL, 0, NULL, 's1.jpg', '2026-11-01', NULL, NULL, 0, '2026-11-01', '2026-11-01');
        CREATE TABLE races (id, name, date, distance, goal_time, notes, created_at, finish_time, finish_run_id);
        INSERT INTO races VALUES ('r1', 'Old Race', '2027-05-01', '10K', NULL, NULL, '2026-11-01', NULL, NULL);
        CREATE TABLE weekly_reports (id, created_at, amended_at, data_source, generator_mode, plan_start_date, analysis_json);
        INSERT INTO weekly_reports VALUES
          ('older', '2026-11-01', NULL, 'apple_health', 'manual', '2027-01-04', '{"plan":[{"id":"hidden","dayOfWeek":"","date":"2027-01-04","title":"Hidden","workoutType":"easy","targetDistanceKm":5,"targetDurationMinutes":30}]}'),
          ('newer', '2026-11-02', NULL, 'apple_health', 'manual', '2027-01-04', '{"plan":[{"id":"w1","dayOfWeek":"","date":"2027-01-04","title":"Shown","workoutType":"easy","targetDistanceKm":5,"targetDurationMinutes":30},{"broken":true}]}');
        """)
        try Data(#"{"version":1,"saved":[{"id":"W","workout":{"title":"Mine","workoutType":"easy"},"createdAt":"2026-11-01","updatedAt":"2026-11-01"}],"recent":[],"unsent":[],"deleted":[]}"#.utf8)
            .write(to: base.appending(path: "workouts.json"))

        let database = folder.appending(path: "new", directoryHint: .isDirectory)
        let store = LocalTrainingStore(db: LocalDatabase(folder: database, legacyFolder: base))
        #expect(try await store.loadSettings().athlete.name == "Runner")
        #expect(try await store.loadSettings().themeColor == .grape)
        #expect(try await store.loadShoes().map(\.name) == ["Old Shoe"])
        #expect(try await store.shoeImageData(id: "s1") == Data("photo".utf8))
        #expect(try await store.loadReports().flatMap(\.analysis.plan).map(\.title) == ["Shown"])
        #expect(try await store.db.listSavedWorkouts().map(\.workout.title) == ["Mine"])
        #expect(await store.db.problem == nil)
        // It still has to go to iCloud or the server, and one deleted now stays deleted.
        #expect(try await store.db.collectDirtyMutations().races?.map(\.name) == ["Old Race"])
        _ = try await store.deleteRace(id: "r1")
        let again = LocalTrainingStore(db: LocalDatabase(folder: database, legacyFolder: base))
        #expect(try await again.loadRaces().isEmpty)
    }
}
