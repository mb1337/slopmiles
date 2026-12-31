import Foundation
@testable import SlopMiles
import Testing

@Suite("Local-first native Swift SQLite database and sync")
struct LocalDatabaseTests {
    private let folder = URL.temporaryDirectory.appending(path: "slopmiles-localdb-\(UUID().uuidString)", directoryHint: .isDirectory)

    private func makeStore(in dir: URL? = nil) -> LocalTrainingStore {
        LocalTrainingStore(db: LocalDatabase(folder: dir ?? folder))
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

        let afterShoes = try await client.shoes()
        #expect(afterShoes.first?.loggedDistanceMeters == 6000)

        // Fitness & VDOT computation natively in Swift.
        _ = try await client.saveVdot(VdotUpdate(value: 52, source: "manual", detail: "5K", effortDate: today))
        let fitness = try await client.fitness()
        #expect(fitness.currentVdot?.value == 52)
        #expect(fitness.predictions.count == 4)
        #expect(fitness.health != nil)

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
        try await storeA.db.clearAllDirtyFlagsAndTombstones()
        _ = try await storeA.deleteRace(id: race.id)
        let delMutations = try await storeA.db.collectDirtyMutations()
        #expect(delMutations.tombstones?.contains { $0.entityType == .race && $0.entityId == race.id } == true)

        try await storeB.db.applyRemoteSync(upserts: SyncEntityBatch(), tombstones: delMutations.tombstones ?? [])
        #expect(try await storeB.loadRaces().isEmpty)
    }
}
