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

    private func run(
        _ day: String,
        type: WorkoutType = .easy,
        structure: WorkoutStructure? = nil,
        strengthAddon: String? = nil,
        strengthStructure: StrengthStructure? = nil
    ) -> PlannedWorkout {
        PlannedWorkout(
            id: "w-\(day)", dayOfWeek: "", date: day, scheduledTime: "06:30", title: "Run \(day)",
            workoutType: type, targetDistanceKm: type.isRun ? 8 : 0, targetDurationMinutes: type == .rest ? 0 : 45,
            structure: structure, strengthAddon: strengthAddon, strengthStructure: strengthStructure
        )
    }

    private func sampleStrength(
        title: String? = "Runner Strength",
        activity: StrengthActivityType? = .functional
    ) -> StrengthStructure {
        StrengthStructure(
            title: title,
            activity: activity,
            warmup: StrengthStep(name: "Hip mobility", durationSeconds: 300),
            blocks: [
                .init(repeat: 3, steps: [
                    StrengthStep(name: "Split squat", reps: "10/leg", purpose: "work"),
                    StrengthStep(durationSeconds: 60, purpose: "recovery"),
                ]),
                .init(repeat: 3, steps: [
                    StrengthStep(name: "Side plank L", durationSeconds: 45, purpose: "work"),
                    StrengthStep(name: "Side plank R", durationSeconds: 45, purpose: "work"),
                    StrengthStep(durationSeconds: 30, purpose: "recovery"),
                ]),
            ],
            cooldown: StrengthStep(name: "Stretch", durationSeconds: 180)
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

    @Test func theWatchAppGetsTheComingRuns() throws {
        let structure = WorkoutStructure(blocks: [.init(
            repeat: 3,
            steps: [
                WorkoutStep(distanceMeters: 1200, minSpeedMps: 4, maxSpeedMps: 4.2, splitMeters: 400, purpose: "work"),
                WorkoutStep(durationSeconds: 180, purpose: "recovery"),
            ],
            optional: .init(repeat: 1, condition: "you feel good")
        )])
        let report = WeeklyReport(
            id: "r", createdAt: "2026-12-13T00:00:00Z", weekStartDate: "2026-12-07", weekEndDate: "2026-12-13",
            planStartDate: "2026-12-14", planEndDate: "2026-12-20", dataSource: "apple_health",
            generatorMode: "", modelUsed: "", triggerType: "", runsCount: 0, totalDistanceKm: 0,
            totalMovingSeconds: 0, totalElevationMeters: 0,
            analysis: WeeklyReviewAnalysis(reviewMarkdown: "", plan: [
                run("2026-12-15"), run("2026-12-16", strengthAddon: "Core", strengthStructure: sampleStrength(title: nil)),
                run("2026-12-17", type: .intervals, structure: structure),
                run("2026-12-18", type: .strength, strengthStructure: sampleStrength()), run("2026-12-19", type: .rest),
                run("2026-12-20", type: .strength),
            ])
        )
        let weeks = TrainingWeekBuilder.build(
            reports: [report], runs: [], races: [], today: today, reviewDayOfWeek: 0, dataSource: "apple_health", timeZone: .gmt
        )
        let track = CourseDraft(track: Track(
            name: "School", start: Coordinate(latitude: 40, longitude: -88), half: Coordinate(latitude: 40.001, longitude: -88)
        ))
        let trackID = "3f0c8a52-6a0e-4b0f-9a58-1f2f6f1f2a11"
        let courses = [
            MeasuredCourse(
                id: trackID, name: track.name, track: true, distanceMeters: track.distanceMeters, start: track.start,
                end: track.end, splits: track.splits, createdAt: "", updatedAt: ""
            ),
            MeasuredCourse(
                id: "c", name: "Path", distanceMeters: 1000, start: track.start, end: Coordinate(latitude: 40.0089, longitude: -88),
                splits: [], createdAt: "", updatedAt: ""
            ),
        ]
        let shoe = Shoe(
            id: "s1", name: "Pegasus", initialDistanceMeters: 0, isDefault: false, retired: false, hasImage: false,
            createdAt: "", updatedAt: "", loggedDistanceMeters: 0, totalDistanceMeters: 5000, runsCount: 1
        )
        var retired = shoe
        (retired.id, retired.retired) = ("s2", true)
        let shoes = WatchLink.shoes([shoe, retired], naming: ShoeNaming([shoe, retired]) { _ in "" })
        #expect(shoes == [WatchShoe(id: "s1", name: "Pegasus", meters: 5000)])
        let book = WatchLink.book(
            weeks: weeks, today: today, units: .km, defaultTimes: nil, courses: courses, shoes: shoes, accent: 0x60A5FA,
            theme: .cobalt
        )
        // The saved track goes along; the watch gets a course with the run that's planned on it.
        #expect(book.tracks?.map(\.id) == [UUID(uuidString: trackID)!])
        #expect(book.tracks?.first?.half == Coordinate(latitude: 40.001, longitude: -88))
        // Not yesterday's run or rest.
        #expect(book.plans.map(\.date) == ["2026-12-16", "2026-12-17"])
        let sent = try JSONDecoder().decode(RunPlanBook.self, from: JSONEncoder().encode(book))
        #expect(sent == book)
        #expect(sent.accent == 0x60A5FA && sent.theme == .cobalt)
        #expect(sent.plans[1].structure == structure)
        #expect(sent.plans[1].optionalRepeats == 1)
        #expect(sent.plans[0].time == "06:30")
        // Strength with steps goes along, after the run of its day and apart from it.
        #expect(sent.workouts.map(\.id) == ["w-2026-12-16", "w-2026-12-16.strength", "w-2026-12-17", "w-2026-12-18.strength"])
        #expect(sent.strength?.map(\.title) == ["Strength", "Runner Strength"])
        #expect(sent.strength?.map(\.minutes) == [nil, 45])
        #expect(sent.strength?[1].structure == sampleStrength())
        // What a watch kept from before there was strength, isTrack, shoes or a theme color still opens.
        let legacyJSON = #"{"units":"mi","plans":[{"id":"w1","date":"2026-12-16","title":"Easy","isTreadmill":false,"minutes":40,"meters":8000,"isDone":false}]}"#
        let old = try JSONDecoder().decode(RunPlanBook.self, from: Data(legacyJSON.utf8))
        #expect(old.plans.count == 1 && !old.plans[0].isTrack)
        // Coordinate parsing handles signed decimals and N/S/E/W suffixes without flipping hemispheres.
        #expect(Coordinate(text: "41.88032° N, 87.62345° W") == Coordinate(latitude: 41.88032, longitude: -87.62345))
        #expect(Coordinate(text: "33.8688° S, 151.2093° E") == Coordinate(latitude: -33.8688, longitude: 151.2093))
        #expect(Coordinate(text: "-41.88° N, 87.62° W") == nil)
        #expect(Coordinate(text: "41.88, -87.62, extra") == nil)
    }

    /// Either of a day's two runs can be skipped on the watch, and strength stays with the run it's added to.
    @Test func aDayCanHaveTwoRuns() throws {
        var day = run("2026-12-16", strengthAddon: "Core", strengthStructure: sampleStrength(title: nil))
        day.scheduledTime = "07:00"
        var evening = run("2026-12-16", type: .recovery)
        (evening.id, evening.skipped) = ("evening", ["main"])
        day.second = evening.asSecondRun(of: day)
        let week = TrainingWeekBuilder.build(
            reports: [WeeklyReport(
                id: "r", createdAt: "2026-12-13T00:00:00Z", weekStartDate: "2026-12-07", weekEndDate: "2026-12-13",
                planStartDate: "2026-12-14", planEndDate: "2026-12-20", dataSource: "apple_health",
                generatorMode: "", modelUsed: "", triggerType: "", runsCount: 0, totalDistanceKm: 0,
                totalMovingSeconds: 0, totalElevationMeters: 0, analysis: WeeklyReviewAnalysis(reviewMarkdown: "", plan: [day])
            )],
            runs: [], races: [], today: "2026-12-16", reviewDayOfWeek: 0, dataSource: "apple_health"
        )
        let book = WatchLink.book(
            weeks: week, today: "2026-12-16", units: .km, defaultTimes: nil, courses: nil, shoes: nil, accent: 0, theme: .tangerine
        )
        #expect(book.workouts.map(\.id) == [day.id, StrengthPlan.id(for: day.id), "evening"])
        #expect(book.plans.map(\.isSkipped) == [false, true] && book.plans.map(\.time) == ["07:00", "17:00"])
        #expect(book.workouts.last?.skipTarget?.workoutID == "evening")
        let schedule = WatchWorkoutBuilder.schedule(weeks: week, today: "2026-12-16", units: .km, defaultTimes: nil)
        #expect(!schedule.upcoming.contains { $0.workoutID == "evening" })
    }

    @Test func aRaceDayIsRecordedInParts() throws {
        let race = WorkoutStep(distanceMeters: 5000, minSpeedMps: 4.1, maxSpeedMps: 4.3, purpose: "work")
        var day = run("2026-12-16", type: .race, structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 900), blocks: [.init(repeat: 1, steps: [race])],
            cooldown: WorkoutStep(durationSeconds: 600)
        ))
        day.track = true
        func parts() -> [RunPlan] { WatchLink.runPlans(for: day, units: .km) }
        func next() -> RunPlan.RacePart? { WatchLink.nextRacePart(of: day, units: .km)?.racePart }

        let plans = try JSONDecoder().decode([RunPlan].self, from: JSONEncoder().encode(parts()))
        #expect(plans.map(\.id) == ["\(day.id).warmup", day.id, "\(day.id).cooldown"])
        #expect(plans.map(\.racePart) == [.warmup, .race, .cooldown])
        #expect(plans.map(\.minutes) == [15, 0, 10] && plans[1].meters == 5000)
        #expect(plans.map(\.isTrack) == [false, true, false])
        // The race starts with the race.
        #expect(RunEngine(plan: plans[1], units: .km).step.kind == .work)
        #expect(next() == .warmup)

        // The warm-up alone completes the day, and may be as long as the race.
        func record(_ runs: [(km: Double, minutes: Double)]) {
            day.completed = true
            day.completionSource = runs.isEmpty ? "manual" : "synced_run"
            day.matchedRuns = runs.enumerated().map { index, run in
                MatchedSyncedRun(
                    runId: "r\(index)", name: "Morning Run", sportType: "Run", startDate: "2026-12-16T0\(index + 7):00:00Z",
                    distanceMeters: run.km * 1000, movingTimeSeconds: run.minutes * 60, averageSpeedMps: 3
                )
            }
            day.matchedRun = day.matchedRuns?.first
        }
        record([(5, 30)])
        #expect(parts().allSatisfy { !$0.isDone } && next() == .race)
        record([(5, 30), (5, 20)])
        #expect(parts().allSatisfy { !$0.isDone } && next() == .cooldown)
        // In three runs, all in one, or checked off by hand.
        for runs in [[(5, 30), (5, 20), (2, 10)], [(9, 45)], []] as [[(km: Double, minutes: Double)]] {
            record(runs)
            #expect(parts().allSatisfy(\.isDone) && next() == nil)
        }

        // A skipped warm-up isn't waited for, and without the race there's nothing left.
        day.applySkips([.warmup: true])
        record([(5, 20)])
        #expect(next() == .cooldown && parts().map(\.isSkipped) == [true, false, false])
        record([(5, 20), (2, 10)])
        #expect(next() == nil && parts().allSatisfy(\.isDone))
        day.applySkips([.warmup: false])
        record([(5, 30)])
        #expect(day.canSkip(.main))
        day.applySkips([.main: true])
        #expect(day.sessionRuns.isEmpty && next() == nil && parts().allSatisfy { $0.isSkipped == true && !$0.isDone })
        let target = try #require(WatchPlan.run(plans[0]).skipTarget)
        #expect(target.workoutID == day.id && target.part == .warmup)
        day.applySkips([.main: false])

        // Saving one part also settles those before it, and a short warm-up still counts.
        #expect(plans.map(\.idsDone.count) == [1, 2, 3])
        #expect(plans[2].idsDone == plans.map(\.id))
        #expect(RunEngine(plan: plans[0], units: .km).countsAsDone && !RunEngine(plan: plans[1], units: .km).countsAsDone)

        // Nothing around the race, or not a race: one run.
        day.structure = WorkoutStructure(blocks: [.init(repeat: 1, steps: [race])])
        #expect(parts().map(\.id) == [day.id])
        #expect(WatchLink.runPlans(for: run("2026-12-17", type: .tempo, structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 900), blocks: [.init(repeat: 1, steps: [race])]
        )), units: .km).count == 1)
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
        // The target is only shown, as the step's name.
        #expect(custom.blocks[0].steps[0].step.alert == nil)
        #expect(custom.blocks[0].steps[0].step.displayName == "3:10–3:20")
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

    @Test func steadyTreadmillRunsUseSimpleDurationGoalIndoorRun() throws {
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
        #expect(goal.activity == .running)
        #expect(goal.location == .indoor)
        #expect(goal.goal == .time(45, .minutes))

        // Heart rate zone and belt speed cues do not turn a steady treadmill run into a custom workout.
        let baseID = try plan(steady).id
        steady.targetHrZone = "Z2 (135–148 bpm)"
        steady.targetPaceDescription = "6.4 mph at 1%, conversational"
        let withCues = try plan(steady)
        #expect(withCues.id == baseID)
        guard case .goal(let guidedGoal) = withCues.workout else {
            Issue.record("Expected a simple goal workout for steady treadmill run")
            return
        }
        #expect(guidedGoal.location == .indoor)
        #expect(guidedGoal.goal == .time(45, .minutes))

        // Even without a duration, a steady treadmill run never falls back to a distance goal.
        var noDuration = steady
        noDuration.targetDurationMinutes = 0
        noDuration.targetDistanceKm = 8
        guard case .goal(let openGoal) = try plan(noDuration).workout else {
            Issue.record("Expected a goal workout")
            return
        }
        #expect(openGoal.location == .indoor)
        #expect(openGoal.goal == .open)

        // Structured treadmill runs still become indoor custom workouts with belt speed, incline and HR alert.
        var structured = steady
        structured.structure = WorkoutStructure(blocks: [.init(repeat: 1, steps: [
            WorkoutStep(
                durationSeconds: 1200,
                minSpeedMps: 6.4 * 0.44704,
                maxSpeedMps: 6.4 * 0.44704,
                minHeartrate: 135,
                maxHeartrate: 148,
                inclinePercent: 1,
                purpose: "work"
            ),
        ])])
        guard case .custom(let custom) = try plan(structured).workout else {
            Issue.record("Expected a custom workout for structured treadmill run")
            return
        }
        #expect(custom.location == .indoor)
        let step = try #require(custom.blocks.first?.steps.first?.step)
        #expect(step.goal == .time(1200, .seconds))
        #expect(step.displayName == "6.4 mph at 1% · 135–148 bpm")
        let alert = try #require(step.alert as? HeartRateRangeAlert)
        #expect(alert.target.lowerBound.value == 135 || alert.target.lowerBound.converted(to: .hertz).value == 135.0 / 60)

        let belt = WorkoutStep(durationSeconds: 90, minSpeedMps: 9.0 * 0.44704, maxSpeedMps: 9.4 * 0.44704)
        #expect(UnitFormatter(units: .mi).target(of: belt, treadmill: true) == "9.0–9.4 mph")
        #expect(UnitFormatter(units: .km).target(of: belt, treadmill: true) == "14.5–15.1 km/h")

        let hill = WorkoutStep(durationSeconds: 60, inclinePercent: 6.5)
        #expect(UnitFormatter(units: .mi).target(of: hill, treadmill: true) == "6.5% incline")
        #expect(UnitFormatter(units: .mi).target(of: WorkoutStep(durationSeconds: 60), treadmill: true) == nil)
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

    @Test func standaloneStrengthBecomesCustomWorkout() throws {
        let workout = try #require(WatchWorkoutBuilder.watchWorkout(
            for: run("2026-12-17", type: .strength, strengthStructure: sampleStrength()),
            units: .mi, defaultTimes: nil
        ))
        #expect(workout.kind == .primary)
        guard case .custom(let custom) = workout.plan.workout else {
            Issue.record("Expected a custom strength workout")
            return
        }
        #expect(custom.activity == .functionalStrengthTraining)
        #expect(custom.location == .indoor)
        #expect(custom.displayName == "Runner Strength")
        #expect(custom.warmup?.goal == .time(300, .seconds))
        #expect(custom.warmup?.displayName == "Hip mobility")
        #expect(custom.blocks.map(\.iterations) == [3, 3])
        #expect(custom.blocks[0].steps[0].purpose == .work)
        #expect(custom.blocks[0].steps[0].step.goal == .open)
        #expect(custom.blocks[0].steps[0].step.displayName == "Split squat · 10/leg")
        #expect(custom.blocks[0].steps[1].purpose == .recovery)
        #expect(custom.blocks[0].steps[1].step.goal == .time(60, .seconds))
        #expect(custom.blocks[0].steps[1].step.displayName == nil)
        #expect(custom.blocks[1].steps[0].step.goal == .time(45, .seconds))
        #expect(custom.blocks[1].steps[0].step.displayName == "Side plank L")
        #expect(custom.cooldown?.goal == .time(180, .seconds))
        #expect(try WorkoutPlan(from: workout.plan.dataRepresentation) == workout.plan)
        #expect(workout.date == DateComponents(year: 2026, month: 12, day: 17, hour: 6, minute: 30))

        // Activity mapping for traditional and core, and title fallback to workout.title
        let core = try #require(WatchWorkoutBuilder.watchWorkout(
            for: run("2026-12-17", type: .strength, strengthStructure: sampleStrength(title: nil, activity: .core)),
            units: .mi, defaultTimes: nil
        ))
        guard case .custom(let coreCustom) = core.plan.workout else {
            Issue.record("Expected a custom strength workout")
            return
        }
        #expect(coreCustom.activity == .coreTraining)
        #expect(coreCustom.displayName == "Run 2026-12-17")
        #expect(core.plan.id != workout.plan.id)

        let traditional = try #require(WatchWorkoutBuilder.watchWorkout(
            for: run("2026-12-17", type: .strength, strengthStructure: sampleStrength(activity: nil)),
            units: .mi, defaultTimes: nil
        ))
        guard case .custom(let tradCustom) = traditional.plan.workout else {
            Issue.record("Expected a custom strength workout")
            return
        }
        #expect(tradCustom.activity == .traditionalStrengthTraining)
    }

    @Test func runAndStrengthAddonScheduleAndCompleteIndependently() async throws {
        var combo = run(
            "2026-12-17",
            type: .easy,
            strengthAddon: "- 3x10 split squats",
            strengthStructure: sampleStrength(title: "Post-Run Strength", activity: .core)
        )
        var restAddon = run(
            "2026-12-18",
            type: .rest,
            strengthAddon: "- Core stability",
            strengthStructure: sampleStrength(title: "Rest Day Core", activity: .core)
        )
        let converted = WatchWorkoutBuilder.watchWorkouts(for: combo, units: .mi, defaultTimes: nil)
        #expect(converted.count == 2)
        #expect(converted[0].kind == .primary)
        #expect(converted[0].date == DateComponents(year: 2026, month: 12, day: 17, hour: 6, minute: 30))
        #expect(converted[1].kind == .strengthAddon)
        #expect(converted[1].date == DateComponents(year: 2026, month: 12, day: 17, hour: 7, minute: 15))
        #expect(converted[0].plan.id != converted[1].plan.id)

        // Late-night run clamps the add-on to 23:59 on the same day.
        var late = combo
        late.scheduledTime = "23:40"
        let lateAddon = try #require(WatchWorkoutBuilder.strengthAddonWatchWorkout(for: late, defaultTimes: nil))
        #expect(lateAddon.date == DateComponents(year: 2026, month: 12, day: 17, hour: 23, minute: 59))

        // Rest day add-on keeps its scheduled time without offset.
        let restWatch = WatchWorkoutBuilder.watchWorkouts(for: restAddon, units: .mi, defaultTimes: nil)
        #expect(restWatch.count == 1)
        #expect(restWatch[0].kind == .strengthAddon)
        #expect(restWatch[0].date == DateComponents(year: 2026, month: 12, day: 18, hour: 6, minute: 30))

        // Controller tracks both IDs, total count, and plans independently as each completes.
        let scheduler = FakeScheduler()
        let watch = controller(scheduler)
        watch.update(schedule([combo, restAddon]))
        try await watch.enable()
        #expect(watch.scheduledCount == 3)
        #expect(watch.scheduledWorkoutIDs == ["w-2026-12-17"])
        #expect(watch.scheduledStrengthAddonIDs == ["w-2026-12-17", "w-2026-12-18"])
        #expect(watch.plan(for: "w-2026-12-17", kind: .primary) != nil)
        #expect(watch.plan(for: "w-2026-12-17", kind: .strengthAddon) != nil)

        // Finishing the run marks only the run complete; the strength add-on stays upcoming.
        combo.completed = true
        restAddon.strengthCompleted = true
        watch.update(schedule([combo, restAddon]))
        await watch.finishUpdates()
        #expect(watch.scheduledCount == 1)
        #expect(watch.scheduledWorkoutIDs.isEmpty)
        #expect(watch.scheduledStrengthAddonIDs == ["w-2026-12-17"])
        #expect(scheduler.items.filter(\.complete).count == 2)

        // Explicitly unchecking a strength workout removes the completed entry and reschedules it.
        restAddon.strengthCompleted = false
        let reopenedID = try #require(WatchWorkoutBuilder.strengthAddonWatchWorkout(for: restAddon, defaultTimes: nil)).plan.id
        watch.allowReschedule([reopenedID])
        watch.update(schedule([combo, restAddon]))
        await watch.finishUpdates()
        #expect(watch.scheduledCount == 2)
        #expect(watch.scheduledStrengthAddonIDs == ["w-2026-12-17", "w-2026-12-18"])
        #expect(scheduler.items.filter(\.complete).count == 1)
        #expect(scheduler.items.first { $0.plan.id == reopenedID }?.complete == false)
    }

    @Test func invalidStepGoalsAndEqualHeartRateBoundsDoNotCrash() throws {
        // Equal HR bounds (150-150) and zero/negative durations or distances must not trap WorkoutKit.
        let runStructure = WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 0),
            blocks: [
                .init(repeat: 0, steps: [
                    WorkoutStep(durationSeconds: 300, minHeartrate: 150, maxHeartrate: 150, purpose: "work"),
                    WorkoutStep(distanceMeters: 0, purpose: "recovery"),
                ]),
                .init(repeat: 1, steps: [
                    WorkoutStep(durationSeconds: -10, minHeartrate: 0, maxHeartrate: 160, purpose: "work"),
                ]),
            ],
            cooldown: WorkoutStep(distanceMeters: -50)
        )
        let builtRun = try #require(WatchWorkoutBuilder.watchWorkout(
            for: run("2026-12-17", type: .intervals, structure: runStructure), units: .mi, defaultTimes: nil
        ))
        guard case .custom(let customRun) = builtRun.plan.workout else {
            Issue.record("Expected a custom workout")
            return
        }
        #expect(customRun.warmup?.goal == .open)
        #expect(customRun.blocks[0].iterations == 1)
        #expect(customRun.blocks[0].steps[0].step.alert == nil)
        #expect(customRun.blocks[0].steps[1].step.goal == .open)
        #expect(customRun.blocks[1].steps[0].step.goal == .open)
        #expect(customRun.blocks[1].steps[0].step.alert == nil)
        #expect(customRun.cooldown?.goal == .open)
        #expect(try WorkoutPlan(from: builtRun.plan.dataRepresentation) == builtRun.plan)

        let zeroStrength = StrengthStructure(
            title: "Core",
            activity: .core,
            warmup: StrengthStep(name: "Warmup", durationSeconds: 0),
            blocks: [.init(repeat: 0, steps: [StrengthStep(name: "Plank", durationSeconds: -5, purpose: "work")])],
            cooldown: StrengthStep(name: "Stretch", durationSeconds: 0)
        )
        let builtStrength = try #require(WatchWorkoutBuilder.watchWorkout(
            for: run("2026-12-17", type: .strength, strengthStructure: zeroStrength), units: .mi, defaultTimes: nil
        ))
        guard case .custom(let customStrength) = builtStrength.plan.workout else {
            Issue.record("Expected a custom strength workout")
            return
        }
        #expect(customStrength.warmup?.goal == .open)
        #expect(customStrength.blocks[0].iterations == 1)
        #expect(customStrength.blocks[0].steps[0].step.goal == .open)
        #expect(customStrength.cooldown?.goal == .open)
        #expect(try WorkoutPlan(from: builtStrength.plan.dataRepresentation) == builtStrength.plan)
    }

    @Test @MainActor func failedOptimisticToggleDoesNotMarkWatchCompleteAndUncheckReschedules() async throws {
        let scheduler = FakeScheduler()
        let url = URL(string: "https://watch-toggle.session.test")!
        let server = StubServer(host: url.host()!)
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        let client = APIClient(baseURL: url, token: "test", session: URLSession(configuration: configuration))
        let watch = WatchWorkoutController(
            serverURL: url,
            defaults: UserDefaults(suiteName: UUID().uuidString)!,
            scheduler: scheduler
        )
        let session = AppSession(client: client, watch: watch, onAuthLost: {})

        let day = DateFormatting.today(in: TimeZone(identifier: "Pacific/Kiritimati")!)
        func reportJSON(completed: Bool) -> String {
            """
            {"id":"r1","createdAt":"2026-12-13T00:00:00Z","weekStartDate":"\(day)","weekEndDate":"\(day)",
             "planStartDate":"\(day)","planEndDate":"\(day)","dataSource":"demo",
             "generatorMode":"ai","modelUsed":"m","triggerType":"manual","runsCount":0,
             "totalDistanceKm":0,"totalMovingSeconds":0,"totalElevationMeters":0,
             "analysis":{"reviewMarkdown":"","plan":[{
               "id":"w1","dayOfWeek":"Thursday","date":"\(day)","scheduledTime":"07:00",
               "title":"Runner Strength","workoutType":"strength","targetDistanceKm":0,"targetDurationMinutes":30,
               "completed":\(completed ? "true" : "false"),
               "strengthStructure":{"title":"Runner Strength","activity":"functional","blocks":[
                 {"repeat":2,"steps":[{"purpose":"work","name":"Split squat","reps":"10/leg"}]}
               ]}
             }]}}
            """
        }

        server.set("GET /api/reports", #"{"reports":[\#(reportJSON(completed: false))]}"#)
        server.set("GET /api/reports/r1", #"{"report":\#(reportJSON(completed: false))}"#)
        await session.loadSettings()
        await session.loadReports()
        try await watch.enable()
        await watch.finishUpdates()
        #expect(scheduler.items.count == 1)
        #expect(scheduler.items[0].complete == false)

        // A failed completion toggle rolls back without ever marking the watch workout complete.
        server.set("PATCH /api/reports/r1/workouts/w1", status: 500, #"{"error":"Offline"}"#)
        let workout = try #require(session.reports.first?.analysis.plan.first)
        await #expect(throws: APIError.self) {
            try await session.updateWorkout(workout, in: "r1", patch: .init(completed: true))
        }
        await watch.finishUpdates()
        #expect(scheduler.items.count == 1)
        #expect(scheduler.items[0].complete == false)

        // Confirmed completion marks complete on the watch; confirmed uncheck reschedules it.
        server.set("PATCH /api/reports/r1/workouts/w1", #"{"report":\#(reportJSON(completed: true))}"#)
        try await session.updateWorkout(workout, in: "r1", patch: .init(completed: true))
        await watch.finishUpdates()
        #expect(scheduler.items.count == 1)
        #expect(scheduler.items[0].complete == true)

        server.set("PATCH /api/reports/r1/workouts/w1", #"{"report":\#(reportJSON(completed: false))}"#)
        let completedWorkout = try #require(session.reports.first?.analysis.plan.first)
        try await session.updateWorkout(completedWorkout, in: "r1", patch: .init(completed: false))
        await watch.finishUpdates()
        #expect(scheduler.items.count == 1)
        #expect(scheduler.items[0].complete == false)
        #expect(watch.scheduledWorkoutIDs == ["w1"])
    }
}

@Suite("Starting on the watch from the iPhone")
struct WatchStarterTests {
    private let plan = WatchPlan.run(RunPlan(
        id: "w1", date: "2026-12-16", title: "Easy", isTreadmill: true, minutes: 40, meters: 8000, isDone: false
    ))

    /// Stands in for the watch, and keeps what it was asked. Everything passes through the wire format.
    private final class Watch {
        var answers: [StartAnswer?]
        var asked: [String] = []
        var shown: LiveWorkout?
        var belts: [String: Double]?

        init(_ answers: [StartAnswer?]) { self.answers = answers }

        func starter() -> WatchStarter {
            WatchStarter(openWatchApp: { _ in }, send: { command in
                let command = try #require(StartCommand(encoded: command.encoded()))
                // An older watch app takes everything for a button on the live screen.
                #expect(try LiveCommand(encoded: command.encoded()) == nil)
                self.asked.append(String(describing: command.action).prefix { $0 != "(" }.description)
                self.belts = command.belts ?? self.belts
                let answer = self.answers.count > 1 ? self.answers.removeFirst() : self.answers[0]
                return try answer.flatMap { StartAnswer(encoded: try $0.encoded()) }
            }, showLive: { self.shown = $0 }, interval: .milliseconds(5), patience: .seconds(5))
        }
    }

    private func wait(for condition: () -> Bool) async throws {
        for _ in 0..<400 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        try #require(condition())
    }

    @Test func itGetsReadyThenGoesLive() async throws {
        let watch = Watch([.starting, .ready(.init(heartRate: 80))])
        let starter = watch.starter()
        starter.open(plan)
        try await wait { starter.phase == .ready && watch.asked.last == "check" }
        #expect(starter.readiness.heartRate == 80)
        // Asking to get ready again would undo a cancel on the watch.
        #expect(watch.asked.filter { $0 == "prepare" }.count == 2)
        let clock = RunClock(start: .now)
        watch.answers = [.running(LiveWorkout(sentAt: .now, clock: clock, state: .active, activity: .run(RunEngine(plan: nil, units: .mi))))]
        await starter.start()
        try await wait { starter.plan == nil }
        #expect(watch.shown != nil)
    }

    @Test func aShoePickedOnTheIPhoneGoesToTheWatch() async throws {
        let shoe = WatchShoe(id: "s1", name: "Pegasus", meters: 5000)
        for picked in [shoe, nil] {
            let sent = try #require(StartCommand(encoded: StartCommand(plan: "w1", action: .wear(picked)).encoded()))
            guard case .wear(picked) = sent.action else { Issue.record("Lost the shoe"); return }
        }
        let watch = Watch([.ready(.init(takesShoe: true))])
        let starter = watch.starter()
        starter.open(plan)
        try await wait { starter.readiness.takesShoe == true }
        watch.answers = [.ready(.init(takesShoe: true, shoe: shoe))]
        await starter.wear(shoe)
        #expect(watch.asked.contains("wear"))
        #expect(starter.readiness.shoe == shoe)
        starter.close()
    }

    /// The watch doesn't start without them.
    @Test func theBeltSpeedsOnTheIPhoneGoWithStart() async throws {
        let belts = [BeltChoice(row: "warmup", name: "Warm up", speed: 2), BeltChoice(row: "0.0", name: "Run", speed: 3)]
        let watch = Watch([.ready(.init(belts: belts))])
        let starter = watch.starter()
        starter.open(plan)
        try await wait { starter.belts.count == 2 }
        starter.setBelt(belts[1], to: 3.5)
        await starter.start()
        #expect(watch.belts == ["warmup": 2, "0.0": 3.5])
        starter.close()
    }

    /// Otherwise the watch would be left with its sensors on, for a workout nobody wants.
    @Test func cancellingWhileTheWatchOpensStillCallsItOffThere() async throws {
        let watch = Watch([.starting, .starting, .starting, .gone])
        let starter = watch.starter()
        starter.open(plan)
        starter.cancel()
        #expect(starter.plan == nil)
        try await wait { watch.asked.filter { $0 == "cancel" }.count >= 3 && watch.answers.count == 1 }
        #expect(watch.asked.last == "cancel")
    }

    @Test func aCancelOnTheWatchAndAnOldWatchAppEndIt() async throws {
        let watch = Watch([.ready(.init()), .gone])
        let starter = watch.starter()
        starter.open(plan)
        try await wait { !watch.asked.isEmpty && starter.plan == nil }

        let old = Watch([nil]).starter()
        old.open(plan)
        try await wait { old.phase == .failed(.outdated) }
    }
}
