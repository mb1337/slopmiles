import Foundation
import HealthKit
import Testing
import WorkoutKit
@testable import SlopMiles

/// Stands in for iOS, which keeps the scheduled workouts.
private final class FakeScheduler: WatchWorkoutScheduling {
    var isSupported = true
    var maxCount = 50
    var authorized = true
    var items: [ScheduledWorkoutPlan] = []
    var changes = 0

    func isAuthorized() async -> Bool { authorized }
    func requestAuthorization() async -> Bool { authorized }
    func scheduled() async -> [ScheduledWorkoutPlan] { items }
    func schedule(_ plan: WorkoutPlan, at date: DateComponents) async {
        changes += 1
        guard items.count < maxCount else { return }
        items.append(ScheduledWorkoutPlan(plan, date: date))
    }
    func remove(_ plan: WorkoutPlan, at date: DateComponents) async {
        changes += 1
        items.removeAll { $0.plan.id == plan.id }
    }
    func markComplete(_ plan: WorkoutPlan, at date: DateComponents) async {
        changes += 1
        for index in items.indices where items[index].plan.id == plan.id { items[index].complete = true }
    }
}

@Suite("Apple Watch workouts")
struct WatchWorkoutTests {
    private let today = "2026-12-16"

    private func run(_ day: String, type: WorkoutType = .easy, structure: WorkoutStructure? = nil) -> PlannedWorkout {
        PlannedWorkout(
            id: "w-\(day)", dayOfWeek: "", date: day, scheduledTime: "06:30", title: "Run \(day)",
            workoutType: type, targetDistanceKm: 8, targetDurationMinutes: 45, structure: structure
        )
    }

    private func schedule(_ workouts: [PlannedWorkout], today: String? = nil) -> WatchSchedule {
        let report = WeeklyReport(
            id: "r", createdAt: "2026-12-13T00:00:00Z", weekStartDate: "2026-12-07", weekEndDate: "2026-12-13",
            planStartDate: "2026-12-14", planEndDate: "2026-12-20", dataSource: "apple_health",
            generatorMode: "", modelUsed: "", triggerType: "", runsCount: 0, totalDistanceKm: 0,
            totalMovingSeconds: 0, totalElevationMeters: 0,
            analysis: WeeklyReviewAnalysis(reviewMarkdown: "", plan: workouts)
        )
        let day = today ?? self.today
        return WatchWorkoutBuilder.schedule(
            weeks: TrainingWeekBuilder.build(
                reports: [report], runs: [], races: [], today: day, reviewDayOfWeek: 0, dataSource: "apple_health"
            ),
            today: day, units: .mi, defaultTimes: nil
        )
    }

    private func controller(_ scheduler: FakeScheduler) -> WatchWorkoutController {
        WatchWorkoutController(
            serverURL: URL(string: "http://test")!,
            defaults: UserDefaults(suiteName: UUID().uuidString)!,
            scheduler: scheduler
        )
    }

    @Test func intervalsBecomeACustomWorkout() throws {
        let structure = WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 900),
            blocks: [
                .init(repeat: 4, steps: [
                    WorkoutStep(distanceMeters: 800, minSpeedMps: 4, maxSpeedMps: 4.2, purpose: "work"),
                    WorkoutStep(durationSeconds: 120, purpose: "recovery"),
                ]),
                .init(repeat: 1, steps: [WorkoutStep(distanceMeters: 1609, minHeartrate: 150, maxHeartrate: 160, purpose: "work")]),
            ],
            cooldown: WorkoutStep()
        )
        let workout = try #require(WatchWorkoutBuilder.watchWorkout(
            for: run("2026-12-17", type: .intervals, structure: structure), units: .mi, defaultTimes: nil
        ))
        guard case .custom(let custom) = workout.plan.workout else {
            Issue.record("Expected a custom workout")
            return
        }
        #expect(custom.activity == .running)
        #expect(custom.displayName == "Run 2026-12-17")
        #expect(custom.warmup?.goal == .time(900, .seconds))
        #expect(custom.blocks.map(\.iterations) == [4, 1])
        #expect(custom.blocks[0].steps.map(\.purpose) == [.work, .recovery])
        #expect(custom.blocks[0].steps[0].step.goal == .distance(800, .meters))
        #expect(custom.location == .outdoor)
        // A pace is only shown, as the step's name.
        #expect(custom.blocks[0].steps[0].step.alert == nil)
        #expect(custom.blocks[0].steps[0].step.displayName == "6:23–6:42 /mi")
        #expect(custom.blocks[0].steps[1].step.displayName == nil)
        #expect(custom.blocks[1].steps[0].step.goal == .distance(1, .miles))
        #expect(custom.blocks[1].steps[0].step.alert is HeartRateRangeAlert)
        #expect(custom.cooldown?.goal == .open)
        #expect(try WorkoutPlan(from: workout.plan.dataRepresentation) == workout.plan)
        #expect(workout.date == DateComponents(year: 2026, month: 12, day: 17, hour: 6, minute: 30))
    }

    @Test func steadyRunsKeepAnOrdinaryGoal() throws {
        let workout = try #require(WatchWorkoutBuilder.watchWorkout(for: run("2026-12-17"), units: .mi, defaultTimes: nil))
        guard case .goal(let goal) = workout.plan.workout else {
            Issue.record("Expected a goal workout")
            return
        }
        #expect(goal.goal == .time(45, .minutes))
        #expect(WatchWorkoutBuilder.watchWorkout(for: run("2026-12-17", type: .strength), units: .mi, defaultTimes: nil) == nil)
        #expect(WatchWorkoutBuilder.watchWorkout(for: run("2026-12-17", type: .rest), units: .mi, defaultTimes: nil) == nil)
    }

    @Test func treadmillRunsGoByTimeAndHeartRate() throws {
        func plan(_ workout: PlannedWorkout) throws -> WorkoutPlan {
            try #require(WatchWorkoutBuilder.watchWorkout(for: workout, units: .mi, defaultTimes: nil)).plan
        }
        var steady = run("2026-12-17")
        steady.treadmill = true
        steady.targetDistanceKm = 0
        guard case .goal(let goal) = try plan(steady).workout else {
            Issue.record("Expected a goal workout")
            return
        }
        #expect(goal.location == .indoor)
        #expect(goal.goal == .time(45, .minutes))

        let withoutRange = try plan(steady).id
        steady.targetHrZone = "Z2 (135–148 bpm)"
        #expect(try plan(steady).id != withoutRange)
        guard case .custom(let guided) = try plan(steady).workout else {
            Issue.record("Expected a custom workout")
            return
        }
        #expect(guided.location == .indoor)
        let step = try #require(guided.blocks.first?.steps.first?.step)
        #expect(step.goal == .time(2700, .seconds))
        #expect(step.displayName == "135–148 bpm")
        let alert = try #require(step.alert as? HeartRateRangeAlert)
        #expect(alert.target.lowerBound.value == 135 || alert.target.lowerBound.converted(to: .hertz).value == 135.0 / 60)

        // The belt speed is shown with it, or on its own.
        steady.targetPaceDescription = "6.4 mph at 1%, conversational"
        guard case .custom(let withSpeed) = try plan(steady).workout else {
            Issue.record("Expected a custom workout")
            return
        }
        #expect(withSpeed.blocks[0].steps[0].step.displayName == "6.4 mph at 1% · 135–148 bpm")
        #expect(withSpeed.blocks[0].steps[0].step.alert is HeartRateRangeAlert)
        let belt = WorkoutStep(durationSeconds: 90, minSpeedMps: 9.0 * 0.44704, maxSpeedMps: 9.4 * 0.44704)
        #expect(UnitFormatter(units: .mi).target(of: belt, treadmill: true) == "9.0–9.4 mph")
        #expect(UnitFormatter(units: .km).target(of: belt, treadmill: true) == "14.5–15.1 km/h")

        let hill = WorkoutStep(durationSeconds: 60, inclinePercent: 6.5)
        #expect(UnitFormatter(units: .mi).target(of: hill, treadmill: true) == "6.5% incline")
        #expect(UnitFormatter(units: .mi).target(of: WorkoutStep(durationSeconds: 60), treadmill: true) == nil)

        // The same range on an outdoor run stays an ordinary run.
        steady.treadmill = nil
        guard case .goal = try plan(steady).workout else {
            Issue.record("Expected a goal workout")
            return
        }
    }

    @Test func shortStepsHaveNoHeartRateAlert() throws {
        func alert(seconds: Double) -> (any WorkoutAlert)? {
            let structure = WorkoutStructure(blocks: [.init(repeat: 6, steps: [
                WorkoutStep(durationSeconds: seconds, minHeartrate: 165, maxHeartrate: 175, purpose: "work"),
            ])])
            return WatchWorkoutBuilder.customWorkout(structure, title: "", location: .indoor, units: .mi)
                .blocks[0].steps[0].step.alert
        }
        #expect(alert(seconds: 90) == nil)
        #expect(alert(seconds: 180) != nil)
    }

    @Test func sendsOnlyRunsStillToDo() {
        var done = run("2026-12-16")
        done.completed = true
        let result = schedule([run("2026-12-15"), done, run("2026-12-17"), run("2026-12-18", type: .cross), run("2026-12-19")])
        #expect(result.upcoming.map(\.workoutID) == ["w-2026-12-17", "w-2026-12-19"])
        #expect(result.completed.count == 1)
    }

    @Test func followsThePlan() async throws {
        let scheduler = FakeScheduler()
        let watch = controller(scheduler)
        watch.update(schedule([run("2026-12-16"), run("2026-12-17"), run("2026-12-18")]))
        await watch.finishUpdates()
        #expect(scheduler.items.isEmpty, "nothing is sent until it's turned on")

        try await watch.enable()
        #expect(scheduler.items.count == 3)
        #expect(watch.scheduledWorkoutIDs.count == 3)

        // Today's run is done with the lap button, Thursday's moves, Friday's becomes a rest day.
        var done = run("2026-12-16")
        done.completed = true
        var moved = run("2026-12-17")
        moved.scheduledTime = "18:00"
        watch.update(schedule([done, moved, run("2026-12-18", type: .rest)]))
        await watch.finishUpdates()
        #expect(scheduler.items.map(\.complete) == [true, false])
        #expect(scheduler.items.last?.date.hour == 18)
        #expect(watch.scheduledWorkoutIDs == ["w-2026-12-17"])

        // The same plan again changes nothing.
        let before = scheduler.changes
        watch.update(schedule([done, moved, run("2026-12-18", type: .rest)]))
        await watch.recheck()
        #expect(scheduler.changes == before)

        // Turning it off keeps only what was done.
        await watch.disable()
        #expect(scheduler.items.map(\.complete) == [true])
        #expect(watch.scheduledWorkoutIDs.isEmpty)
    }

    @Test func clearsMissedAndOldRuns() async throws {
        let scheduler = FakeScheduler()
        let watch = controller(scheduler)
        watch.update(schedule([run("2026-12-16"), run("2026-12-17")]))
        try await watch.enable()
        scheduler.items[0].complete = true

        watch.update(schedule([run("2026-12-16"), run("2026-12-17")], today: "2026-12-18"))
        await watch.finishUpdates()
        #expect(scheduler.items.map(\.date.day) == [16], "a missed run goes, a done one stays")

        watch.update(schedule([], today: "2026-12-24"))
        await watch.finishUpdates()
        #expect(scheduler.items.isEmpty, "done runs go after a week, so they don't use up the limit")
    }

    @Test func reportsWhatDidNotArrive() async throws {
        let scheduler = FakeScheduler()
        scheduler.authorized = false
        let watch = controller(scheduler)
        watch.update(schedule([run("2026-12-16"), run("2026-12-17")]))
        await #expect(throws: APIError.self) { try await watch.enable() }
        #expect(!watch.isEnabled)

        scheduler.authorized = true
        scheduler.maxCount = 1
        try await watch.enable()
        #expect(watch.scheduledWorkoutIDs == ["w-2026-12-16"])
        #expect(watch.lastError != nil)

        scheduler.authorized = false
        await watch.recheck()
        #expect(!watch.isAllowed)
    }

    @Test func signingOutClearsTheWatch() async throws {
        let scheduler = FakeScheduler()
        let watch = controller(scheduler)
        watch.update(schedule([run("2026-12-17")]))
        try await watch.enable()
        watch.stop()
        watch.update(schedule([run("2026-12-18")]))
        await watch.finishUpdates()
        #expect(scheduler.items.isEmpty)
    }
}
