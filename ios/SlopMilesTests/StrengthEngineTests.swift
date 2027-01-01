import Foundation
import Testing
@testable import SlopMiles

@Suite("Watch strength workout")
struct StrengthEngineTests {
    /// Warm-up 60 s, 2 × (squats by reps, 30 s rest), a 20 s plank, 40 s of stretching.
    private let plan = StrengthPlan(
        id: "s", date: "2026-12-16", title: "Strength",
        structure: StrengthStructure(
            warmup: StrengthStep(name: "Mobility", durationSeconds: 60),
            blocks: [
                .init(repeat: 2, steps: [
                    StrengthStep(name: "Squat", reps: "8", purpose: "work"),
                    StrengthStep(durationSeconds: 30, purpose: "recovery"),
                ]),
                .init(repeat: 1, steps: [StrengthStep(name: "Plank", durationSeconds: 20, purpose: "work")]),
            ],
            cooldown: StrengthStep(name: "Stretch", durationSeconds: 40)
        ),
        isDone: false
    )

    private func run(_ engine: inout StrengthEngine, to end: Int) -> [RunCue] {
        (Int(engine.seconds) + 1...end).flatMap { engine.tick(at: Double($0)) }
    }

    @Test func setsWaitForTheAthleteAndHoldsAndRestsEndByThemselves() {
        var engine = StrengthEngine(plan: plan)
        #expect(run(&engine, to: 80) == [.warmupOver])
        #expect(engine.part.kind == .warmup && engine.timeLeft == -20)
        #expect(engine.pressNext(at: 80) == [.begin(.work)])
        // A set by reps goes on for as long as it takes.
        #expect(run(&engine, to: 200) == [])
        #expect(engine.part.set == 1 && engine.part.setCount == 2)
        #expect(engine.pressNext(at: 200) == [.begin(.recovery)])
        // A double press doesn't end the rest as well.
        #expect(engine.isRestJustStarted && engine.pressNext(at: 201) == [])
        #expect(run(&engine, to: 230) == [.countdown, .countdown, .countdown, .begin(.work)])
        #expect(engine.waitsForAthlete && engine.pressNext(at: 250) == [.begin(.recovery)])
        // Ready early, for the plank, which then runs into the cooldown and the end of the plan.
        #expect(engine.pressNext(at: 260) == [.begin(.work)])
        #expect(engine.pressNext(at: 262) == [])
        #expect(engine.tick(at: 400) == [.begin(.cooldown), .planDone])
        #expect(engine.isPlanDone && engine.setsDone == 3 && engine.countsAsDone)
        #expect(engine.results.map(\.end) == [80, 200, 230, 250, 260, 280, 320])
        #expect(engine.exercises.map(\.done) == [2, 1])
        #expect(engine.doneSteps == "2 × Squat · 8\nPlank · 20 sec")
    }

    @Test func aPressOrSkipCanBeTakenBack() {
        var engine = StrengthEngine(plan: plan)
        _ = run(&engine, to: 60)
        _ = engine.pressNext(at: 60)
        _ = engine.pressNext(at: 90)
        #expect(engine.setsDone == 1)
        #expect(engine.goBack(at: 92) == [.begin(.work)])
        #expect(engine.setsDone == 0 && engine.stepSeconds == 32 && !engine.canGoBack)
        // Skipped sets don't count, and a workout with too few isn't done.
        for second in [95.0, 96, 97, 98] { _ = engine.skipStep(at: second) }
        #expect(engine.part.target.name == "Plank" && engine.setsDone == 0)
        // Nothing to take back once a step has ended by itself.
        _ = engine.tick(at: 118)
        #expect(!engine.canGoBack && engine.setsDone == 1)
        engine.finish(at: 130)
        #expect(!engine.countsAsDone && engine.results.last?.isCutShort == true)
        #expect(engine.doneSteps == "Plank · 20 sec")
    }

    @Test func aWorkoutCarriesOnFromWhatWasSavedAndOnTheiPhone() throws {
        var engine = StrengthEngine(plan: plan)
        _ = run(&engine, to: 60)
        _ = engine.pressNext(at: 60)
        _ = engine.pressNext(at: 100)
        engine.addRest(30)
        let start = Date(timeIntervalSinceReferenceDate: 0)
        let live = LiveWorkout(sentAt: start + 100, clock: RunClock(start: start), state: .active, activity: .strength(engine))
        let received = try #require(LiveWorkout(encoded: live.encoded()))
        guard case .strength(let resting) = received.activity(at: start + 155) else { Issue.record("Not strength"); return }
        #expect(resting.part.kind == .recovery && resting.timeLeft == 5)
        guard case .strength(let next) = received.activity(at: start + 161) else { Issue.record("Not strength"); return }
        #expect(next.part.set == 2 && next.stepSeconds == 1)

        // A paused live workout does not advance.
        var pausedClock = RunClock(start: start)
        pausedClock.pause(at: start + 100)
        let pausedLive = LiveWorkout(sentAt: start + 100, clock: pausedClock, state: .active, activity: .strength(engine))
        guard case .strength(let frozen) = pausedLive.activity(at: start + 200) else { Issue.record("Not strength"); return }
        #expect(frozen.seconds == engine.seconds && frozen.part.kind == .recovery)
    }

    @Test func untimedRestsKeepTheDoublePressGuardAndNoOpPressKeepsCountdown() {
        let untimedRest = StrengthPlan(
            id: "u", date: "2026-12-16", title: "Strength",
            structure: StrengthStructure(blocks: [
                .init(repeat: 2, steps: [
                    StrengthStep(name: "Squat", reps: "8", purpose: "work"),
                    StrengthStep(purpose: "recovery"),
                ]),
                .init(repeat: 1, steps: [StrengthStep(name: "Plank", durationSeconds: 10, purpose: "work")]),
            ]),
            isDone: false
        )
        var engine = StrengthEngine(plan: untimedRest)
        #expect(engine.pressNext(at: 20) == [.begin(.recovery)])
        #expect(engine.isRestJustStarted && !engine.endsByButton)
        #expect(engine.pressNext(at: 21) == [])
        _ = engine.tick(at: 24)
        #expect(!engine.isRestJustStarted && engine.endsByButton && engine.waitsForAthlete)
        #expect(engine.pressNext(at: 25) == [.begin(.work)])
        #expect(engine.pressNext(at: 40) == [.begin(.recovery)])
        _ = engine.tick(at: 44)
        #expect(engine.pressNext(at: 45) == [.begin(.work)])
        // Pressing during a timed hold must not swallow the 3-second countdown cue.
        #expect(engine.pressNext(at: 52.5) == [])
        #expect(engine.tick(at: 52.5) == [.countdown])
    }

    @Test func mirrorSnapshotAndPlanSetCountAndPureClock() throws {
        var engine = StrengthEngine(plan: plan)
        #expect(plan.setCount == engine.setCount)
        _ = run(&engine, to: 60)
        _ = engine.pressNext(at: 60)
        _ = engine.pressNext(at: 90)
        #expect(engine.canGoBack)

        let fullBytes = try JSONEncoder().encode(engine).count
        let mirrored = engine.forMirror()
        let mirroredBytes = try JSONEncoder().encode(mirrored).count
        #expect(mirroredBytes < fullBytes)
        let roundTripped = try JSONDecoder().decode(StrengthEngine.self, from: JSONEncoder().encode(mirrored))
        #expect(roundTripped.canGoBack)

        for probe in [90.0, 95.3, 119.8, 125.0] {
            let shown = engine.shown(at: probe)
            #expect(engine.stepSeconds(at: probe) == shown.stepSeconds)
            #expect(engine.timeLeft(at: probe) == shown.timeLeft)
            #expect(engine.mainClock(at: probe) == shown.mainClock)
        }
    }
}
