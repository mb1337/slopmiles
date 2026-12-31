import Foundation
import Testing
@testable import SlopMiles

/// Training on this phone, through the same client that talks to a server.
struct TrainingEngineTests {
    private let folder = URL.temporaryDirectory.appending(path: "engine-\(UUID().uuidString)", directoryHint: .isDirectory)

    private func client() -> APIClient { .onThisPhone(TrainingEngine(folder: folder)) }

    private func upload(_ client: APIClient, id: String, start: String, end: String, meters: Double) async throws -> AppleHealthSyncResponse {
        let series = (0...36).map { "[\($0 * 50),\(Double($0) * meters / 36)]" }.joined(separator: ",")
        let body = """
            {"enable":true,"final":true,"device":{"id":"this-phone"},"dailyMetrics":[{"date":"2026-11-02","restingHeartRate":50}],
             "workouts":[{"id":"\(id)","activityType":"running","startDate":"\(start)","endDate":"\(end)",
              "timeZone":"America/New_York","durationSeconds":1800,"distanceMeters":\(meters),"series":{"distance":[\(series)]}}]}
            """
        let data = try await client.sendBinary(.post, "api/apple-health/sync", data: Data(body.utf8), contentType: "application/json")
        return try JSONDecoder().decode(AppleHealthSyncResponse.self, from: data)
    }

    @Test func importsARunMatchesItToThePlanAndKeepsIt() async throws {
        let client = client()
        _ = try await client.setTimeZone("America/New_York")
        let today = DateFormatting.today(in: try #require(TimeZone(identifier: "America/New_York")))
        let reports = try await client.changePlanDays([
            .init(date: today, workout: WorkoutTemplate(title: "Easy 30", workoutType: .easy, targetDurationMinutes: 30)),
        ])
        let workout = try #require(reports.first?.analysis.plan.first)
        #expect(workout.completed != true)

        let noon = try #require(ISO8601DateFormatter().date(from: "\(today)T17:00:00Z"))
        let response = try await upload(
            client, id: "run-1", start: noon.formatted(.iso8601), end: noon.addingTimeInterval(1800).formatted(.iso8601), meters: 5000
        )
        #expect(response.upserted?.runs == 1)
        // A late evening run in New York, after midnight in UTC, on the day the clocks change.
        _ = try await upload(client, id: "run-2", start: "2026-11-02T03:30:00Z", end: "2026-11-02T04:00:00Z", meters: 6000)

        // Another engine reads it from the files.
        let later = self.client()
        #expect(try await later.reports().first?.analysis.plan.first?.completed == true)
        let runs = try await later.runs().runs
        let evening = try #require(runs.first { $0.id == "run-2" })
        #expect(evening.startDateLocal?.hasPrefix("2026-11-01T22:30:00") == true)
        #expect(evening.splits?.count == 6)
        #expect(try await later.fitness().health != nil)
    }

    @Test func aWeekGoesFromOnePhoneToAnotherWithNothingPrivate() async throws {
        let mine = client(), theirs = TrainingEngine(folder: folder.appending(path: "theirs"))
        let today = DateFormatting.today(in: .current)
        let days = (0..<7).map { TrainingWeekBuilder.addDays(today, $0) }
        func week(_ reports: [WeeklyReport]) throws -> TrainingWeek {
            // Starts today, so none of its days are over.
            let dow = (TrainingWeekBuilder.weekday(of: today) + 5) % 7
            let weeks = TrainingWeekBuilder.build(
                reports: reports, runs: [], races: [], today: today, reviewDayOfWeek: dow, dataSource: "apple_health"
            )
            return try #require(weeks.first { $0.isCurrentWeek })
        }
        _ = try await mine.setTimeZone(TimeZone.current.identifier)
        let strength = try #require(WorkoutTemplate.starters.first { $0.isStrength })
        let intervals = try #require(WorkoutTemplate.starters.first { $0.workoutType == .intervals })
        var reports = try await mine.changePlanDays([
            .init(date: days[1], workout: .set(intervals), strength: .set(strength)), .init(date: days[3], workout: strength),
        ])
        let report = try #require(reports.first), planned = try #require(report.analysis.plan.first { $0.date == days[1] })
        reports = [try await mine.updateWorkout(reportID: report.id, workoutID: planned.id, patch: .init(athleteNotes: "secret"))]

        let shared = try week(reports)
        let data = try WorkoutFile.encode(try #require(WeekFile(shared)))
        let text = String(decoding: data, as: UTF8.self)
        for secret in ["secret", planned.id, report.id, days[1], "completed"] { #expect(!text.contains(secret)) }

        guard case .week(let file) = try WorkoutFile.read(data) else { Issue.record("Not a week"); return }
        let other = APIClient.onThisPhone(theirs)
        _ = try await other.setTimeZone(TimeZone.current.identifier)
        let copied = try week(try await other.changePlanDays(file.changes(in: try week([]))))
        #expect(copied.days[1].workout?.template == intervals)
        #expect(copied.days[1].workout?.strengthTemplate == strength)
        #expect(copied.days[3].workout?.template == strength)
        #expect(copied.days.count { $0.plannedWorkout != nil } == 2)

        // Reminders are on until the athlete turns them off. They go away with the workout.
        #expect(try await other.upcomingReminders().count == 2)
        _ = try await other.changePlanDays([.clear(days[1]), .clear(days[3])])
        #expect(try await other.upcomingReminders().isEmpty)
    }

    @Test func answersErrorsLikeAServer() async throws {
        let client = client()
        await #expect(throws: APIError.server(status: 404, message: "Race not found")) { try await client.deleteRace(id: "nope") }
        await #expect(throws: APIError.server(status: 404, message: "This needs a SlopMiles server.")) { try await client.schedulerStatus() }
    }

    @Test func keepsShoePhotos() async throws {
        let client = client()
        let shoe = try #require(try await client.createShoe(ShoeDraft(name: "Daily")).first)
        let photo = Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data(repeating: 7, count: 100)
        _ = try await client.uploadShoeImage(id: shoe.id, imageData: photo)
        #expect(try await client.shoeImageData(id: shoe.id, version: nil) == photo)
        _ = try await client.deleteShoe(id: shoe.id)
        #expect(try FileManager.default.contentsOfDirectory(atPath: folder.appending(path: "shoe-photos").path).isEmpty)
    }

    @Test func setsAnUnreadableDatabaseAsideAndStartsOver() async throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let damaged = Data("not a database, but someone's training all the same".utf8)
        try damaged.write(to: folder.appending(path: "training.db"))
        let engine = TrainingEngine(folder: folder)
        #expect(try await APIClient.onThisPhone(engine).races().isEmpty)
        #expect(await engine.problem != nil)
        let kept = try #require(try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
            .first { $0.lastPathComponent.hasPrefix("training-unreadable") && $0.pathExtension == "db" })
        #expect(try Data(contentsOf: kept) == damaged)
    }

    @Test func leavesAppleHealthOutOfBackupsAndNoticesWhenItIsGone() async throws {
        let first = TrainingEngine(folder: folder)
        #expect(try await first.takeLostHealthData())
        #expect(try await !first.takeLostHealthData())
        let health = folder.appending(path: "health")
        #expect(try health.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
        #expect(try await !TrainingEngine(folder: folder).takeLostHealthData())
    }

    @Test func startsADamagedCopyOfAppleHealthOverAndKeepsTheRest() async throws {
        do {
            let client = APIClient.onThisPhone(TrainingEngine(folder: folder))
            _ = try await client.createShoe(ShoeDraft(name: "Daily"))
        }
        // The first page, with the header, is still fine.
        let file = folder.appending(path: "health/health.db")
        var data = try Data(contentsOf: file)
        try #require(data.count > 4096)
        data.replaceSubrange(4096..<data.count, with: Data(repeating: 0xAB, count: data.count - 4096))
        try data.write(to: file)

        let engine = TrainingEngine(folder: folder)
        #expect(try await APIClient.onThisPhone(engine).shoes().map(\.name) == ["Daily"])
        #expect(try await engine.takeLostHealthData())
        #expect(await engine.problem == nil)
    }

    @Test func stopsMovingWhenAPhotoDoesNotArrive() async throws {
        let there = folder.appending(path: "server"), photos = there.appending(path: "shoe-photos")
        let mine = APIClient.onThisPhone(TrainingEngine(folder: folder)), theirs = APIClient.onThisPhone(TrainingEngine(folder: there))
        let shoe = try #require(try await mine.createShoe(ShoeDraft(name: "Daily")).first)
        let photo = Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data(repeating: 7, count: 100)
        _ = try await mine.uploadShoeImage(id: shoe.id, imageData: photo)
        _ = try await theirs.shoes()
        // A file where the folder was, so storing one fails.
        try FileManager.default.removeItem(at: photos)
        try Data().write(to: photos)
        await #expect(throws: APIError.self) { try await TrainingMove.copy(from: mine, to: theirs) }

        try FileManager.default.removeItem(at: photos)
        try FileManager.default.createDirectory(at: photos, withIntermediateDirectories: true)
        try await TrainingMove.copy(from: mine, to: theirs)
        #expect(try await theirs.shoeImageData(id: shoe.id, version: nil) == photo)
    }

    @Test func movesTrainingToAServerAndBackWithoutLosingAny() async throws {
        // The server runs the same code. Here it's another engine.
        let phone = TrainingEngine(folder: folder), server = TrainingEngine(folder: folder.appending(path: "server"))
        let mine = APIClient.onThisPhone(phone), theirs = APIClient.onThisPhone(server)
        #expect(try await mine.exportTraining().isEmpty)
        let today = DateFormatting.today(in: .current)
        _ = try await mine.setTimeZone(TimeZone.current.identifier)
        let plan = try await mine.changePlanDays([
            .init(date: today, workout: WorkoutTemplate(title: "Easy 30", workoutType: .easy, targetDurationMinutes: 30)),
        ])
        let shoe = try #require(try await mine.createShoe(ShoeDraft(name: "Daily")).first)
        let photo = Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data(repeating: 7, count: 100)
        _ = try await mine.uploadShoeImage(id: shoe.id, imageData: photo)

        let check = try await theirs.importTraining(try await mine.exportTraining(), check: true)
        #expect(check.counts["weeks"] == 1 && check.counts["shoes"] == 1 && check.keptWeeks.isEmpty)
        #expect(try await theirs.reports().isEmpty)
        // The second time stands for one after the connection broke.
        for _ in 0..<2 { try await TrainingMove.copy(from: mine, to: theirs) }
        #expect(try await theirs.reports().map(\.id) == plan.map(\.id))
        #expect(try await theirs.shoeImageData(id: shoe.id, version: nil) == photo)

        try await phone.erase()
        #expect(try await mine.exportTraining().isEmpty)
        #expect(try await phone.takeLostHealthData())
        try await TrainingMove.copy(from: theirs, to: mine)
        #expect(try await mine.reports() == plan)
        #expect(try await mine.shoeImageData(id: shoe.id, version: nil) == photo)
    }
}
