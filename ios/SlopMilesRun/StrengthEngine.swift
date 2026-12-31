import Foundation

/// What was done for one step.
nonisolated struct StrengthResult: Codable, Sendable, Hashable {
    var part: StrengthPart
    /// Seconds of the workout, without pauses.
    var start: Double
    var end: Double
    /// Skipped, or still going on when the workout ended.
    var isCutShort = false
}

/// Follows a strength workout through its plan, like `RunEngine` does a run: it's told the time and
/// heart rate, and says what to show and when to buzz. The athlete ends sets by reps; holds and
/// rests end by themselves.
nonisolated struct StrengthEngine: Codable, Sendable {
    /// How long a press is ignored after a rest starts: a double press would end the rest too.
    private static let restGuard = 3.0

    let plan: StrengthPlan?
    private(set) var parts: [StrengthPart]
    private(set) var index = 0
    /// The workout's time, without pauses.
    private(set) var seconds = 0.0
    private(set) var stepStart = 0.0
    private(set) var results: [StrengthResult] = []
    private(set) var heartRate: Double?

    /// Seconds the athlete added to this rest.
    private var addedSeconds = 0.0
    private var heartTotal = 0.0
    private var heartCount = 0
    private var lastCountdown = 4
    /// The workout before the athlete last ended or skipped a step, for as long as that can be taken back.
    private var before: [StrengthEngine] = []
    /// Set only on mirrored snapshots sent to the iPhone so `before` doesn't double payload size.
    private var mirroredCanGoBack: Bool?

    init(plan: StrengthPlan?) {
        self.plan = plan
        parts = StrengthPart.parts(of: plan?.structure)
    }

    // MARK: What to show

    var part: StrengthPart { parts[index] }
    var nextPart: StrengthPart? { parts.indices.contains(index + 1) ? parts[index + 1] : nil }
    /// What's worth getting ready for: the next step that isn't a rest.
    var nextExercise: StrengthPart? { parts[(index + 1)...].first { $0.kind != .recovery } }
    var isPlanDone: Bool { part.kind == .extra }
    var stepSeconds: Double { max(0, seconds - stepStart) }

    /// What's left of a hold, rest, warm-up or cooldown. Below zero once a warm-up, which ends when
    /// the athlete says so, takes longer. Nil when no time was planned.
    var timeLeft: Double? {
        part.seconds.map {
            let left = $0 + addedSeconds - stepSeconds
            return waitsAtEnd ? left : max(0, left)
        }
    }

    /// The workout for a clock that shows tenths, between two ticks. Only its time has moved on.
    func shown(at seconds: Double) -> StrengthEngine {
        var shown = self
        shown.seconds = max(self.seconds, seconds)
        return shown
    }

    /// Pure-math clock helpers so 10 Hz clock views don't copy the whole `StrengthEngine` struct.
    func stepSeconds(at seconds: Double) -> Double {
        max(0, max(self.seconds, seconds) - stepStart)
    }

    func timeLeft(at seconds: Double) -> Double? {
        let elapsed = stepSeconds(at: seconds)
        return part.seconds.map {
            let left = $0 + addedSeconds - elapsed
            return waitsAtEnd ? left : max(0, left)
        }
    }

    func mainClock(at seconds: Double) -> RunEngine.MainClock {
        let shown = max(self.seconds, seconds)
        if let left = timeLeft(at: shown) { return .left(left) }
        return part.kind == .steady || isPlanDone ? .run(shown) : .step(stepSeconds(at: shown))
    }

    var mainClock: RunEngine.MainClock { mainClock(at: seconds) }

    /// A warm-up never starts the first set by itself: the athlete may still be setting up.
    private var waitsAtEnd: Bool { part.kind == .warmup && nextPart != nil }
    var isWarmupOver: Bool { waitsAtEnd && (timeLeft ?? 1) <= 0 }

    /// The button goes on to the next step now: after a set by reps, or to cut a rest short.
    var endsByButton: Bool {
        switch part.kind {
        case .steady, .extra: false
        case .recovery: !isRestJustStarted
        default: part.seconds == nil || isWarmupOver
        }
    }

    /// Nothing moves on until the athlete says so, unlike a rest, which they can only cut short.
    var waitsForAthlete: Bool { endsByButton && (part.kind != .recovery || part.seconds == nil) }
    /// In a rest, or after the warm-up, when the next set matters more than this step.
    var isBetweenSets: Bool { part.kind == .recovery || isWarmupOver }
    var isRestJustStarted: Bool { part.kind == .recovery && stepSeconds < Self.restGuard }

    var canGoBack: Bool { !before.isEmpty || mirroredCanGoBack == true }

    /// A lighter snapshot for mirroring to iPhone: drops the full duplicate undo snapshot while
    /// preserving `canGoBack`, since undo always runs on the watch.
    func forMirror() -> StrengthEngine {
        guard !before.isEmpty else { return self }
        var copy = self
        copy.mirroredCanGoBack = true
        copy.before = []
        return copy
    }
    var canAddRest: Bool { part.kind == .recovery && part.seconds != nil }

    /// An exercise with how many of its sets are done.
    struct Exercise: Sendable, Hashable {
        var part: StrengthPart
        var done: Int
        var count: Int
    }

    /// Every exercise of the plan, in order.
    var exercises: [Exercise] {
        var exercises: [Exercise] = []
        var indexByRow: [String: Int] = [:]
        for part in parts where part.kind == .work {
            if let index = indexByRow[part.row] {
                exercises[index].count += 1
            } else {
                indexByRow[part.row] = exercises.count
                exercises.append(Exercise(part: part, done: 0, count: 1))
            }
        }
        for result in results where !result.isCutShort {
            if let index = indexByRow[result.part.row] { exercises[index].done += 1 }
        }
        return exercises
    }

    var setCount: Int { parts.count { $0.kind == .work } }
    var setsDone: Int { results.count { $0.part.kind == .work && !$0.isCutShort } }

    /// Enough of the plan was done to call it done.
    var countsAsDone: Bool { setCount > 0 && setsDone * 2 >= setCount }

    var averageHeartRate: Double? { heartCount > 0 ? heartTotal / Double(heartCount) : nil }

    // MARK: Moving through the plan

    mutating func addHeartRate(_ beatsPerMinute: Double) {
        heartRate = beatsPerMinute
        heartTotal += beatsPerMinute
        heartCount += 1
    }

    /// Moves the workout on to `seconds`, through as many timed steps as that takes.
    mutating func tick(at seconds: Double) -> [RunCue] {
        self.seconds = max(self.seconds, seconds)
        var cues: [RunCue] = []
        while !waitsAtEnd, let goal = part.seconds, self.seconds >= stepStart + goal + addedSeconds {
            cues += endStep(at: stepStart + goal + addedSeconds)
            // The step ended by itself, so there's nothing of the athlete's to take back.
            before = []
            mirroredCanGoBack = nil
        }
        return cues + warnings()
    }

    private mutating func endStep(at end: Double, cutShort: Bool = false) -> [RunCue] {
        results.append(StrengthResult(part: part, start: stepStart, end: end, isCutShort: cutShort))
        stepStart = end
        addedSeconds = 0
        lastCountdown = 4
        guard nextPart != nil else {
            parts.append(StrengthPart(kind: .extra, target: StrengthStep(), row: "extra"))
            index += 1
            return [.planDone]
        }
        index += 1
        return [.begin(part.kind)]
    }

    private mutating func warnings() -> [RunCue] {
        if waitsAtEnd {
            guard isWarmupOver, lastCountdown > 0 else { return [] }
            lastCountdown = 0
            return [.warmupOver]
        }
        guard let timeLeft else { return [] }
        let whole = Int(timeLeft.rounded(.up))
        guard (1...3).contains(whole), whole < lastCountdown else { return [] }
        lastCountdown = whole
        return [.countdown]
    }

    // MARK: The athlete

    /// "I'm done with this": ends a set by reps, starts the first set once the warm-up is over, or the
    /// next one before the rest is up. No cues means that there was nothing for it to do.
    mutating func pressNext(at seconds: Double) -> [RunCue] {
        var next = self
        let cues = next.tick(at: seconds)
        // A step that just ended by itself is what the athlete meant.
        guard cues.allSatisfy({ $0 == .countdown || $0 == .warmupOver }) else {
            self = next
            return cues
        }
        guard next.endsByButton else { return [] }
        self = next
        return endByAthlete(cutShort: false)
    }

    /// Goes on to the next step without having done this one.
    mutating func skipStep(at seconds: Double) -> [RunCue] {
        var next = self
        let cues = next.tick(at: seconds)
        guard cues.allSatisfy({ $0 == .countdown || $0 == .warmupOver }) else {
            self = next
            return cues
        }
        guard next.nextPart != nil else { return [] }
        self = next
        return endByAthlete(cutShort: true)
    }

    private mutating func endByAthlete(cutShort: Bool) -> [RunCue] {
        var before = self
        before.before = []
        let cues = endStep(at: seconds, cutShort: cutShort)
        self.before = [before]
        return cues
    }

    /// Takes the athlete's last press or skip back, as if the step had gone on all along.
    mutating func goBack(at seconds: Double) -> [RunCue] {
        guard var before = before.first else { return [] }
        before.heartRate = heartRate
        (before.heartTotal, before.heartCount) = (heartTotal, heartCount)
        self = before
        return [.begin(part.kind)] + tick(at: seconds)
    }

    mutating func addRest(_ seconds: Double) {
        guard canAddRest else { return }
        addedSeconds += seconds
        lastCountdown = 4
    }

    /// Closes the step going on, for the summary.
    mutating func finish(at seconds: Double) {
        _ = tick(at: seconds)
        guard stepSeconds >= 5 else { return }
        results.append(StrengthResult(part: part, start: stepStart, end: self.seconds, isCutShort: part.kind != .steady && !isPlanDone))
        stepStart = self.seconds
    }
}
