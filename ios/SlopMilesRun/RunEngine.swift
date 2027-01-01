import Foundation

/// How a rep or split compares with its target time.
nonisolated enum PaceVerdict: String, Codable, Sendable {
    case tooFast, onTarget, tooSlow

    /// How many whole seconds outside the target it was: below zero is too fast. It goes by the
    /// seconds the watch shows, so 1:38 is never called slow for 1:36–1:38. A 200 m split's range
    /// is often under a second wide, so it always gets a second either side of the middle.
    static func secondsOff(_ seconds: Double, target: ClosedRange<Double>) -> Int {
        let middle = (target.lowerBound + target.upperBound) / 2
        let fast = Int(min(target.lowerBound, middle - 1).rounded())
        let slow = Int(max(target.upperBound, middle + 1).rounded())
        let shown = Int(seconds.rounded())
        return shown < fast ? shown - fast : max(0, shown - slow)
    }

    init(seconds: Double, target: ClosedRange<Double>) {
        let off = Self.secondsOff(seconds, target: target)
        self = off < 0 ? .tooFast : off > 0 ? .tooSlow : .onTarget
    }
}

nonisolated struct RepSplit: Codable, Sendable, Hashable {
    var meters: Double
    var seconds: Double
    var target: ClosedRange<Double>?
    var verdict: PaceVerdict? { target.map { PaceVerdict(seconds: seconds, target: $0) } }
}

/// A point in the run: seconds of running, without pauses, and corrected meters.
nonisolated struct RunMark: Codable, Sendable, Hashable {
    var seconds = 0.0
    var meters = 0.0
}

/// What was run for one step.
nonisolated struct RunStepResult: Codable, Sendable, Hashable {
    var step: RunStep
    var start: RunMark
    var end: RunMark
    var splits: [RepSplit]
    var averageHeartRate: Double?
    var maxHeartRate: Double?
    /// Ended early by the athlete.
    var isCutShort = false

    var seconds: Double { end.seconds - start.seconds }
    var meters: Double { end.meters - start.meters }
    var speed: Double { seconds > 0 ? meters / seconds : 0 }

    /// Against the total time, for a whole rep.
    var verdict: PaceVerdict? {
        guard !isCutShort, case .distance(let goal) = step.goal else { return nil }
        return step.targetSeconds(for: goal).map { PaceVerdict(seconds: seconds, target: $0) }
    }
}

/// Something the athlete should feel or see.
nonisolated enum RunCue: Sendable, Hashable {
    /// 3, 2, 1 before a timed step ends.
    case countdown
    /// The planned warm-up is over, and the athlete says when the first rep starts.
    case warmupOver
    case begin(RunStep.Kind)
    case split(PaceVerdict?)
    /// The last split of a rep, with how the whole rep went.
    case repDone(PaceVerdict?)
    /// Ten seconds until the belt has to change.
    case beltChange
    case optionalOffer
    case optionalChoice(added: Bool)
    case planDone
}

/// Follows a run through its plan. It has no clock, sensors or screen of its own: it's told the
/// running time, distance and heart rate, and says what to show and when to buzz. All of it can be
/// saved, so a run carries on after a crash.
///
/// Distance arrives every few seconds and a bit late, so between readings it's carried forward at
/// the recent speed, and splits are timed from where the readings put them, not from when the
/// watch noticed.
nonisolated struct RunEngine: Codable, Sendable {
    /// An offer to add a rep, open during the last recovery before it.
    struct Offer: Sendable, Hashable {
        var condition: String
        var isAdded: Bool
    }

    private struct Reading: Codable, Sendable {
        var seconds: Double
        var meters: Double
    }

    /// Where the track or course says the runner is: a line passed at this many corrected meters.
    private struct Anchor: Codable, Sendable {
        var meters: Double
        var line: Int
    }

    let plan: RunPlan?
    let units: UnitPreference
    let isTreadmill: Bool
    /// Distance comes from the belt's speed instead of the watch's guess.
    let goesByBelt: Bool

    private(set) var steps: [RunStep]
    private(set) var index = 0
    private(set) var now = RunMark()
    private(set) var stepStart = RunMark()
    private(set) var splits: [RepSplit] = []
    private(set) var results: [RunStepResult] = []
    private(set) var heartRate: Double?

    /// Seconds the athlete added to this recovery.
    private var addedSeconds = 0.0
    private var addedRepeats: [Int: Int] = [:]
    private var heartTotal = 0.0
    private var heartCount = 0
    private var heartMax = 0.0
    private var lastCountdown = 4
    private var hasWarnedOfBelt = false
    private var hasOffered = false
    /// The athlete already moved the end of the rep before this recovery.
    private var hasMovedFinish = false

    private var readings: [Reading] = [Reading(seconds: 0, meters: 0)]
    /// Corrected meters are the measured ones plus this.
    private var correction = 0.0
    private var anchor: Anchor?
    private var lines: MeasuredLines?
    /// On an asymmetric loop course, whether the runner is going in the order its splits were saved.
    private var courseForward: Bool?
    /// The line of the track or course that the runner is standing at or passing.
    var nearLine: Int?

    /// Belt speeds the athlete set by hand, by step row.
    private var beltSpeeds: [String: Double] = [:]
    private var beltMeters = 0.0

    /// The run as it was before the last skip, for as long as the skip can be taken back.
    private var beforeSkip: [RunEngine] = []
    /// Set only on mirrored snapshots sent to the iPhone so `beforeSkip` doesn't double payload size.
    private var mirroredCanUndoSkip: Bool?

    init(
        plan: RunPlan?,
        units: UnitPreference,
        isTreadmill: Bool? = nil,
        track: (track: Track, lane: Int)? = nil,
        course: Course? = nil,
        nearLine: Int? = nil,
        beltSpeeds: [String: Double] = [:]
    ) {
        self.plan = plan
        self.units = units
        self.isTreadmill = isTreadmill ?? plan?.isTreadmill ?? false
        let lines: MeasuredLines? = self.isTreadmill ? nil
            : track.map { .track(halfLap: Track.halfLap(lane: $0.lane)) } ?? course.map { .course($0) }
        var steps = RunStep.steps(for: plan, units: units).map { Self.withSplits($0, at: lines?.course, from: nil) }
        steps[0] = Self.withSplits(steps[0], at: lines?.course, from: nearLine)
        self.steps = steps
        self.lines = lines
        goesByBelt = self.isTreadmill
        self.beltSpeeds = beltSpeeds
        self.nearLine = nearLine
        if let nearLine, steps[0].kind == .work, lines != nil { anchor = Anchor(meters: 0, line: nearLine) }
    }

    /// On a course, a rep's splits are at the marks it passes, not every so many meters.
    private static func withSplits(_ step: RunStep, at course: Course?, from mark: Int?, forward: Bool? = nil) -> RunStep {
        guard let course, step.kind == .work, case .distance(let meters) = step.goal,
              let ends = course.splitEnds(of: meters, from: mark, forward: forward)
                ?? (forward == nil ? nil : course.splitEnds(of: meters, from: mark)),
              // A long one without marks on the way still has its miles or kilometers.
              ends.count > 1 || meters <= WorkoutStep.longStepMeters else { return step }
        var step = step
        step.splitEnds = ends
        return step
    }

    // MARK: What to show

    var step: RunStep { steps[index] }
    /// A cooldown is as long as it would be if this step ended on time.
    var nextStep: RunStep? {
        guard steps.indices.contains(index + 1) else { return nil }
        return fillingTheDay(steps[index + 1], from: now.seconds + max(0, timeLeft ?? 0))
    }
    private var hasNextStep: Bool { steps.indices.contains(index + 1) }
    var isPlanDone: Bool { step.kind == .extra }
    var isOnTrack: Bool { lines != nil }
    /// Once around the track, in the lane picked on a saved one. Nil when the run isn't on a track.
    var lapMeters: Double? {
        switch lines {
        case .track(let halfLap): halfLap * 2
        case .course: nil
        case nil: plan?.isTrack == true && !isTreadmill ? 400 : nil
        }
    }

    var stepSeconds: Double { max(0, now.seconds - stepStart.seconds) }
    var stepMeters: Double { max(0, now.meters - stepStart.meters) }

    /// What's left of a timed step.
    var secondsLeft: Double? {
        guard case .time(let goal) = step.goal else { return nil }
        return max(0, goal + addedSeconds - stepSeconds)
    }

    /// What's left of a distance step.
    var metersLeft: Double? {
        guard case .distance(let goal) = step.goal else { return nil }
        return max(0, goal - stepMeters)
    }

    /// How long the split being run is.
    var splitMeters: Double? {
        guard splits.count < step.splitEnds.count else { return nil }
        return step.splitEnds[splits.count] - (splits.isEmpty ? 0 : step.splitEnds[splits.count - 1])
    }

    /// The rep as it was at its last split. Nil at the first one, where it's the same as that split.
    var splitTotal: RepSplit? {
        guard splits.count > 1 else { return nil }
        let meters = splits.reduce(0) { $0 + $1.meters }
        return RepSplit(meters: meters, seconds: splits.reduce(0) { $0 + $1.seconds }, target: step.targetSeconds(for: meters))
    }

    var reps: [RunStepResult] { results.filter { $0.step.kind == .work } }
    var hasReps: Bool { results.contains { $0.step.kind == .work } }

    /// The rep before this recovery, which stays up for all of it.
    var lastRep: RunStepResult? { results.last { $0.step.kind == .work } }

    /// Over the whole run, weighted by how long each step was.
    var averageHeartRate: Double? {
        let known = results.filter { $0.averageHeartRate != nil && $0.seconds > 0 }
        let seconds = known.reduce(0) { $0 + $1.seconds }
        return seconds > 0 ? known.reduce(0) { $0 + ($1.averageHeartRate ?? 0) * $1.seconds } / seconds : nil
    }

    /// Every required rep was run, and the plan offered more than the athlete added.
    var leftOutOptionalRep: Bool {
        !steps[index...].contains { $0.kind == .work && !$0.isOptional }
            && (plan?.optionalRepeats ?? 0) > addedRepeats.values.reduce(0, +)
    }

    /// The belt's settings change in the next ten seconds.
    var beltChange: RunStep? {
        guard isTreadmill, !waitsAtEnd, let left = secondsLeft, left <= 10, let next = nextStep, changesBelt(to: next) else { return nil }
        return next
    }

    /// What the belt is set to now, by the plan or by hand.
    var beltSpeed: Double? { beltSpeed(for: step) }
    /// Whatever has neither, such as running on after the plan, leaves the belt as it was.
    func beltSpeed(for step: RunStep) -> Double? {
        guard goesByBelt else { return beltSpeeds[step.row] ?? step.targetSpeed }
        let place = steps[index...].firstIndex { $0.row == step.row } ?? index
        return steps[...place].reversed().lazy.compactMap { beltSpeeds[$0.row] ?? $0.targetSpeed }.first
            ?? Self.defaultBelt(for: step.kind, units: units)
    }

    /// In meters per second.
    static let beltRange = 0.3...9.0

    /// 6 mph or 10 km/h, and 4 mph or 6.5 km/h for a rest, to change before the run.
    static func defaultBelt(for kind: RunStep.Kind, units: UnitPreference) -> Double {
        (kind == .recovery ? units == .mi ? 4 : 6.5 : units == .mi ? 6 : 10) * UnitFormatter(units: units).speedUnitMps
    }

    /// The steps of a treadmill run that don't say what to set the belt to, each once. The athlete does before it starts.
    static func stepsWithoutBelt(_ plan: RunPlan?, units: UnitPreference) -> [RunStep] {
        var rows: Set<String> = []
        return RunStep.steps(for: plan, units: units).filter { $0.targetSpeed == nil && rows.insert($0.row).inserted }
    }

    /// How the step should feel. The plan's own wording is about the hard part (or the whole of a steady
    /// run), so it's never shown for a warm-up, rest or cooldown, where it would give the wrong speed.
    var cue: String? {
        step.target.cue ?? (step.kind == .work || step.kind == .steady ? plan?.paceCue : nil)
    }

    var canUndoSkip: Bool { !beforeSkip.isEmpty || mirroredCanUndoSkip == true }

    /// A lighter snapshot for mirroring to iPhone: drops the full duplicate undo snapshot while
    /// preserving `canUndoSkip`, since undo always runs on the watch.
    func forMirror() -> RunEngine {
        guard !beforeSkip.isEmpty else { return self }
        var copy = self
        copy.mirroredCanUndoSkip = true
        copy.beforeSkip = []
        return copy
    }

    /// The time that matters most in this step.
    enum MainClock: Sendable, Hashable {
        /// Counts down, and up again below zero once the step takes longer than planned.
        case left(Double)
        case step(Double)
        case run(Double)

        /// It counted down to zero, and up again since.
        var isOvertime: Bool { if case .left(let left) = self { left <= -0.1 } else { false } }
    }

    /// The run for a clock that shows tenths, between two ticks. Only its time has moved on.
    func shown(at seconds: Double) -> RunEngine {
        var shown = self
        shown.now.seconds = max(now.seconds, seconds)
        return shown
    }

    /// Pure-math clock helpers so 10 Hz clock views don't copy the whole `RunEngine` struct.
    func stepSeconds(at seconds: Double) -> Double {
        max(0, max(now.seconds, seconds) - stepStart.seconds)
    }

    func secondsLeft(at seconds: Double) -> Double? {
        guard case .time(let goal) = step.goal else { return nil }
        return max(0, goal + addedSeconds - stepSeconds(at: seconds))
    }

    func timeLeft(at seconds: Double) -> Double? {
        let elapsed = stepSeconds(at: seconds)
        if waitsAtEnd, case .time(let goal) = step.goal { return goal - elapsed }
        if step.kind == .recovery, secondsLeft(at: seconds) == nil {
            return step.target.targetTotal.map { $0.upperBound - elapsed }
        }
        return secondsLeft(at: seconds)
    }

    func stepClock(at seconds: Double) -> MainClock {
        timeLeft(at: seconds).map { .left($0) } ?? .step(stepSeconds(at: seconds))
    }

    func mainClock(at seconds: Double) -> MainClock {
        let shown = max(now.seconds, seconds)
        if !isTreadmill {
            if step.kind == .steady || isPlanDone { return .run(shown) }
            if step.kind == .work, metersLeft != nil { return .step(stepSeconds(at: shown)) }
        }
        if let left = timeLeft(at: shown) { return .left(left) }
        return isTreadmill && !endsByButton ? .run(shown) : .step(stepSeconds(at: shown))
    }

    /// What's left of this step, or how long it has taken when no time was planned.
    var stepClock: MainClock { stepClock(at: now.seconds) }

    var mainClock: MainClock { mainClock(at: now.seconds) }

    var offer: Offer? {
        guard step.kind == .recovery, let block = step.block, let iteration = step.iteration,
              let planned = plan?.structure?.blocks[block], let optional = planned.optional,
              // The last step of its time through the block.
              step.row == "\(block).\(planned.steps.count - 1)" else { return nil }
        let added = addedRepeats[block] ?? 0
        let isAdded = nextStep?.block == block && nextStep?.isOptional == true
        guard isAdded || (iteration == planned.repeat + added - 1 && added < optional.repeat) else { return nil }
        return Offer(condition: optional.condition, isAdded: isAdded)
    }

    /// The buttons answer the offer now. Just after a rep they still move its end, so it waits.
    var isOfferOpen: Bool { offer != nil && !canMoveFinish }

    /// The split button can set the distance right here. Long steps with mile or km splits go by
    /// the watch alone: nobody stands at those lines.
    var takesSplits: Bool { takesSplits(step) }
    private func takesSplits(_ step: RunStep) -> Bool { !isTreadmill && step.isRepByDistance }

    /// A rest that ends at a line, like the second half of 200 on, 200 off, and not after a time.
    var restsByDistance: Bool {
        guard !isTreadmill, step.kind == .recovery, case .distance = step.goal else { return false }
        return true
    }

    /// What's left of the time planned for this step. Below zero once a warm-up, which ends when
    /// the athlete says so, or a rest by distance, which ends at its line, takes longer. Nil when no
    /// time was planned.
    var timeLeft: Double? {
        if waitsAtEnd, case .time(let goal) = step.goal { return goal - stepSeconds }
        if step.kind == .recovery, secondsLeft == nil { return step.target.targetTotal.map { $0.upperBound - stepSeconds } }
        return secondsLeft
    }

    /// A warm-up never starts the first rep by itself: the athlete may still be stretching, or on
    /// the way to the line.
    private var waitsAtEnd: Bool { step.kind == .warmup && hasNextStep }

    /// The warm-up went as long as planned, and waits for the athlete.
    var isWarmupOver: Bool {
        guard waitsAtEnd else { return false }
        return switch step.goal {
        case .time(let goal): stepSeconds >= goal
        case .distance(let goal): stepMeters >= goal
        case .open: false
        }
    }

    /// The split button goes on to the next step now.
    var endsByButton: Bool { hasNextStep && (step.goal == .open || isWarmupOver) }

    /// The rep was called done a moment ago, and the button can still say when it really was. Once,
    /// and for less of a short rest.
    private var canMoveFinish: Bool {
        guard !hasMovedFinish, step.kind != .work, let last = results.last,
              !last.isCutShort, takesSplits(last.step) else { return false }
        if case .time(let goal) = step.goal { return stepSeconds < min(10, goal / 3) }
        return stepSeconds < 10
    }

    /// Enough of the plan was run to call it done. A race day's warm-up and cooldown are as long as the athlete
    /// makes them, so the race comes next however short the warm-up was.
    var countsAsDone: Bool {
        guard let plan else { return false }
        if plan.racePart == .warmup || plan.racePart == .cooldown { return true }
        if plan.minutes > 0 { return now.seconds >= plan.minutes * 60 / 2 }
        return now.meters >= plan.meters / 2
    }

    /// Where in the rep the next split is, and when the rep should be there.
    var nextSplit: (meters: Double, target: ClosedRange<Double>)? {
        guard splits.count < step.splitEnds.count else { return nil }
        let meters = step.splitEnds[splits.count]
        return step.targetSeconds(for: meters).map { (meters, $0) }
    }

    // MARK: Readings

    /// The whole run's measured distance, as of `seconds`.
    mutating func addDistance(total meters: Double, at seconds: Double) {
        guard let last = readings.last, seconds > last.seconds, meters >= last.meters else { return }
        readings.append(Reading(seconds: seconds, meters: meters))
        // Keep one reading from before the window, to time a split that falls between.
        while readings.count > 2, readings[1].seconds < seconds - 30 { readings.removeFirst() }
    }

    mutating func addHeartRate(_ beatsPerMinute: Double) {
        heartRate = beatsPerMinute
        heartTotal += beatsPerMinute
        heartCount += 1
        heartMax = max(heartMax, beatsPerMinute)
    }

    /// Moves the run on to `seconds`, through as many splits and steps as that takes.
    mutating func tick(at seconds: Double) -> [RunCue] {
        var cues: [RunCue] = []
        // A step can't end more than once a pass, and a plan has at most a few hundred steps.
        for _ in 0..<500 {
            if goesByBelt, case .time(let goal) = step.goal {
                let end = stepStart.seconds + goal + addedSeconds
                if seconds >= end {
                    advance(to: end)
                    if let moved = passNextBoundary() { cues += moved; continue }
                }
            }
            advance(to: seconds)
            guard let moved = passNextBoundary() else { break }
            cues += moved
        }
        return cues + warnings()
    }

    private mutating func advance(to seconds: Double) {
        let previous = now
        now.seconds = max(now.seconds, seconds)
        if goesByBelt, let speed = beltSpeed {
            beltMeters += speed * (now.seconds - previous.seconds)
            now.meters = beltMeters
        } else {
            now.meters = max(previous.meters, measured(at: now.seconds) + correction)
        }
    }

    /// Recent speed, over the last ten seconds or so of readings.
    private var recentSpeed: Double {
        guard let last = readings.last, last.meters > 0 else { return 0 }
        let first = readings.last { $0.seconds <= last.seconds - 8 } ?? readings[0]
        let seconds = last.seconds - first.seconds
        return seconds > 0 ? (last.meters - first.meters) / seconds : 0
    }

    /// Measured meters at a time: between readings, or carried on from the last for a few seconds.
    private func measured(at seconds: Double) -> Double {
        guard let last = readings.last else { return 0 }
        if seconds >= last.seconds { return last.meters + recentSpeed * min(seconds - last.seconds, 5) }
        guard let after = readings.firstIndex(where: { $0.seconds > seconds }), after > 0 else { return readings[0].meters }
        let (a, b) = (readings[after - 1], readings[after])
        return a.meters + (b.meters - a.meters) * (seconds - a.seconds) / (b.seconds - a.seconds)
    }

    /// When the run reached a corrected distance, the other way around.
    private func time(atMeters meters: Double) -> Double {
        let target = meters - correction
        guard let last = readings.last else { return now.seconds }
        if target > last.meters {
            let speed = recentSpeed
            return speed > 0 ? last.seconds + (target - last.meters) / speed : now.seconds
        }
        guard let after = readings.firstIndex(where: { $0.meters >= target }), after > 0 else { return readings[0].seconds }
        let (a, b) = (readings[after - 1], readings[after])
        return b.meters > a.meters ? a.seconds + (b.seconds - a.seconds) * (target - a.meters) / (b.meters - a.meters) : b.seconds
    }

    // MARK: Moving through the plan

    /// Ends the next split or step if the run is past it. Nil when it isn't.
    private mutating func passNextBoundary() -> [RunCue]? {
        if waitsAtEnd { return nil }
        switch step.goal {
        case .open:
            return nil
        case .time(let goal):
            let end = stepStart.seconds + goal + addedSeconds
            guard now.seconds >= end else { return nil }
            return endStep(at: RunMark(seconds: end, meters: goesByBelt ? now.meters : meters(at: end)))
        case .distance(let goal):
            let ends = step.splitEnds.isEmpty ? [goal] : step.splitEnds
            guard splits.count < ends.count else { return nil }
            let boundary = stepStart.meters + ends[splits.count]
            guard now.meters >= boundary + waitForLine(at: boundary) else { return nil }
            // On an asymmetric loop run in reverse, no forward mark appears at the forward split.
            // Switch to reverse splits before firing a phantom forward split.
            if splits.isEmpty, step.kind == .work, courseForward == nil,
               let course = lines?.course, course.isLoop, let anchor,
               let reverseEnds = course.splitEnds(of: goal, from: anchor.line, forward: false),
               reverseEnds != ends, let reverseFirst = reverseEnds.first, reverseFirst > ends[0] + Course.tolerance {
                courseForward = false
                steps[index].splitEnds = reverseEnds
                return nil
            }
            let earliest = stepStart.seconds + splits.reduce(0) { $0 + $1.seconds }
            let seconds = min(max(time(atMeters: boundary), earliest), now.seconds)
            return endSplit(at: RunMark(seconds: seconds, meters: boundary))
        }
    }

    private func meters(at seconds: Double) -> Double {
        min(now.meters, max(stepStart.meters, measured(at: seconds) + correction))
    }

    /// On a track or course, a split that ends at a line waits a little for the runner to get there, since
    /// the line is right and the distance only close.
    private func waitForLine(at boundary: Double) -> Double {
        guard let anchor, let lines else { return 0 }
        let gap = boundary - anchor.meters
        // The further the last line, the more the watch can be ahead of the runner by now.
        return lines.hasLine(from: anchor.line, after: gap) ? min(45, max(20, 0.06 * gap)) : 0
    }

    private mutating func endSplit(at mark: RunMark, byButton: Bool = false) -> [RunCue] {
        let earlier = splits.reduce(0) { $0 + $1.seconds }
        if !step.splitEnds.isEmpty, let meters = splitMeters {
            splits.append(RepSplit(
                meters: meters,
                seconds: mark.seconds - stepStart.seconds - earlier,
                target: step.targetSeconds(for: meters)
            ))
            if splits.count < step.splitEnds.count { return [.split(splits.last?.verdict)] }
        }
        return endStep(at: mark, byButton: byButton)
    }

    private mutating func endStep(at mark: RunMark, cutShort: Bool = false, byButton: Bool = false) -> [RunCue] {
        let result = finishedStep(at: mark, cutShort: cutShort)
        results.append(result)
        stepStart = mark
        splits = []
        addedSeconds = 0
        (heartTotal, heartCount, heartMax) = (0, 0, 0)
        lastCountdown = 4
        hasWarnedOfBelt = false
        (hasOffered, hasMovedFinish) = (false, byButton)
        if !cutShort {
            beforeSkip = []
            mirroredCanUndoSkip = nil
        }

        var cues: [RunCue] = []
        if result.step.kind == .work, case .distance = result.step.goal { cues.append(.repDone(result.verdict)) }
        guard index + 1 < steps.count else {
            // Keep the belt where it was.
            var target = step.target
            (target.durationSeconds, target.distanceMeters) = (nil, nil)
            steps.append(RunStep(kind: .extra, target: target, row: step.row))
            index = steps.count - 1
            return cues + [.planDone]
        }
        index += 1
        steps[index] = fillingTheDay(step, from: mark.seconds)
        // Reps on a track or course start at a line, whatever the distance said on the way there.
        // After a rest by distance the runner stayed on the track and may have just crossed or
        // marked the line, so keep an existing anchor even if the post-crossing fix is >15 m out.
        if step.kind == .work {
            if case .distance = result.step.goal, result.step.kind == .recovery {
                if anchor == nil, let nearLine, lines != nil { anchor = Anchor(meters: mark.meters, line: nearLine) }
            } else {
                anchor = lines == nil ? nil : nearLine.map { Anchor(meters: mark.meters, line: $0) }
            }
            steps[index] = Self.withSplits(step, at: lines?.course, from: anchor?.line ?? nearLine, forward: courseForward)
        }
        cues.append(.begin(step.kind))
        return cues
    }

    /// A cooldown lasts for what's left of the day's planned minutes, however long the rest of the
    /// run took. With less than a minute left it has no end, and is the athlete's to stop.
    private func fillingTheDay(_ step: RunStep, from seconds: Double) -> RunStep {
        guard step.kind == .cooldown, let minutes = plan?.minutes, minutes > 0 else { return step }
        let left = minutes * 60 - seconds
        var step = step
        step.target.distanceMeters = nil
        step.target.durationSeconds = left >= 60 ? left : nil
        return step
    }

    private func finishedStep(at mark: RunMark, cutShort: Bool) -> RunStepResult {
        RunStepResult(
            step: step,
            start: stepStart,
            end: mark,
            splits: splits,
            averageHeartRate: heartCount > 0 ? heartTotal / Double(heartCount) : nil,
            maxHeartRate: heartCount > 0 ? heartMax : nil,
            isCutShort: cutShort
        )
    }

    private mutating func warnings() -> [RunCue] {
        var cues: [RunCue] = []
        if !hasOffered, isOfferOpen, offer?.isAdded == false {
            hasOffered = true
            cues.append(.optionalOffer)
        }
        if waitsAtEnd {
            guard isWarmupOver, lastCountdown > 0 else { return cues }
            lastCountdown = 0
            return cues + [.warmupOver]
        }
        if restsByDistance, let left = metersLeft, recentSpeed > 0 { cues += countdown(left / recentSpeed) }
        guard let left = secondsLeft, case .time(let goal) = step.goal, step.kind != .steady || isTreadmill else { return cues }
        if !hasWarnedOfBelt, goal >= 20, beltChange != nil {
            hasWarnedOfBelt = true
            cues.append(.beltChange)
        }
        return cues + countdown(left)
    }

    private mutating func countdown(_ left: Double) -> [RunCue] {
        let whole = Int(left.rounded(.up))
        guard (1...3).contains(whole), whole < lastCountdown else { return [] }
        lastCountdown = whole
        return [.countdown]
    }

    private func changesBelt(to next: RunStep) -> Bool {
        beltSpeed(for: next) != beltSpeed || next.target.inclinePercent != step.target.inclinePercent
    }

    // MARK: The track or course

    /// The runner got to a track after starting somewhere else. Its lines count from here on.
    mutating func joinTrack(lane: Int) {
        guard !isTreadmill, lines == nil else { return }
        lines = .track(halfLap: Track.halfLap(lane: lane))
    }

    /// A line of the saved track or course was passed at this time. Distance is set right by it: how
    /// far it is from the last one is known. On a track that's a whole number of half laps.
    mutating func passLine(at seconds: Double, line: Int = 0) -> [RunCue] {
        guard let lines else { return [] }
        advance(to: seconds)
        let here = measured(at: seconds) + correction
        if step.kind == .work, restartStep(at: seconds, within: 15, line: line) { return [] }
        guard let anchor, let gap = lines.distance(from: anchor.line, to: line, near: here - anchor.meters) else {
            anchor = Anchor(meters: here, line: line)
            return []
        }
        // Still about at the line that the rep ended on.
        if restsByDistance, gap == 0 { return [] }
        // Too far off to be the same lap: the runner left the track and came back.
        guard gap > 0, abs(anchor.meters + gap - here) <= min(45, max(12, 0.12 * gap)) else {
            self.anchor = Anchor(meters: here, line: line)
            return []
        }
        if let course = lines.course, course.isLoop, anchor.line != line,
           let fwd = course.distance(from: anchor.line, to: line, near: here - anchor.meters, forward: true),
           let rev = course.distance(from: anchor.line, to: line, near: here - anchor.meters, forward: false),
           abs(fwd - rev) > 2 {
            let forward = abs(fwd - (here - anchor.meters)) < abs(rev - (here - anchor.meters))
            if courseForward != forward {
                courseForward = forward
                if splits.isEmpty, step.kind == .work {
                    steps[index] = Self.withSplits(step, at: course, from: anchor.line, forward: forward)
                }
            }
        }
        setMeters(anchor.meters + gap, at: seconds, line: line)
        return tick(at: now.seconds)
    }

    /// Makes the corrected distance at `seconds` be `meters`.
    private mutating func setMeters(_ meters: Double, at seconds: Double, line: Int? = nil) {
        correction = meters - measured(at: seconds)
        now.meters = max(meters, measured(at: now.seconds) + correction)
        setAnchor(at: meters, line: line)
    }

    /// The runner is at a line: the one given, the one they're next to, or the one that's as far from
    /// the last as they've gone. Without knowing which, don't fabricate a line anchor.
    private mutating func setAnchor(at meters: Double, line: Int?) {
        guard let lines else { return }
        let known = line ?? nearLine ?? anchor.flatMap { lines.line(from: $0.line, after: meters - $0.meters) }
        anchor = known.map { Anchor(meters: meters, line: $0) }
    }

    // MARK: The athlete

    /// The split button: "I'm at the line now." It puts a split that's close by there, even one that
    /// was called a moment ago. On a step without an end, or a warm-up that's over, it ends it. No cues means that there was
    /// nothing for it to do, and nothing changed.
    mutating func pressSplit(at seconds: Double) -> [RunCue] {
        advance(to: seconds)
        if endsByButton { return endStep(at: now) }
        if case .open = step.goal { return [] }
        // The rep was called done a little early or late.
        if canMoveFinish, let last = results.indices.last {
            hasMovedFinish = true
            startStep(at: RunMark(seconds: now.seconds, meters: stepStart.meters))
            setMeters(stepStart.meters, at: now.seconds)
            return [.repDone(results[last].verdict)]
        }
        // At the line where the next rep starts. An offer still open comes first.
        if restsByDistance, offer?.isAdded != false, case .distance(let goal) = step.goal,
           goal - stepMeters <= Self.splitReach(goal) {
            let end = stepStart.meters + goal
            setMeters(end, at: now.seconds)
            return endStep(at: RunMark(seconds: now.seconds, meters: end))
        }
        if let offer {
            let wanted = !offer.isAdded
            setOptionalRep(wanted)
            return [.optionalChoice(added: wanted)]
        }
        guard takesSplits else { return [] }
        if restartStep(at: now.seconds, within: 15) { return [.begin(.work)] }

        let ends = step.splitEnds
        // Further from a line than the watch could be wrong, it isn't about a split.
        guard let nearest = ends.indices.min(by: { abs(ends[$0] - stepMeters) < abs(ends[$1] - stepMeters) }),
              abs(ends[nearest] - stepMeters) <= Self.splitReach(ends[nearest] - (nearest == 0 ? 0 : ends[nearest - 1]))
        else { return [] }
        if nearest < splits.count {
            // Called already. Only the last one can still be moved.
            guard nearest == splits.count - 1 else { return [] }
            let earlier = splits.dropLast().reduce(0) { $0 + $1.seconds }
            splits[nearest].seconds = stepSeconds - earlier
            setMeters(stepStart.meters + ends[nearest], at: now.seconds)
            return [.split(splits[nearest].verdict)]
        }
        guard nearest == splits.count else { return [] }
        setMeters(stepStart.meters + ends[nearest], at: now.seconds)
        return endSplit(at: RunMark(seconds: now.seconds, meters: stepStart.meters + ends[nearest]), byButton: true)
    }

    /// How far from its line a split of this length can be marked.
    private static func splitReach(_ meters: Double) -> Double { min(50, max(20, meters * 0.15)) }

    /// Starts a rep again from a line passed just after its clock started. False when it's too late.
    private mutating func restartStep(at seconds: Double, within limit: Double, line: Int? = nil) -> Bool {
        let meters = max(stepStart.meters, measured(at: seconds) + correction)
        guard case .distance = step.goal, splits.isEmpty, seconds >= stepStart.seconds,
              seconds - stepStart.seconds < limit, meters - stepStart.meters < 40 else { return false }
        if let line, let anchor, anchor.line != line { return false }
        startStep(at: RunMark(seconds: seconds, meters: meters))
        setAnchor(at: meters, line: line)
        steps[index] = Self.withSplits(step, at: lines?.course, from: anchor?.line ?? line ?? nearLine, forward: courseForward)
        return true
    }

    /// Moves the start of this step, and with it the end of the one before.
    private mutating func startStep(at mark: RunMark) {
        if let last = results.indices.last {
            if let split = results[last].splits.indices.last {
                results[last].splits[split].seconds += mark.seconds - stepStart.seconds
            }
            results[last].end = mark
        }
        stepStart = mark
    }

    /// Goes on to the next step now.
    mutating func skipStep(at seconds: Double) -> [RunCue] {
        advance(to: seconds)
        guard hasNextStep else { return [] }
        var before = self
        before.beforeSkip = []
        let cues = endStep(at: now, cutShort: true)
        beforeSkip = [before]
        return cues
    }

    /// Takes the last skip back, as if the step had gone on all along.
    mutating func undoSkip(at seconds: Double) -> [RunCue] {
        guard var before = beforeSkip.first else { return [] }
        advance(to: seconds)
        before.now = now
        before.readings = readings
        before.correction = correction
        before.anchor = anchor
        before.lines = lines
        before.heartRate = heartRate
        before.heartTotal += heartTotal
        before.heartCount += heartCount
        before.heartMax = max(before.heartMax, heartMax)
        before.nearLine = nearLine
        before.beltMeters = beltMeters
        self = before
        return tick(at: seconds)
    }

    mutating func addRest(_ seconds: Double) {
        guard step.kind == .recovery, case .time = step.goal else { return }
        addedSeconds += seconds
        lastCountdown = 4
        hasWarnedOfBelt = false
    }

    /// Adds the optional rep on offer, or takes it out again, until the recovery ends.
    mutating func setOptionalRep(_ isWanted: Bool) {
        guard let offer, offer.isAdded != isWanted, let block = step.block,
              let planned = plan?.structure?.blocks[block] else { return }
        let added = addedRepeats[block] ?? 0
        if isWanted {
            steps.insert(
                contentsOf: RunStep.steps(of: planned, index: block, iteration: planned.repeat + added, units: units)
                    .map { Self.withSplits($0, at: lines?.course, from: nil) },
                at: index + 1
            )
            addedRepeats[block] = added + 1
        } else {
            steps.removeSubrange(index + 1...index + planned.steps.count)
            addedRepeats[block] = added - 1
        }
    }

    /// Sets the belt by hand, for this step and its repeats, when it isn't at the planned speed or there is none.
    mutating func setBeltSpeed(_ speed: Double) {
        guard goesByBelt, Self.beltRange.contains(speed) else { return }
        beltSpeeds[step.row] = speed
    }

    /// Closes the step being run, for the summary. Running on after the cooldown is more of the cooldown.
    mutating func finish(at seconds: Double) {
        _ = tick(at: seconds)
        if isPlanDone, let last = results.indices.last, results[last].step.kind == .cooldown {
            let more = finishedStep(at: now, cutShort: false)
            let cooldown = results[last]
            let parts = [cooldown, more].filter { $0.averageHeartRate != nil && $0.seconds > 0 }
            if !parts.isEmpty {
                results[last].averageHeartRate = parts.reduce(0) { $0 + ($1.averageHeartRate ?? 0) * $1.seconds }
                    / parts.reduce(0) { $0 + $1.seconds }
            }
            results[last].maxHeartRate = [cooldown.maxHeartRate, more.maxHeartRate].compactMap(\.self).max()
            results[last].end = now
            stepStart = now
            return
        }
        guard stepSeconds >= 5 else { return }
        results.append(finishedStep(at: now, cutShort: step.goal != .open))
        stepStart = now
        splits = []
    }
}
