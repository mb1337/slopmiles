import Foundation
import Testing
@testable import SlopMiles

@Suite("Widget snapshot")
struct WidgetSnapshotTests {
    private func workout(_ id: String, _ date: String, _ type: WorkoutType, minutes: Double, km: Double = 0, completed: Bool? = nil) -> PlannedWorkout {
        PlannedWorkout(
            id: id, dayOfWeek: "monday", date: date, title: "\(type.rawValue) \(id)",
            workoutType: type, targetDistanceKm: km, targetDurationMinutes: minutes, completed: completed
        )
    }

    private func report(id: String, start: String, end: String, created: String, plan: [PlannedWorkout]) -> WeeklyReport {
        WeeklyReport(
            id: id, createdAt: created, amendedAt: nil,
            weekStartDate: start, weekEndDate: end, planStartDate: start, planEndDate: end,
            generatorMode: "demo", modelUsed: "demo", triggerType: "manual",
            runsCount: 0, totalDistanceKm: 0, totalMovingSeconds: 0, totalElevationMeters: 0, avgHeartrate: nil,
            analysis: WeeklyReviewAnalysis(reviewMarkdown: "", plan: plan), planVdot: nil
        )
    }

    /// Mon Dec 7 – Sun Dec 13 2026 and the week after; today is Wednesday Dec 9.
    private func snapshot(today: String = "2026-12-09", tempoDone: Bool = false) -> WidgetSnapshot {
        let thisWeek = report(id: "this", start: "2026-12-07", end: "2026-12-13", created: "2026-12-06T00:00:00Z", plan: [
            workout("mon", "2026-12-07", .easy, minutes: 40, completed: true),
            workout("wed", "2026-12-09", .tempo, minutes: 50, km: 10, completed: tempoDone),
            workout("thu", "2026-12-10", .rest, minutes: 0),
            workout("sat", "2026-12-12", .long, minutes: 90, km: 18),
        ])
        let nextWeek = report(id: "next", start: "2026-12-14", end: "2026-12-20", created: "2026-12-13T00:00:00Z", plan: [
            workout("tue", "2026-12-15", .intervals, minutes: 60),
        ])
        let run = SyncedRun(
            id: "r1", name: "Easy", sportType: "Run",
            startDate: "2026-12-07T13:00:00Z", startDateLocal: "2026-12-07T07:00:00Z",
            distanceMeters: 8000, movingTimeSeconds: 2400, elapsedTimeSeconds: 2400,
            totalElevationGainMeters: 30, averageSpeedMps: 3.33, source: "apple_health"
        )
        let weeks = TrainingWeekBuilder.build(
            reports: [thisWeek, nextWeek], runs: [run], races: [],
            today: today, reviewDayOfWeek: 0, dataSource: nil
        )
        return WidgetSnapshotBuilder.build(
            weeks: weeks, today: today, theme: .cobalt, units: UnitFormatter(units: .mi), defaultTimes: nil
        )
    }

    @Test func buildsCurrentAndNextWeek() throws {
        let snapshot = snapshot()
        #expect(snapshot.weeks.map(\.startDate) == ["2026-12-07", "2026-12-14"])

        let week = try #require(snapshot.week(containing: "2026-12-09"))
        #expect(week.loggedMinutes == 40)
        #expect(week.targetMinutes == 180) // run workouts only: 40 + 50 + 90
        #expect(week.percent == 22)
        #expect(week.distance == "5.0 mi")
        #expect(week.pace == "8:03 /mi")
        #expect(week.elevation == "+98 ft")
        #expect(week.heartRate == "—")
        #expect(snapshot.week(containing: "2026-12-15")?.targetMinutes == 60)
        #expect(snapshot.accentLight == 0x2563EB)
    }

    @Test func listsUpcomingWorkoutsWithoutRestDays() {
        let workouts = snapshot().workouts
        #expect(workouts.map(\.id) == ["wed", "sat", "tue"])
        #expect(workouts[0].targetDistance == "6.2 mi")
        #expect(workouts[0].scheduledTime == "07:00") // the "monday" default time
        #expect(workouts[0].typeLabel == "Tempo")
    }

    @Test func nextWorkoutSkipsDoneWorkoutsAndRollsOverDays() {
        #expect(snapshot().nextWorkout(onOrAfter: "2026-12-09")?.id == "wed")
        #expect(snapshot(tempoDone: true).nextWorkout(onOrAfter: "2026-12-09")?.id == "sat")
        // The widget moves on at midnight without a new snapshot.
        #expect(snapshot().nextWorkout(onOrAfter: "2026-12-13")?.id == "tue")
        #expect(snapshot().nextWorkout(onOrAfter: "2026-12-16") == nil)
        #expect(snapshot().lastDay == "2026-12-20")
    }

    @Test func storeSavesOnlyChangesAndClears() throws {
        let suite = "widget-snapshot-tests-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let value = snapshot()
        #expect(WidgetSnapshotStore.save(value, to: defaults))
        #expect(!WidgetSnapshotStore.save(value, to: defaults))
        #expect(WidgetSnapshotStore.load(from: defaults) == value)
        #expect(WidgetSnapshotStore.save(nil, to: defaults))
        #expect(WidgetSnapshotStore.load(from: defaults) == nil)
        #expect(!WidgetSnapshotStore.save(nil, to: defaults))
    }
}
