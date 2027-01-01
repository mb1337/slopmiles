#if DEBUG
import CoreLocation
import HealthKit
import SwiftUI

/// Runs frozen at the moments worth looking at: launch with `-demo rep`, `-demo rest` and so on.
enum Demo {
    static func showIfAsked() {
        guard let name = UserDefaults.standard.string(forKey: "demo") else { return }
        let today = PhoneLink.day(of: .now)
        var plans = (name == "live" ? [live, treadmill] : [intervals, treadmill]).map { plan in
            var plan = plan
            plan.date = today
            plan.isDone = name == "done"
            return plan
        }
        if name.hasPrefix("raceday") || name == "autorace" {
            // `raceday1` with the warm-up saved, `raceday2` with the race too.
            var race = race
            race.date = today
            if name == "autorace" {
                // Short enough to finish, and new each time, since the watch remembers what's done.
                (race.id, race.minutes) = (UUID().uuidString, 30.25)
                race.structure?.blocks = [.init(repeat: 1, steps: [WorkoutStep(durationSeconds: 15, purpose: "work")])]
            }
            plans = race.raceParts(units: .mi)
            let saved = name == "autorace" ? 0 : Int(name.dropFirst("raceday".count)) ?? 0
            for index in plans.indices { plans[index].isDone = index < saved }
        }
        if name == "double" {
            var evening = treadmill
            (evening.id, evening.title, evening.time, evening.date) = ("evening", "Evening Shakeout", "17:00", today)
            plans = [plans[0], evening]
        }
        for (days, plan) in [(1, marathon), (3, fartlek)] {
            var plan = plan
            plan.date = PhoneLink.day(of: .now.addingTimeInterval(Double(days) * 86400))
            plans.append(plan)
        }
        // The track `simctl location` runs around, for a real recording of a short session on it.
        let usesTrack = name == "live" || UserDefaults.standard.bool(forKey: "track")
        let track = Track(
            name: "Demo Track",
            start: Coordinate(latitude: 39.9996694, longitude: -87.9995052),
            half: Coordinate(latitude: 40.0003306, longitude: -88.0004948)
        )
        var strengthPlan = strength
        strengthPlan.date = today
        PhoneLink.shared.use(RunPlanBook(
            units: .mi, plans: plans, strength: [strengthPlan], tracks: usesTrack ? [track] : [],
            shoes: name == "noshoes" ? [] : shoes, accent: PhoneLink.shared.book?.accent,
            theme: PhoneLink.shared.book?.theme
        ), photos: Dictionary(uniqueKeysWithValues: shoes.compactMap { shoe in
            // `-photos` is a folder with shoe1.jpg and so on.
            guard let photo = shoe.photo, let folder = UserDefaults.standard.string(forKey: "photos") else { return nil }
            return (photo, URL(filePath: folder).appending(path: photo))
        }))
        let run = RunSession.shared
        switch name {
        case "start": run.showReady(intervals, heartRate: 92)
        case "racewarmup": run.show(at(race.raceParts(units: .mi)[0], [(500, 2.9)], heart: 141))
        case "race": run.show(at(race.raceParts(units: .mi)[1], [(700, 4.3)], heart: 178))
        case "racefinish": run.show(at(race.raceParts(units: .mi)[1], [(1170, 4.3)], heart: 184))
        case "autorace":
            // A race day by the Action button alone, but for the shoes and ending each run.
            Task {
                for part in ["warm-up", "race", "cooldown"] {
                    await run.pressActionButton()
                    print("SAVED \(part) ready", run.phase, run.upcoming?.plan?.title ?? "-", run.needsShoe)
                    run.wear(shoes[part == "race" ? 1 : 0])
                    try? await Task.sleep(for: .seconds(3))
                    await run.pressActionButton()
                    try? await Task.sleep(for: .seconds(10))
                    await run.end()
                    print("SAVED \(part) ok", run.isSaved, run.error ?? "", run.shoe?.name ?? "-")
                    await printSavedRun()
                }
                print("SAVED next", PhoneLink.shared.todaysPlans().first { !PhoneLink.shared.isDone($0) }?.title ?? "-")
            }
        case "pickshoe", "noshoes": run.showReady(intervals, heartRate: 92, asksForShoe: true)
        case "shoe":
            run.showReady(intervals, heartRate: 92)
            run.wear(shoes[0])
        case "searching": run.showReady(nil, heartRate: nil)
        case "easy": run.show(at(nil, [(1934, 2.9)], heart: 141))
        case "long": run.show(at(nil, [(6125, 2.9)], heart: 146))
        case "warmup": run.show(at(intervals, [(500, 2.9)], heart: 141))
        case "ready": run.show(at(intervals, [(925, 2.9)], heart: 141, startsReps: false))
        case "beltready": run.show(at(treadmill, [(625, 2.9)], heart: 141, startsReps: false))
        case "repstart": run.show(at(intervals, [(900, 2.9), (290, 4.1), (180, 1.5), (46, 4.08)], heart: 166))
        case "firstsplit": run.show(at(intervals, [(900, 2.9), (290, 4.1), (180, 1.5), (120, 4.08)], heart: 169))
        case "rep": run.show(at(intervals, [(900, 2.9), (290, 4.1), (180, 1.5), (250, 4.08)], heart: 171))
        case "rest": run.show(at(intervals, [(900, 2.9), (290, 4.1), (180, 1.5), (300, 4.05), (60, 1.5)], heart: 138))
        case "short": run.show(at(shorts, [(600, 2.9), (38, 5.27), (70, 2.9), (30, 5.2)], heart: 171))
        case "jog": run.show(at(shorts, [(600, 2.9), (38, 5.27), (70, 2.9), (39, 5.15), (45, 2.4)], heart: 152))
        case "late": run.show(at(shorts, [(600, 2.9), (38, 5.27), (70, 2.9), (39, 5.15), (94, 1.8)], heart: 139))
        case "offer": run.show(at(intervals, [(900, 2.9), (290, 4.1), (180, 1.5), (297, 4.1), (180, 1.5), (298, 4.1), (60, 1)], heart: 129))
        case "marathon": run.show(at(marathon, [(1200, 2.9), (1250, 3.5)], heart: 158))
        case "fartlek": run.show(at(fartlek, [(600, 2.9), (20, 4.5)], heart: 166))
        case "fartlekrest": run.show(at(fartlek, [(600, 2.9), (60, 4.35), (60, 2.4), (60, 4.5), (20, 2.4)], heart: 158))
        case "treadmill": run.show(at(treadmill, [(700, 3)], heart: 162))
        case "belt": run.show(at(treadmill, [(832, 3)], heart: 169))
        case "cooldown": run.show(at(intervals, [(1100, 2.9), (290, 4.1), (180, 1.5), (297, 4.1), (180, 1.5), (298, 4.1), (300, 2.4)], heart: 136))
        case "summary":
            var engine = at(intervals, [(900, 2.9), (290, 4.1), (180, 1.5), (300, 4.05), (180, 1.5), (296, 4.1), (200, 1.5), (600, 2.8)], heart: 150)
            engine.finish(at: engine.now.seconds)
            run.show(engine, phase: .summary)
        case "unsaved":
            var engine = at(intervals, [(900, 2.9), (290, 4.1), (60, 1.5)], heart: 150)
            engine.finish(at: engine.now.seconds)
            run.show(engine, phase: .summary, isSaved: false)
        case "stopped": run.show(at(nil, [(1934, 2.9)], heart: 141), hasStopped: true)
        case "belteasy": run.show(at(nil, [(1934, 2.9)], heart: 141, isTreadmill: true))
        case "beltstart": run.showReady(nil, heartRate: 92, on: .treadmill)
        case "beltsteps", "beltsset":
            // None of the steps says what to set the belt to.
            var plan = treadmill
            plan.structure?.changeSteps { ($0.minSpeedMps, $0.maxSpeedMps) = (nil, nil) }
            run.showReady(plan, heartRate: 92)
            if name == "beltsset" { while run.beltToSet != nil { run.confirmBelt() } }
        case "strengthstart": run.showReady(nil, strength: strength, heartRate: 78)
        case "strengthwarmup": run.show(at(strength, 200))
        case "strengthready": run.show(at(strength, 312))
        case "set": run.show(at(strength, 324, presses: [302]))
        case "setrest": run.show(at(strength, 365, presses: [302, 340]))
        case "hold": run.show(at(strength, 625, presses: [302, 340, 440, 540]))
        case "longset": run.show(at(longNames, 40))
        case "strengthdone": run.show(at(strength, 1160, presses: [302, 340, 440, 540]))
        case "strengthsummary":
            var engine = at(strength, 1160, presses: [302, 340, 440, 540])
            engine.finish(at: engine.seconds)
            run.show(engine, phase: .summary)
        case "autostrength":
            // A whole recording without a finger on the watch.
            Task {
                await run.prepare(strength: quickStrength)
                try? await Task.sleep(for: .seconds(5))
                await run.pressActionButton()
                for _ in 0..<60 where run.strength?.isPlanDone == false {
                    try? await Task.sleep(for: .seconds(1))
                    if run.strength?.part.kind != .recovery, run.strength?.endsByButton == true, (run.strength?.stepSeconds ?? 0) > 5 { run.pressSplit() }
                }
                for result in run.strength?.results ?? [] { print("SAVED engine", result.part.kind, result.part.target.name ?? "-", result.start, result.end) }
                await run.end()
                print("SAVED ok", run.isSaved, run.error ?? "", PhoneLink.shared.isDone(.strength(quickStrength)))
                await printSavedRun(.functionalStrengthTraining)
            }
        case "saved": Task { await printSavedRun() }
        case "auto":
            // A whole recording without a finger on the watch: `-demo auto -seconds 40`, on the
            // road, or with `-treadmill YES`, `-track YES` or `-easybelt YES`.
            Task {
                let isTreadmill = UserDefaults.standard.bool(forKey: "treadmill")
                // Easy Treadmill, with the belt set before the start and changed halfway.
                let isEasy = UserDefaults.standard.bool(forKey: "easybelt")
                let seconds = max(10, UserDefaults.standard.integer(forKey: "seconds"))
                var plan = isTreadmill ? treadmill : live
                plan.date = today
                // `-adhoc YES` as one of the athlete's own, with as many steps as one can have, to see that Health keeps them.
                if UserDefaults.standard.bool(forKey: "adhoc") {
                    let step = WorkoutStep(durationSeconds: 60, minSpeedMps: 3.21, maxSpeedMps: 3.45, cue: String(repeating: "x", count: 40), purpose: "work")
                    let template = WorkoutTemplate(title: "Ad Hoc", workoutType: .intervals, structure: WorkoutStructure(
                        warmup: WorkoutStep(durationSeconds: 15), blocks: [.init(repeat: 1, steps: Array(repeating: step, count: 118))]
                    ))
                    if case .run(let own) = template.watchPlan(date: today) { plan = own }
                }
                if isEasy { await run.prepare(plan: nil, units: .mi, on: .treadmill) } else { await run.prepare(plan: plan, units: .mi) }
                run.wear(shoes[0])
                try? await Task.sleep(for: .seconds(10))
                if isEasy {
                    await run.start()
                    print("SAVED waits for the belt", run.phase == .ready)
                    run.setBeltSpeed(3)
                    await run.pressActionButton()
                }
                print("SAVED ready", run.phase, run.readyHeartRate ?? 0, LocationFeed.shared.isReady, run.upcoming?.surface as Any)
                await run.pressActionButton()
                for second in 0..<seconds {
                    try? await Task.sleep(for: .seconds(1))
                    if isEasy, second == seconds / 2 { run.setBeltSpeed(4) }
                    if run.engine.isWarmupOver { run.pressSplit() }
                }
                for result in run.engine.results {
                    print("SAVED engine", result.step.kind, result.start.seconds, result.end.seconds, result.meters, result.splits.map(\.seconds))
                }
                await run.end()
                print("SAVED total", run.engine.now.seconds, run.engine.now.meters)
                print("SAVED on track", run.engine.isOnTrack)
                print("SAVED ok", run.isSaved, run.error ?? "")
                await printSavedRun()
            }
        default: break
        }
    }

    /// Prints the last run in Health, to check what was saved: launch with `-demo saved`.
    private static func printSavedRun(_ activity: HKWorkoutActivityType = .running) async {
        let store = HKHealthStore()
        let runs = HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForWorkouts(with: activity))], sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)], limit: 1
        )
        guard let run = try? await runs.result(for: store).first else { return print("SAVED none") }
        let template = run.metadata?[WorkoutTemplate.healthKey]
        print("SAVED template", (template as? String)?.utf8.count ?? 0, WorkoutTemplate(healthValue: template)?.title ?? "-")
        print("SAVED", run.duration, run.statistics(for: HKQuantityType(.distanceWalkingRunning))?.sumQuantity()?.description ?? "-", run.metadata ?? [:])
        for part in run.workoutActivities {
            print("SAVED part", part.startDate.timeIntervalSince(run.startDate), (part.endDate ?? run.endDate).timeIntervalSince(run.startDate))
        }
        let routes = HKSampleQueryDescriptor(predicates: [.workoutRoute(HKQuery.predicateForObjects(from: run))], sortDescriptors: [])
        for route in (try? await routes.result(for: store)) ?? [] {
            var points = 0
            do { for try await _ in HKWorkoutRouteQueryDescriptor(route).results(for: store) { points += 1 } } catch { print("SAVED route", error) }
            print("SAVED route points", points)
        }
    }

    private static func at(_ plan: RunPlan?, _ parts: [(seconds: Int, speed: Double)], heart: Double, isTreadmill: Bool? = nil, startsReps: Bool = true) -> RunEngine {
        var engine = RunEngine(plan: plan, units: .mi, isTreadmill: isTreadmill)
        var (seconds, meters) = (0.0, 0.0)
        for part in parts {
            for _ in 0..<part.seconds {
                seconds += 1
                meters += part.speed
                engine.addDistance(total: meters, at: seconds)
                engine.addHeartRate(heart + (part.speed > 3.4 ? 4 : -6) * sin(seconds / 40))
                _ = engine.tick(at: seconds)
                if startsReps, engine.isWarmupOver { _ = engine.pressSplit(at: seconds) }
            }
        }
        return engine
    }

    /// A strength workout as it is at `seconds`, with "Done" pressed at the given ones.
    private static func at(_ plan: StrengthPlan, _ seconds: Int, presses: Set<Int> = []) -> StrengthEngine {
        var engine = StrengthEngine(plan: plan)
        for second in 1...seconds {
            engine.addHeartRate(108 + 14 * sin(Double(second) / 40))
            _ = engine.tick(at: Double(second))
            if presses.contains(second) { _ = engine.pressNext(at: Double(second)) }
        }
        return engine
    }

    private static let shoes = [
        WatchShoe(id: "shoe1", name: "Blue Pegasus 41", meters: 502_000, accent: 0x60A5FA, photo: "shoe1.jpg"),
        WatchShoe(id: "shoe2", name: "Endorphin Speed 4", meters: 187_000, accent: 0xF97316, photo: "shoe2.jpg"),
        WatchShoe(id: "shoe3", name: "Vaporfly 4", meters: 64_000),
    ]

    private static let strength = StrengthPlan(id: StrengthPlan.id(for: "s1"), date: "", title: "Runner Strength", structure: StrengthStructure(
        activity: .functional,
        warmup: StrengthStep(name: "Hip mobility", durationSeconds: 300),
        blocks: [
            .init(repeat: 3, steps: [
                StrengthStep(
                    name: "Bulgarian split squat", reps: "10/leg", purpose: "work",
                    description: "Back foot on a bench, most of your weight on the front heel. Lower for three counts, then drive straight up."
                ),
                StrengthStep(durationSeconds: 60, purpose: "recovery"),
            ]),
            .init(repeat: 3, steps: [
                StrengthStep(name: "Side plank L", durationSeconds: 45, purpose: "work"),
                StrengthStep(name: "Side plank R", durationSeconds: 45, purpose: "work"),
                StrengthStep(durationSeconds: 30, purpose: "recovery"),
            ]),
        ],
        cooldown: StrengthStep(name: "Stretch", durationSeconds: 180)
    ), isDone: false)

    private static let longNames = StrengthPlan(id: "s3", date: "", title: "Long Names", structure: StrengthStructure(
        blocks: [.init(repeat: 3, steps: [
            StrengthStep(name: "Single-leg Romanian deadlift with a slow three-count lower", reps: "8-10 per side, slow", purpose: "work"),
            StrengthStep(durationSeconds: 60, purpose: "recovery"),
        ])]
    ), isDone: false)

    private static let quickStrength = StrengthPlan(id: "s2", date: "", title: "Quick Strength", structure: StrengthStructure(
        activity: .functional,
        blocks: [.init(repeat: 2, steps: [
            StrengthStep(name: "Squat", reps: "8", purpose: "work", description: "Feet shoulder width, chest up. Sit back until your thighs are level."),
            StrengthStep(durationSeconds: 8, purpose: "recovery"),
        ]), .init(repeat: 1, steps: [StrengthStep(name: "Plank", durationSeconds: 10, purpose: "work")])]
    ), isDone: false)

    private static func plan(_ id: String, _ title: String, _ minutes: Double, treadmill: Bool = false, track: Bool = false, _ structure: WorkoutStructure) -> RunPlan {
        RunPlan(id: id, date: "", title: title, isTreadmill: treadmill, isTrack: track, minutes: minutes, meters: 0, structure: structure, isDone: false)
    }

    private static let intervals = plan("1", "3 × 1200 m", 53, track: true, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 900),
        blocks: [.init(repeat: 3, steps: [
            WorkoutStep(distanceMeters: 1200, minSpeedMps: 1200.0 / 294, maxSpeedMps: 1200.0 / 288, splitMeters: 400, purpose: "work"),
            WorkoutStep(durationSeconds: 180, purpose: "recovery"),
        ], optional: .init(repeat: 1, condition: "you feel good and rep 3 was on time"))],
        cooldown: WorkoutStep(durationSeconds: 600)
    ))

    private static let shorts = plan("6", "8 × 200 m", 40, track: true, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 600),
        blocks: [.init(repeat: 8, steps: [
            WorkoutStep(distanceMeters: 200, minSpeedMps: 200.0 / 40, maxSpeedMps: 200.0 / 38, purpose: "work"),
            WorkoutStep(distanceMeters: 200, minSpeedMps: 200.0 / 80, maxSpeedMps: 200.0 / 80, purpose: "recovery"),
        ])],
        cooldown: WorkoutStep(durationSeconds: 600)
    ))

    private static let live = plan("5", "2 × 400 m", 6, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 20),
        blocks: [.init(repeat: 2, steps: [
            WorkoutStep(distanceMeters: 400, minSpeedMps: 4.9, maxSpeedMps: 5.2, splitMeters: 200, purpose: "work"),
            WorkoutStep(durationSeconds: 20, purpose: "recovery"),
        ], optional: .init(repeat: 1, condition: "you feel good"))],
        cooldown: WorkoutStep(durationSeconds: 20)
    ))

    private static let marathon = plan("2", "8 mi at MP", 95, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 1200),
        blocks: [.init(repeat: 1, steps: [
            WorkoutStep(distanceMeters: 8 * 1609.344, minSpeedMps: 1609.344 / 465, maxSpeedMps: 1609.344 / 455, purpose: "work"),
        ])],
        cooldown: WorkoutStep(durationSeconds: 600)
    ))

    private static let race = plan("6", "Jingle Bell 5K", 55, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 1200, cue: "Easy, with 4 strides"),
        blocks: [.init(repeat: 1, steps: [
            WorkoutStep(distanceMeters: 5000, minSpeedMps: 5000.0 / 1200, maxSpeedMps: 5000.0 / 1170, purpose: "work"),
        ])],
        cooldown: WorkoutStep(durationSeconds: 600)
    ))

    private static let fartlek = plan("3", "8 × 1 min on", 45, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 600),
        blocks: [.init(repeat: 8, steps: [
            WorkoutStep(durationSeconds: 60, minSpeedMps: 1609.344 / 375, maxSpeedMps: 1609.344 / 360, cue: "Hard but controlled", purpose: "work"),
            WorkoutStep(durationSeconds: 60, purpose: "recovery"),
        ])]
    ))

    private static let treadmill = plan("4", "4 × 4 min tempo", 48, treadmill: true, WorkoutStructure(
        warmup: WorkoutStep(durationSeconds: 600, minSpeedMps: 2.7, maxSpeedMps: 2.7, inclinePercent: 1),
        blocks: [.init(repeat: 4, steps: [
            WorkoutStep(durationSeconds: 240, minSpeedMps: 9.2 * 0.44704, maxSpeedMps: 9.2 * 0.44704, minHeartrate: 165, maxHeartrate: 175, inclinePercent: 1, purpose: "work"),
            WorkoutStep(durationSeconds: 120, minSpeedMps: 5.5 * 0.44704, maxSpeedMps: 5.5 * 0.44704, inclinePercent: 0, purpose: "recovery"),
        ])],
        cooldown: WorkoutStep(durationSeconds: 600, minSpeedMps: 2.6, maxSpeedMps: 2.6, inclinePercent: 1)
    ))
}
#endif
