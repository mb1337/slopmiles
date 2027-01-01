import Foundation
import Testing
@testable import SlopMiles

/// Runs a plan at given speeds, with distance arriving every few seconds and late, like on a watch.
private struct Runner {
    var engine: RunEngine
    var seconds = 0.0
    var trueMeters = 0.0
    /// What the watch measures for each real meter.
    var distanceError = 1.0
    private var pending: [(arrives: Double, at: Double, meters: Double)] = []
    var cues: [(seconds: Double, cue: RunCue)] = []
    /// Presses the button as soon as the warm-up is over.
    var startsReps = true

    init(_ plan: RunPlan?, units: UnitPreference = .mi, track: (track: Track, lane: Int)? = nil, course: Course? = nil, nearLine: Int? = nil) {
        engine = RunEngine(plan: plan, units: units, track: track, course: course, nearLine: nearLine)
    }

    mutating func run(_ duration: Double, at speed: Double, crossing: ((Double, Double) -> Double?)? = nil) {
        for _ in 0..<Int(duration) {
            let before = trueMeters
            seconds += 1
            trueMeters += speed
            if Int(seconds) % 3 == 0 { pending.append((seconds + 1, seconds, trueMeters * distanceError)) }
            while let next = pending.first, next.arrives <= seconds {
                engine.addDistance(total: next.meters, at: next.at)
                pending.removeFirst()
            }
            if let part = crossing?(before, trueMeters) { note(engine.passLine(at: seconds - 1 + part)) }
            note(engine.tick(at: seconds))
            if startsReps, engine.isWarmupOver { press() }
        }
    }

    mutating func note(_ new: [RunCue]) { cues += new.map { (seconds, $0) } }
    mutating func press() { note(engine.pressSplit(at: seconds)) }
    func count(_ cue: RunCue) -> Int { cues.count { $0.cue == cue } }
}

@Suite("Watch run")
struct RunEngineTests {
    private func plan(_ structure: WorkoutStructure?, treadmill: Bool = false, minutes: Double = 45, cue: String? = nil) -> RunPlan {
        RunPlan(id: "w", date: "2026-12-17", title: "Run", isTreadmill: treadmill, minutes: minutes, meters: 0,
                paceCue: cue, structure: structure, isDone: false)
    }

    /// 800 m in 3:10–3:20 with 200 m splits, two minutes easy, twice, and one more if it feels good.
    private var intervals: WorkoutStructure {
        WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 60),
            blocks: [.init(
                repeat: 2,
                steps: [
                    WorkoutStep(distanceMeters: 800, minSpeedMps: 4, maxSpeedMps: 800.0 / 190, splitMeters: 200, purpose: "work"),
                    WorkoutStep(durationSeconds: 120, purpose: "recovery"),
                ],
                optional: .init(repeat: 1, condition: "you feel good")
            )],
            cooldown: WorkoutStep(durationSeconds: 60)
        )
    }

    @Test func splitsAreTimedFromTheDistanceNotFromWhenItArrives() throws {
        var runner = Runner(plan(intervals))
        runner.run(60, at: 3)
        #expect(runner.engine.step.kind == .work)
        #expect(runner.engine.step.rep == 1)
        runner.run(110, at: 4.1)
        #expect(runner.engine.splits.count == 2)
        runner.run(110, at: 4.1)
        let rep = try #require(runner.engine.lastRep)
        #expect(rep.splits.map(\.meters) == [200, 200, 200, 200])
        for split in rep.splits.dropFirst() { #expect(abs(split.seconds - 200 / 4.1) < 0.5) }
        #expect(abs(rep.seconds - 800 / 4.1) < 2.5)
        #expect(rep.verdict == .onTarget)
        #expect(runner.count(.repDone(.onTarget)) == 1)
        // The buzz comes about when the runner gets there.
        let buzz = try #require(runner.cues.first { $0.cue == .repDone(.onTarget) }).seconds
        #expect(abs(buzz - rep.end.seconds) <= 1.5)
    }

    /// Strava shows these to others.
    @Test func theStepsDoneAreListedWithoutTargets() {
        var structure = intervals
        structure.warmup?.description = "Jog"
        structure.blocks[0].description = "Stay relaxed"
        structure.blocks[0].steps[0].cue = "Hard"
        structure.blocks.append(.init(repeat: 2, steps: [
            WorkoutStep(durationSeconds: 30, minSpeedMps: 5, maxSpeedMps: 6, purpose: "work"),
            WorkoutStep(durationSeconds: 20, purpose: "recovery"),
            WorkoutStep(durationSeconds: 40, purpose: "work"),
        ]))
        var runner = Runner(plan(structure))
        runner.run(60 + 2 * 320, at: 4.1)
        #expect(runner.engine.doneSteps?.hasPrefix("2 × 800 m · 2 min rest") == true)
        runner.run(600, at: 4.1)
        runner.engine.finish(at: runner.seconds)
        #expect(runner.engine.doneSteps == "2 × 800 m · 2 min rest\n2 × (30 sec · 20 sec rest · 40 sec)")

        // The second rep is broken off.
        runner = Runner(plan(intervals))
        runner.run(60 + 400, at: 4.1)
        runner.engine.finish(at: runner.seconds)
        #expect(runner.engine.doneSteps == "800 m · 2 min rest")
        #expect(RunEngine(plan: plan(nil), units: .mi).doneSteps == nil)
    }

    /// It counts on past its end, on the road or the treadmill, until the athlete starts the rep.
    @Test func aWarmupWaitsForTheAthlete() throws {
        let belt = WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 60, minSpeedMps: 3, maxSpeedMps: 3),
            blocks: [.init(repeat: 1, steps: [WorkoutStep(durationSeconds: 60, minSpeedMps: 4, maxSpeedMps: 4, purpose: "work")])]
        )
        let distance = WorkoutStructure(warmup: WorkoutStep(distanceMeters: 180), blocks: intervals.blocks)
        for (structure, isTreadmill) in [(intervals, false), (belt, true), (distance, false)] {
            var runner = Runner(plan(structure, treadmill: isTreadmill))
            runner.startsReps = false
            runner.run(50, at: 3)
            // Too early for the button.
            #expect(runner.engine.pressSplit(at: runner.seconds).isEmpty)
            runner.run(40, at: 3)
            #expect(runner.engine.step.kind == .warmup)
            #expect(runner.engine.beltChange == nil)
            #expect(runner.count(.warmupOver) == 1)
            #expect(runner.count(.countdown) == 0)
            if structure.warmup?.durationSeconds != nil { #expect(runner.engine.timeLeft == -30) }
            runner.press()
            #expect(runner.engine.step.kind == .work)
            #expect(runner.engine.stepSeconds == 0)
            let warmup = try #require(runner.engine.results.first)
            #expect(warmup.seconds == 90)
            #expect(!warmup.isCutShort)
            #expect(abs(warmup.meters - 270) < 5)
        }
    }

    @Test func restKeepsTheLastRepAndCountsDown() {
        var runner = Runner(plan(intervals))
        runner.run(60, at: 3)
        runner.engine.addHeartRate(160)
        runner.engine.addHeartRate(170)
        runner.run(200, at: 4.1)
        #expect(runner.engine.step.kind == .recovery)
        #expect(runner.engine.lastRep?.averageHeartRate == 165)
        #expect(runner.engine.lastRep?.maxHeartRate == 170)
        #expect(runner.engine.offer == nil)
        runner.engine.addRest(30)
        #expect(abs((runner.engine.secondsLeft ?? 0) - 145) < 3)
        runner.run(143, at: 1)
        #expect(runner.engine.lastRep != nil)
        runner.run(5, at: 1)
        #expect(runner.engine.step.rep == 2)
        #expect(runner.count(.countdown) == 3)
    }

    @Test func anOptionalRepIsOnlyRunWhenItsAdded() throws {
        var runner = Runner(plan(intervals))
        runner.run(60 + 195 + 120 + 200, at: 4.1)
        #expect(runner.engine.step.kind == .recovery)
        #expect(runner.engine.offer == .init(condition: "you feel good", isAdded: false))
        // Just after the rep the button still moves its end, so the offer waits.
        #expect(!runner.engine.isOfferOpen)
        #expect(runner.count(.optionalOffer) == 0)

        // Moving it works once, and then the button answers the offer.
        var moved = runner
        moved.press()
        let end = moved.engine.lastRep?.end
        #expect(moved.engine.isOfferOpen)
        moved.run(2, at: 1)
        #expect(moved.count(.optionalOffer) == 1)
        moved.press()
        #expect(moved.engine.offer?.isAdded == true)
        #expect(moved.engine.lastRep?.end == end)

        runner.run(10, at: 1)
        #expect(runner.engine.isOfferOpen)
        #expect(runner.count(.optionalOffer) == 1)
        var added = runner
        added.press()
        #expect(added.engine.offer?.isAdded == true)
        #expect(added.count(.optionalChoice(added: true)) == 1)
        added.press()
        #expect(added.engine.offer?.isAdded == false)
        #expect(added.count(.optionalChoice(added: false)) == 1)
        added.engine.setOptionalRep(true)
        added.run(115, at: 4.1)
        #expect(added.engine.step.kind == .work)
        #expect(added.engine.step.isOptional)
        added.run(200, at: 4.1)
        // There was only one to add.
        #expect(added.engine.step.kind == .recovery)
        #expect(added.engine.offer == nil)

        runner.run(125, at: 2)
        #expect(runner.engine.step.kind == .cooldown)
        // The cooldown goes on until the day's 45 minutes are up.
        runner.run(45 * 60 - runner.seconds - 5, at: 2)
        #expect(runner.engine.step.kind == .cooldown)
        runner.run(5, at: 2)
        #expect(runner.engine.isPlanDone)
        #expect(runner.count(.planDone) == 1)
        #expect(runner.engine.reps.count == 2)
        // The way home still counts, in the run and in what's saved, as more of the cooldown.
        runner.run(90, at: 2)
        #expect(runner.engine.now.seconds == 45 * 60 + 90)
        #expect(runner.count(.planDone) == 1)
        let steps = runner.engine.results.count
        let cooldown = try #require(runner.engine.results.last)
        runner.engine.finish(at: runner.seconds)
        #expect(runner.engine.results.count == steps)
        #expect(runner.engine.results.last?.step.kind == .cooldown)
        #expect(runner.engine.results.last?.start == cooldown.start)
        #expect(runner.engine.results.last?.end == runner.engine.now)
    }

    @Test func aCooldownIsWhatIsLeftOfTheDay() throws {
        // A minute's warm-up that took 200 s, and a rest still to come.
        var runner = Runner(plan(intervals, minutes: 15))
        runner.startsReps = false
        runner.run(200, at: 2)
        runner.press()
        while runner.engine.reps.count < 2 { runner.run(1, at: 4.1) }
        #expect(runner.engine.step.kind == .recovery)
        let next = try #require(runner.engine.nextStep?.target.durationSeconds)
        while runner.engine.step.kind == .recovery { runner.run(1, at: 2) }
        guard case .time(let cooldown) = runner.engine.step.goal else { return #expect(Bool(false)) }
        #expect(abs(cooldown - (15 * 60 - runner.engine.stepStart.seconds)) < 0.01)
        #expect(abs(cooldown - next) < 2)

        // With nothing left it's open, and never cut off.
        var late = Runner(plan(intervals, minutes: 10))
        late.run(1200, at: 4.1)
        #expect(late.engine.step.kind == .cooldown)
        #expect(late.engine.step.goal == .open)
        #expect(!late.engine.endsByButton)
    }

    @Test func theSplitButtonSetsDistanceRight() throws {
        // The watch measures 5% long, so its splits come early.
        var runner = Runner(plan(intervals))
        runner.distanceError = 1.05
        runner.run(60, at: 0)
        let start = runner.trueMeters
        while runner.trueMeters < start + 200 { runner.run(1, at: 4) }
        // Called a moment ago; the button moves it to now.
        #expect(runner.engine.splits.count == 1)
        runner.press()
        #expect(runner.engine.splits.count == 1)
        #expect(runner.engine.splits[0].seconds == 50)
        #expect(abs(runner.engine.stepMeters - 200) < 0.01)
        // Pressed before the watch gets there, it calls the split.
        runner.distanceError = 1
        runner.run(48, at: 4)
        #expect(runner.engine.splits.count == 1)
        runner.press()
        #expect(runner.engine.splits.count == 2)
        #expect(abs(runner.engine.stepMeters - 400) < 0.01)
        // A press in the middle of nowhere does nothing.
        runner.run(15, at: 4)
        #expect(runner.engine.pressSplit(at: runner.seconds).isEmpty)
        #expect(runner.engine.splits.count == 2)
        while runner.engine.step.kind == .work { runner.run(1, at: 4) }
        // Just after the rep was called done automatically, the button moves its end, and the rest starts again.
        runner.run(3, at: 4)
        let end = runner.seconds
        runner.press()
        let rep = try #require(runner.engine.lastRep)
        #expect(rep.end.seconds == end)
        #expect(abs(rep.splits.reduce(0) { $0 + $1.seconds } - rep.seconds) < 0.001)
        #expect(runner.engine.secondsLeft == 120)

        // Finishing the last required rep by hand locks its end and opens the optional rep offer right away.
        runner.run(120, at: 0)
        runner.run(195, at: 4)
        #expect(runner.engine.step.kind == .work)
        let manualEnd = runner.seconds
        runner.press()
        #expect(runner.engine.step.kind == .recovery)
        #expect(runner.engine.lastRep?.end.seconds == manualEnd)
        #expect(runner.engine.isOfferOpen)
        runner.run(2, at: 1)
        runner.press()
        #expect(runner.engine.offer?.isAdded == true)
        #expect(runner.engine.lastRep?.end.seconds == manualEnd)
    }

    /// 200 on, 200 off: the rest ends at a line, by the distance, the button or the track.
    @Test func restCanGoByDistance() throws {
        let shorts = WorkoutStructure(blocks: [.init(
            repeat: 2,
            steps: [
                WorkoutStep(distanceMeters: 200, minSpeedMps: 5, maxSpeedMps: 5.3, purpose: "work"),
                WorkoutStep(distanceMeters: 200, minSpeedMps: 4, maxSpeedMps: 4, purpose: "recovery"),
            ],
            optional: .init(repeat: 1, condition: "you feel good")
        )], cooldown: WorkoutStep(durationSeconds: 600))
        var runner = Runner(plan(shorts))
        runner.run(45, at: 5)
        #expect(runner.engine.step.kind == .recovery)
        #expect(runner.engine.secondsLeft == nil)

        // By distance, with a countdown before the next rep. The planned 50 s only count on past zero.
        var jogged = runner
        #expect(abs(try #require(jogged.engine.timeLeft) - 45) < 1.5)
        jogged.run(60, at: 2.5)
        #expect(jogged.engine.step.kind == .recovery)
        #expect(abs(try #require(jogged.engine.timeLeft) + 15) < 1.5)
        jogged.run(10, at: 2.5)
        #expect(jogged.engine.step.rep == 2)
        #expect(jogged.count(.countdown) == 3)

        // The button starts the rep at the line when the watch measures short, but not halfway round.
        var pressed = runner
        pressed.run(30, at: 2.5)
        #expect(pressed.engine.pressSplit(at: pressed.seconds).isEmpty)
        pressed.run(33, at: 2.5)
        #expect(pressed.engine.step.kind == .recovery)
        pressed.press()
        #expect(pressed.engine.step.rep == 2)
        #expect(pressed.engine.results.last?.end.seconds == pressed.seconds)

        // In the last rest the button answers the offer, and once a rep is added, starts it.
        pressed.run(45, at: 5)
        pressed.run(15, at: 2.5)
        pressed.press()
        #expect(pressed.engine.offer?.isAdded == true)
        while (pressed.engine.metersLeft ?? 0) > 15 { pressed.run(1, at: 2.5) }
        pressed.press()
        #expect(pressed.engine.step.isOptional)

        // On a track, walking over the line ends it there, though the watch measures 5% short,
        // and keeps the track anchor for the next rep even when the post-crossing fix is >15 m out.
        let track = Track(name: "Home", start: Coordinate(latitude: 40, longitude: -88), half: Coordinate(latitude: 40.001, longitude: -88))
        var walked = RunEngine(plan: plan(shorts), units: .mi, track: (track, 1), nearLine: 0)
        for second in 1...184 {
            let meters = Double(min(second, 40)) * 5 + Double(max(0, second - 40)) * 1.4
            walked.addDistance(total: meters * 0.95, at: Double(second))
            _ = walked.tick(at: Double(second))
            if second == 40 { _ = walked.passLine(at: 40) }
            if second == 183 {
                #expect(walked.step.kind == .recovery)
                walked.nearLine = nil
                _ = walked.passLine(at: 182.9)
            }
        }
        #expect(walked.step.rep == 2)
        #expect(abs(walked.stepStart.seconds - 182.9) < 0.2)
        #expect(abs(try #require(walked.lastRep).seconds - 40) < 0.2)
        // Crossing the 200 m line at the end of rep 2 still snaps distance instead of re-anchoring.
        let baseMeters = 40 * 5.0 + 144 * 1.4
        for offset in 1...40 {
            let second = 184 + offset
            walked.addDistance(total: (baseMeters + Double(offset) * 5) * 0.95, at: Double(second))
            _ = walked.tick(at: Double(second))
        }
        _ = walked.passLine(at: 222.9)
        #expect(walked.reps.count == 2)
        #expect(abs(try #require(walked.lastRep).seconds - 40) < 0.2)
    }

    /// A press by accident mustn't change these.
    @Test func theSplitButtonLeavesMarathonPaceAlone() {
        let marathon = WorkoutStructure(blocks: [.init(repeat: 1, steps: [
            WorkoutStep(distanceMeters: 4 * 1609.344, minSpeedMps: 3.4, maxSpeedMps: 3.6, purpose: "work"),
        ])], cooldown: WorkoutStep(durationSeconds: 600))
        var runner = Runner(plan(marathon))
        // Just after the start, past halfway, at a mile, and just after the end.
        for seconds in [5.0, 250, 205, 1383] {
            runner.run(seconds, at: 3.5)
            let (left, splits) = (runner.engine.metersLeft, runner.engine.splits)
            #expect(runner.engine.pressSplit(at: runner.seconds).isEmpty)
            #expect(runner.engine.metersLeft == left)
            #expect(runner.engine.splits == splits)
        }
        #expect(runner.engine.step.kind == .cooldown)
        #expect(runner.engine.lastRep?.splits.count == 4)
    }

    @Test func trackLinesOverrideTheMeasuredDistance() throws {
        let track = Track(name: "Home", start: Coordinate(latitude: 40, longitude: -88), half: Coordinate(latitude: 40.001, longitude: -88))
        for error in [0.95, 1.05] {
            var runner = Runner(plan(intervals), track: (track, 1))
            runner.distanceError = error
            runner.engine.nearLine = 0
            runner.run(60, at: 0)
            #expect(runner.engine.step.kind == .work)
            runner.engine.nearLine = nil
            // A line every 200 real meters, seen as it's passed.
            runner.run(205, at: 4) { before, after in
                let line = (after / 200).rounded(.down) * 200
                return line > before && line > 0 ? (line - before) / (after - before) : nil
            }
            let rep = try #require(runner.engine.lastRep)
            #expect(rep.splits.count == 4)
            for split in rep.splits { #expect(abs(split.seconds - 50) < 0.6, "\(error): \(split.seconds)") }
            #expect(abs(rep.seconds - 200) < 0.6)
        }
        // The warm-up starts at home, and the track only counts once the runner gets there.
        var arriving = Runner(plan(intervals))
        arriving.distanceError = 0.95
        arriving.run(40, at: 3)
        arriving.engine.joinTrack(lane: 1)
        arriving.engine.nearLine = 0
        arriving.run(20, at: 0)
        arriving.engine.nearLine = nil
        let start = arriving.trueMeters
        arriving.run(205, at: 4) { before, after in
            let line = start + ((after - start) / 200).rounded(.down) * 200
            return line > before && line > start ? (line - before) / (after - before) : nil
        }
        let rep = try #require(arriving.engine.lastRep)
        #expect(rep.splits.count == 4)
        for split in rep.splits { #expect(abs(split.seconds - 50) < 0.6, "arriving: \(split.seconds)") }

        // A missed line doesn't hold the split up for long.
        var runner = Runner(plan(intervals), track: (track, 1))
        runner.engine.nearLine = 0
        runner.run(60, at: 0)
        runner.run(56, at: 4)
        #expect(runner.engine.splits.count == 1)
        #expect(abs(runner.engine.splits[0].seconds - 50) < 1.5)
    }

    /// A 1000 m path marked at 400 m: reps there and back, each split at the mark it passes.
    @Test func courseMarksSetDistanceAndSplits() throws {
        func point(_ meters: Double) -> Coordinate { Coordinate(latitude: 40 + meters / 111_320, longitude: -88) }
        let mark = point(400)
        let path = Course(id: "c", name: "Path", distanceMeters: 1000, start: point(0), end: point(1000),
                          splits: [.init(meters: 400, latitude: mark.latitude, longitude: mark.longitude)])
        #expect(!path.isLoop)
        #expect(path.splitEnds(of: 1000) == [400, 1000])
        #expect(path.splitEnds(of: 1000, from: 2) == [600, 1000])
        #expect(path.splitEnds(of: 2000) == [400, 1000, 1600, 2000])
        #expect(path.splitEnds(of: 600) == [600])
        #expect(path.splitEnds(of: 700) == nil)
        var loop = path
        loop.end = loop.start
        #expect(loop.splitEnds(of: 2000) == [400, 1000, 1400, 2000])

        let there = WorkoutStructure(blocks: [.init(repeat: 2, steps: [
            WorkoutStep(distanceMeters: 1000, minSpeedMps: 3.9, maxSpeedMps: 4.1, purpose: "work"),
            WorkoutStep(durationSeconds: 60, purpose: "recovery"),
        ])])
        for error in [0.95, 1.05] {
            var runner = Runner(plan(there), course: path, nearLine: 0)
            runner.distanceError = error
            // Up the path, a rest at its end, and back. Only the marks' order differs.
            for (lines, ends) in [([400.0: 1, 1000: 2], [400.0, 600]), ([600: 1, 1000: 0], [600, 400])] {
                let from = runner.trueMeters
                var passed: Int?
                for _ in 0..<250 {
                    let next = lines.first { $0.key > runner.trueMeters - from && $0.key <= runner.trueMeters - from + 4 }
                    runner.run(1, at: 4)
                    if let next {
                        passed = next.value
                        runner.engine.nearLine = passed
                        runner.note(runner.engine.passLine(at: runner.seconds, line: next.value))
                    } else { runner.engine.nearLine = nil }
                }
                let rep = try #require(runner.engine.lastRep)
                #expect(rep.splits.map(\.meters) == ends, "\(error)")
                for (split, meters) in zip(rep.splits, ends) { #expect(abs(split.seconds - meters / 4) < 1.1, "\(error): \(split.seconds)") }
                runner.engine.nearLine = passed
                runner.run(60, at: 0)
            }
            #expect(runner.engine.reps.count == 2)
        }
    }

    @Test func findsTheMomentALineIsPassed() throws {
        let start = Coordinate(latitude: 40, longitude: -88)
        // 112 m north, and lanes and GPS a few meters to the side.
        let track = Track(name: "Home", start: start, half: Coordinate(latitude: 40 + 112 / 111_320.0, longitude: -88))
        #expect(track.looksStandard)
        #expect(abs(Track.halfLap(lane: 2) * 2 - 407) < 0.1)
        var watcher = LineWatcher(track: track)
        var crossings: [Double] = []
        func point(x: Double, y: Double) -> Coordinate {
            Coordinate(latitude: 40 + y / 111_320, longitude: -88 + x / (111_320 * cos(40 * .pi / 180)))
        }
        for second in 0..<20 {
            // Heading east past the start line at 4 m/s, 6 m to its side, reaching it at 10.5 s.
            if let at = watcher.add(point(x: Double(second) * 4 - 42, y: 6), at: Double(second)) { crossings.append(at.seconds) }
            if second == 10 { #expect(watcher.nearLine == 0) }
        }
        #expect(crossings.count == 1)
        #expect(abs(try #require(crossings.first) - 10.5) < 0.05)
        // Walking up to the line isn't running over it.
        var walker = LineWatcher(track: track)
        #expect((0..<20).allSatisfy { walker.add(point(x: Double($0) - 10, y: 0), at: Double($0)) == nil })

        // Walking past a line while paused can't trigger a crossing on resume.
        var paused = LineWatcher(track: track)
        #expect(paused.add(point(x: -10, y: 0), at: 100) == nil)
        paused.reset()
        #expect(paused.add(point(x: 10, y: 0), at: 101) == nil)

        // Closely spaced course marks (50 m apart) are both detected, and out-of-order fixes are ignored.
        let shortCourse = Course(
            id: "s", name: "Short", distanceMeters: 200, start: point(x: 0, y: 0), end: point(x: 200, y: 0),
            splits: [.init(meters: 50, latitude: point(x: 50, y: 0).latitude, longitude: point(x: 50, y: 0).longitude)]
        )
        var courseWatcher = LineWatcher(course: shortCourse)
        var foundLines: [Int] = []
        for second in 0...15 {
            if let hit = courseWatcher.add(point(x: Double(second) * 5 - 10, y: 0), at: Double(second)) {
                foundLines.append(hit.line)
            }
        }
        #expect(foundLines == [0, 1])
        // An out-of-order fix doesn't overwrite nearLine or last.
        let savedNear = courseWatcher.nearLine
        #expect(courseWatcher.add(point(x: 0, y: 0), at: 5) == nil)
        #expect(courseWatcher.nearLine == savedNear)
    }

    @Test func reverseLoopAndCourseAnchorPreservation() throws {
        func point(_ meters: Double) -> Coordinate { Coordinate(latitude: 40 + meters / 111_320, longitude: -88) }
        let mark = point(400)
        let loop = Course(id: "l", name: "Loop", distanceMeters: 1000, start: point(0), end: point(0),
                          splits: [.init(meters: 400, latitude: mark.latitude, longitude: mark.longitude)])
        let work = WorkoutStructure(blocks: [.init(repeat: 2, steps: [
            WorkoutStep(distanceMeters: 1000, minSpeedMps: 3.9, maxSpeedMps: 4.1, purpose: "work"),
            WorkoutStep(durationSeconds: 60, purpose: "recovery"),
        ])])
        // Running the asymmetric loop in reverse switches to [600, 1000] instead of firing a phantom 400 m split.
        var runner = Runner(plan(work), course: loop, nearLine: 0)
        runner.run(115, at: 4)
        #expect(runner.engine.splits.isEmpty)
        #expect(runner.engine.step.splitEnds == [600, 1000])
        runner.run(35, at: 4)
        runner.note(runner.engine.passLine(at: runner.seconds, line: 1))
        #expect(runner.engine.splits.map(\.meters) == [600])
        runner.run(100, at: 4)
        runner.note(runner.engine.passLine(at: runner.seconds, line: 0))
        #expect(try #require(runner.engine.lastRep).splits.map(\.meters) == [600, 400])

        // Pressing split while away from a track doesn't create a fake anchor that delays later splits.
        let track = Track(name: "Home", start: point(0), half: point(112))
        var away = Runner(plan(intervals), track: (track, 1), nearLine: nil)
        away.run(60, at: 0)
        away.run(49, at: 4)
        away.press()
        #expect(away.engine.splits.count == 1)
        away.run(52, at: 4)
        #expect(away.engine.splits.count == 2)
    }

    @Test func aWarmupLessTrackWorkoutAnchorsAtStartLine() throws {
        let track = Track(name: "Home", start: Coordinate(latitude: 40, longitude: -88), half: Coordinate(latitude: 40.001, longitude: -88))
        let noWarmup = WorkoutStructure(blocks: [.init(repeat: 1, steps: [
            WorkoutStep(distanceMeters: 400, minSpeedMps: 4, maxSpeedMps: 4.2, splitMeters: 200, purpose: "work"),
        ])])
        var engine = RunEngine(plan: plan(noWarmup), units: .mi, track: (track, 1), nearLine: 0)
        // Watch measures 5% short: at 50 s (200 real m) measured is 190 m, and crossing the 200 m line corrects split 1.
        for second in 1...50 {
            engine.addDistance(total: Double(second) * 4 * 0.95, at: Double(second))
            _ = engine.tick(at: Double(second))
        }
        _ = engine.passLine(at: 50)
        #expect(engine.splits.count == 1)
        #expect(abs(engine.splits[0].seconds - 50) < 0.5)
    }

    @Test func aTreadmillGoesByItsBelt() throws {
        let structure = WorkoutStructure(blocks: [.init(repeat: 2, steps: [
            WorkoutStep(durationSeconds: 60, minSpeedMps: 4, maxSpeedMps: 4, inclinePercent: 1, purpose: "work"),
            WorkoutStep(durationSeconds: 60, minSpeedMps: 2, maxSpeedMps: 2, inclinePercent: 0, purpose: "recovery"),
        ])])
        var runner = Runner(plan(structure, treadmill: true))
        runner.run(49, at: 3)
        #expect(runner.engine.beltChange == nil)
        runner.run(2, at: 3)
        #expect(runner.engine.beltChange?.target.inclinePercent == 0)
        #expect(runner.count(.beltChange) == 1)
        runner.run(9, at: 3)
        #expect(runner.engine.step.kind == .recovery)
        #expect(abs(runner.engine.now.meters - 240) < 0.01)
        runner.run(60, at: 3)
        #expect(abs(runner.engine.now.meters - 360) < 0.01)
        // The belt is set faster than planned, for this step and its repeats.
        runner.engine.setBeltSpeed(5)
        runner.run(10, at: 3)
        #expect(abs(runner.engine.now.meters - 410) < 0.01)

        // A steady run only has its settings in words, and keeps them once the time is up.
        var steady = Runner(plan(nil, treadmill: true, minutes: 1, cue: "6.0 mph at 1.5%, conversational"))
        #expect(steady.engine.pressSplit(at: 0).isEmpty)
        #expect(steady.engine.step.target.inclinePercent == 1.5)
        steady.run(90, at: 0)
        #expect(steady.engine.isPlanDone)
        #expect(abs(steady.engine.now.meters - 90 * 6 * 1609.344 / 3600) < 0.1)

        // Steps without a speed go by what the athlete sets before the run.
        var easy = RunEngine(plan: nil, units: .mi, isTreadmill: true, beltSpeeds: ["steady": 3])
        _ = easy.tick(at: 60)
        easy.setBeltSpeed(2)
        _ = easy.tick(at: 90)
        #expect(abs(easy.now.meters - 240) < 0.01)
        let silent = WorkoutStructure(warmup: WorkoutStep(durationSeconds: 60), blocks: [.init(repeat: 1, steps: [
            WorkoutStep(durationSeconds: 60, minSpeedMps: 4, maxSpeedMps: 4, purpose: "work"),
            WorkoutStep(durationSeconds: 60, purpose: "recovery"),
        ])])
        let own = plan(silent, treadmill: true)
        #expect(RunEngine.stepsWithoutBelt(own, units: .mi).map(\.row) == ["warmup", "0.1"])
        var asked = Runner(own)
        asked.engine = RunEngine(plan: own, units: .mi, beltSpeeds: ["warmup": 2, "0.1": 1.5])
        asked.run(180, at: 0)
        #expect(abs(asked.engine.now.meters - 60 * (2 + 4 + 1.5)) < 0.01)

        // The plan's words are about the hard part, so they're not what to warm up or cool down at.
        let tempo = WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 60),
            blocks: [.init(repeat: 1, steps: [WorkoutStep(durationSeconds: 60, purpose: "work")])],
            cooldown: WorkoutStep(durationSeconds: 60)
        )
        var worded = Runner(plan(tempo, treadmill: true, minutes: 3, cue: "8.1-8.2 mph at 1%, controlled"))
        var cues: [RunStep.Kind: String?] = [:]
        for _ in 0..<200 {
            worded.run(1, at: 3)
            cues[worded.engine.step.kind] = .some(worded.engine.cue)
        }
        #expect(cues == [.warmup: nil, .work: "8.1-8.2 mph at 1%, controlled", .cooldown: nil, .extra: nil])

        // Jumping across a treadmill step boundary (e.g. after crash recovery) uses each step's own speed.
        var jumped = RunEngine(plan: plan(structure, treadmill: true), units: .mi)
        _ = jumped.tick(at: 90)
        #expect(jumped.step.kind == .recovery)
        #expect(abs(jumped.now.meters - (60 * 4 + 30 * 2)) < 0.01)
    }

    @Test func aSkipCanBeTakenBack() {
        var runner = Runner(plan(intervals))
        runner.run(60 + 100, at: 4)
        let splits = runner.engine.splits
        runner.note(runner.engine.skipStep(at: runner.seconds))
        #expect(runner.engine.step.kind == .recovery)
        #expect(runner.engine.lastRep?.isCutShort == true)
        #expect(runner.engine.canUndoSkip)
        runner.run(10, at: 4)
        runner.note(runner.engine.undoSkip(at: runner.seconds))
        #expect(runner.engine.step.kind == .work)
        #expect(runner.engine.splits == splits)
        #expect(!runner.engine.canUndoSkip)
        runner.run(95, at: 4)
        #expect(abs((runner.engine.lastRep?.seconds ?? 0) - 200) < 2.5)
    }

    @Test func aRunCarriesOnFromWhatWasSaved() throws {
        var runner = Runner(plan(intervals))
        runner.run(60 + 100, at: 4)
        let saved = try JSONEncoder().encode(runner.engine)
        runner.engine = try JSONDecoder().decode(RunEngine.self, from: saved)
        runner.run(105, at: 4)
        #expect(runner.engine.lastRep?.splits.count == 4)

        // What's saved with it has to be something JSON can hold.
        let line = Coordinate(latitude: 40, longitude: -88)
        #expect(throws: Never.self) { try JSONEncoder().encode(LineWatcher(track: Track(name: "", start: line, half: line))) }

        var clock = RunClock(start: Date(timeIntervalSince1970: 1000))
        clock.pause(at: Date(timeIntervalSince1970: 1060))
        #expect(clock.seconds(at: Date(timeIntervalSince1970: 1090)) == 60)
        clock.resume(at: Date(timeIntervalSince1970: 1100))
        #expect(clock.seconds(at: Date(timeIntervalSince1970: 1110)) == 70)
        #expect(clock.date(at: 70) == Date(timeIntervalSince1970: 1110))
        #expect(clock.date(at: 50) == Date(timeIntervalSince1970: 1050))
    }

    @Test func splitsFitTheDistance() {
        func ends(_ meters: Double, split: Double? = nil, units: UnitPreference = .mi) -> [Double] {
            RunStep.makeSplitEnds(of: WorkoutStep(distanceMeters: meters, splitMeters: split), units: units)
        }
        #expect(ends(1200, split: 400) == [400, 800, 1200])
        #expect(ends(1000, split: 400) == [400, 800, 1000])
        #expect(ends(1609, split: 400) == [400, 800, 1200, 1609])
        #expect(ends(200) == [200])
        #expect(ends(5000, units: .km) == [1000, 2000, 3000, 4000, 5000])
        #expect(ends(3 * 1609.344) == [1609.344, 1609.344 * 2, 1609.344 * 3])
        #expect(PaceVerdict(seconds: 47.1, target: 48...48.2) == .onTarget)
        #expect(PaceVerdict(seconds: 46.4, target: 48...48.2) == .tooFast)
        // Shown as 1:38 with a target of 1:36–1:38.
        #expect(PaceVerdict(seconds: 98.4, target: 96...98) == .onTarget)
        #expect(PaceVerdict.secondsOff(101, target: 96...98) == 3)
        #expect(PaceVerdict(seconds: 50, target: 48...48.2) == .tooSlow)
    }

    @Test func mirrorSnapshotDropsUndoHistoryAndPureClockMatchesShown() throws {
        var runner = Runner(plan(intervals))
        runner.run(30, at: 3)
        _ = runner.engine.skipStep(at: 30)
        #expect(runner.engine.canUndoSkip)

        let fullBytes = try JSONEncoder().encode(runner.engine).count
        let mirrored = runner.engine.forMirror()
        let mirroredBytes = try JSONEncoder().encode(mirrored).count
        #expect(mirroredBytes < fullBytes)
        let roundTripped = try JSONDecoder().decode(RunEngine.self, from: JSONEncoder().encode(mirrored))
        #expect(roundTripped.canUndoSkip)

        for probe in [30.0, 30.4, 45.7, 95.2] {
            let shown = runner.engine.shown(at: probe)
            #expect(runner.engine.stepSeconds(at: probe) == shown.stepSeconds)
            #expect(runner.engine.secondsLeft(at: probe) == shown.secondsLeft)
            #expect(runner.engine.timeLeft(at: probe) == shown.timeLeft)
            #expect(runner.engine.stepClock(at: probe) == shown.stepClock)
            #expect(runner.engine.mainClock(at: probe) == shown.mainClock)
        }
    }
}
