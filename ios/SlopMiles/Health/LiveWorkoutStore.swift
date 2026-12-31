import ActivityKit
import HealthKit
import Observation
import OSLog
import UIKit

/// The workout going on on Apple Watch, for the app's live screen and the Live Activity.
@Observable
final class LiveWorkoutStore: NSObject {
    static let shared = LiveWorkoutStore()

    private(set) var workout: LiveWorkout?
    /// The live screen is open. Closing it leaves a bar above the tabs to open it again.
    var isShown = false
    /// The buttons currently waiting on the watch. Others still work: pausing can't wait.
    private(set) var pending: Set<LiveCommand.Action> = []
    /// The watch didn't answer the last one.
    private(set) var hasFailed = false

    @ObservationIgnored private let health = HKHealthStore()
    /// Kept for as long as the workout lasts, or the watch would stop mirroring it.
    @ObservationIgnored private var session: HKWorkoutSession?
    @ObservationIgnored private let card = LiveWorkoutCard()
    /// True when the current `.finished` state was inferred from HealthKit mirroring rather than sent by the watch.
    @ObservationIgnored private var isSynthesizedOver = false
    @ObservationIgnored private var pendingMirrorEnd: Task<Void, Never>?
    @ObservationIgnored private var failClearTask: Task<Void, Never>?

    /// Watches for a workout starting on the watch, which opens the app in the background.
    func listen() {
        card.adopt()
        guard HKHealthStore.isHealthDataAvailable() else { return }
        health.workoutSessionMirroringStartHandler = { @Sendable session in
            session.delegate = self
            Task { @MainActor in self.follow(session) }
        }
    }

    /// The watch sent where the workout is now.
    func receive(_ new: LiveWorkout) {
        pendingMirrorEnd?.cancel()
        pendingMirrorEnd = nil
        if let workout {
            if new.id == workout.id {
                // Messages can overtake each other, unless an authoritative update supersedes a synthesized end.
                let supersedesSynthesis = isSynthesizedOver
                guard supersedesSynthesis || (new.sentAt > workout.sentAt && !workout.isOver) else { return }
            } else {
                guard new.id > workout.id else { return }
            }
        }
        let isNew = new.id != workout?.id
        // Only the end of a workout that was never shown, or was closed already.
        if isNew, new.isOver { return card.end() }
        if isNew {
            card.end()
            (isShown, hasFailed) = (true, false)
            // Started on the watch while the iPhone was still getting one ready.
            WatchStarter.shared.close()
        }
        isSynthesizedOver = false
        workout = new
        if new.isOver { finish(new) } else { card.show(.init(new, at: .now)) }
    }

    /// Asks the watch, which has the run, and shows what came of it. Nothing changes here by itself.
    func send(_ action: LiveCommand.Action, step: Int) async {
        guard let workout, !workout.isOver, !pending.contains(action) else { return }
        pending.insert(action)
        failClearTask?.cancel()
        hasFailed = false
        defer { pending.remove(action) }
        do {
            if let answer = try await WatchLink.shared.send(LiveCommand(workout: workout.id, step: step, action: action)) {
                receive(answer)
            } else {
                markFailed()
            }
        } catch {
            markFailed()
        }
    }

    private func markFailed() {
        hasFailed = true
        failClearTask?.cancel()
        failClearTask = Task {
            try? await Task.sleep(for: .seconds(6))
            if !Task.isCancelled { hasFailed = false }
        }
    }

    /// From the bar above the tabs, or the Live Activity.
    func open() { if workout != nil { isShown = true } }

    /// Clears an adopted Live Activity that went stale while no live workout is tracked.
    func cleanupStaleActivity() {
        if workout == nil { card.cleanupOrphaned() }
    }

    /// Done with it, or the watch is gone and won't say how it ended.
    func close() {
        pendingMirrorEnd?.cancel()
        pendingMirrorEnd = nil
        isSynthesizedOver = false
        isShown = false
        workout = nil
        session = nil
        card.end()
    }

    private func finish(_ workout: LiveWorkout) {
        session = nil
        // The summary is for who's looking. It shouldn't come up when the app is next opened.
        if workout.state == .finished, isShown, UIApplication.shared.applicationState != .background {
            card.end()
        } else {
            card.end(with: workout.state == .finished ? .init(workout, at: .now) : nil)
            self.workout = nil
            isShown = false
        }
    }

    private func follow(_ session: HKWorkoutSession) {
        pendingMirrorEnd?.cancel()
        pendingMirrorEnd = nil
        session.delegate = self
        if self.session !== session, workout == nil { card.end() }
        self.session = session
        // Only now may the app start a Live Activity from the background. The first message can come
        // before or after this.
        let theme = UserDefaults.standard.string(forKey: AppSession.themeColorKey).flatMap(ThemeColorID.init(rawValue:)) ?? .tangerine
        let accentDark = SlopTheme.widgetColors(theme).accentDark
        let state: LiveWorkoutCard.State = workout.map { .init($0, at: .now) }
            ?? (session.workoutConfiguration.activityType == .running
                ? .init(title: String(localized: "Run"), clock: .up(from: session.startDate ?? .now), accentDark: accentDark)
                : .init(title: String(localized: "Strength"), clock: .up(from: session.startDate ?? .now), symbol: LiveStrengthText.symbol, accentDark: accentDark))
        card.show(state, onlyFirst: true)
    }

    private func handleMirroredSessionEnded(_ id: ObjectIdentifier) {
        guard let current = self.session, ObjectIdentifier(current) == id else { return }
        guard let last = self.workout, !last.isOver else { return self.close() }
        // Give WatchConnectivity a moment to deliver `.discarded` or the final `.finished` snapshot first.
        pendingMirrorEnd?.cancel()
        pendingMirrorEnd = Task {
            try? await Task.sleep(for: .milliseconds(1500))
            guard !Task.isCancelled, let current = self.session, ObjectIdentifier(current) == id else { return }
            guard var latest = self.workout, !latest.isOver else { return self.close() }
            latest.state = .finished
            latest.sentAt = .now
            self.isSynthesizedOver = true
            self.workout = latest
            self.finish(latest)
        }
    }
}

extension LiveWorkoutStore: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(
        _ session: HKWorkoutSession, didChangeTo state: HKWorkoutSessionState, from _: HKWorkoutSessionState, date _: Date
    ) {
        guard state == .ended else { return }
        let id = ObjectIdentifier(session)
        Task { @MainActor in
            self.handleMirroredSessionEnded(id)
        }
    }

    nonisolated func workoutSession(_: HKWorkoutSession, didFailWithError _: any Error) {}
}

/// The workout's Live Activity. One at a time.
final class LiveWorkoutCard {
    typealias State = LiveWorkoutAttributes.ContentState

    /// The ID of the one that's up. `Activity` itself can't leave the main actor.
    private var current: String?
    /// It was shown for this workout. When the athlete swipes it away, it stays away.
    private var wasShown = false
    private var last: (state: State, date: Date)?
    /// Serializes ActivityKit updates and ends so they never overtake each other.
    private var lastTask: Task<Void, Never>?

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "live")

    private func enqueue(_ work: @escaping @Sendable () async -> Void) {
        let previous = lastTask
        lastTask = Task {
            await previous?.value
            await work()
        }
    }

    /// Picks up the one from before the app was stopped, and clears any extras or stale ones.
    func adopt() {
        for old in Activity<LiveWorkoutAttributes>.activities {
            if current == nil, old.activityState == .active {
                (current, wasShown) = (old.id, true)
            } else if old.activityState == .active || old.activityState == .stale {
                let id = old.id
                enqueue { await Self.end(id, with: nil, dismissal: .immediate) }
            }
        }
    }

    /// Ends an adopted Live Activity once it's stale or gone and no workout is active.
    func cleanupOrphaned() {
        for old in Activity<LiveWorkoutAttributes>.activities where old.activityState == .stale {
            if old.id == current { (current, wasShown, last) = (nil, false, nil) }
            let id = old.id
            enqueue { await Self.end(id, with: nil, dismissal: .immediate) }
        }
    }

    func show(_ state: State, onlyFirst: Bool = false) {
        // Marked as out of date when the watch is silent for a while.
        let content = ActivityContent(state: state, staleDate: .now.addingTimeInterval(120))
        guard wasShown else {
            do {
                current = try Activity.request(attributes: LiveWorkoutAttributes(), content: content).id
                wasShown = true
                last = (state, .now)
            } catch {
                // Turned off in Settings, or the app is in the background. Opening it tries again.
                Self.log.debug("No Live Activity: \(error)")
            }
            return
        }
        guard !onlyFirst, let current else { return }
        if let last, last.state == state, -last.date.timeIntervalSinceNow < 30 { return }
        last = (state, .now)
        enqueue { await Self.update(current, with: content) }
    }

    @concurrent
    private nonisolated static func update(_ id: String, with content: ActivityContent<State>) async {
        await Activity<LiveWorkoutAttributes>.activities.first { $0.id == id }?.update(content)
    }

    @concurrent
    private nonisolated static func end(_ id: String, with content: ActivityContent<State>?, dismissal: ActivityUIDismissalPolicy) async {
        await Activity<LiveWorkoutAttributes>.activities.first { $0.id == id }?.end(content, dismissalPolicy: dismissal)
    }

    /// Leaves how the workout went on the Lock Screen for a while, when it's given.
    func end(with state: State? = nil) {
        let ending = current
        (current, wasShown, last) = (nil, false, nil)
        guard let ending else { return }
        enqueue {
            await Self.end(
                ending, with: state.map { ActivityContent(state: $0, staleDate: nil) },
                dismissal: state == nil ? .immediate : .after(.now.addingTimeInterval(15 * 60))
            )
        }
    }
}

extension LiveWorkoutAttributes.ContentState {
    init(_ workout: LiveWorkout, at date: Date) {
        switch workout.activity(at: date) {
        case .run(let engine): self.init(engine, of: workout, at: date)
        case .strength(let engine): self.init(engine, of: workout, at: date)
        }
    }

    private static var currentAccentDark: UInt32 {
        let theme = UserDefaults.standard.string(forKey: AppSession.themeColorKey).flatMap(ThemeColorID.init(rawValue:)) ?? .tangerine
        return SlopTheme.widgetColors(theme).accentDark
    }

    private init(_ engine: StrengthEngine, of workout: LiveWorkout, at date: Date) {
        let accentDark = Self.currentAccentDark
        guard !workout.isOver else {
            self.init(
                title: String(localized: "Strength finished"), clock: .still(UnitFormatter.duration(seconds: engine.seconds)),
                isOver: true, symbol: LiveStrengthText.symbol, accentDark: accentDark
            )
            return
        }
        self.init(
            title: LiveStrengthText.title(of: engine, in: workout),
            clock: Self.clock(engine.mainClock, stepSeconds: engine.stepSeconds, of: workout, at: date),
            target: LiveStrengthText.target(of: engine),
            heartRate: engine.heartRate.map { Int($0.rounded()) },
            next: engine.nextExercise.map(StrengthFormat.summary),
            symbol: LiveStrengthText.symbol,
            accentDark: accentDark
        )
    }

    private static func clock(_ main: RunEngine.MainClock, stepSeconds: Double, of workout: LiveWorkout, at date: Date) -> Clock {
        // Whole seconds, so that the same moment is always the same state.
        func moment(_ seconds: Double) -> Date {
            Date(timeIntervalSinceReferenceDate: date.addingTimeInterval(seconds).timeIntervalSinceReferenceDate.rounded())
        }
        return switch main {
        case .left(let left) where !workout.isCounting: .still(RunFormat.countdown(left))
        case .step(let seconds) where !workout.isCounting, .run(let seconds) where !workout.isCounting: .still(RunFormat.elapsed(seconds))
        case .left(let left) where left > 0: .down(from: moment(-stepSeconds), to: moment(left))
        case .left(let left): .overtime(from: moment(left))
        case .step(let seconds), .run(let seconds): .up(from: moment(-seconds))
        }
    }

    private init(_ engine: RunEngine, of workout: LiveWorkout, at date: Date) {
        let accentDark = Self.currentAccentDark
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        let total = "\(distance.value) \(distance.unit)"
        if workout.isOver {
            self.init(
                title: String(localized: "Run finished"), clock: .still(UnitFormatter.duration(seconds: engine.now.seconds)),
                distance: total, isOver: true, accentDark: accentDark
            )
            return
        }
        self.init(
            title: LiveRunText.title(of: engine, in: workout),
            clock: Self.clock(engine.mainClock, stepSeconds: engine.stepSeconds, of: workout, at: date),
            target: LiveRunText.target(of: engine),
            heartRate: engine.heartRate.map { Int($0.rounded()) },
            distance: total,
            next: LiveRunText.next(after: engine).map { [$0.step, $0.belt].compactMap(\.self).joined(separator: " · ") },
            accentDark: accentDark
        )
    }
}

/// How a run reads on the iPhone, on the live screen and the Live Activity alike.
enum LiveRunText {
    static func title(of engine: RunEngine, in workout: LiveWorkout) -> String {
        if workout.state == .stopped { return String(localized: "Not recording") }
        if workout.clock.isPaused { return String(localized: "Paused") }
        let step = engine.step
        if let title = engine.plan?.title, step.kind == .steady || (step.kind == .work && step.repCount == 1) { return title }
        return RunFormat.name(of: step)
    }

    /// "9.2 mph · 1%" on a treadmill, or "1200 m in 4:48–4:54".
    static func target(of engine: RunEngine) -> String? {
        guard engine.isTreadmill else {
            return engine.step.kind == .work ? RunFormat.summary(of: engine.step, units: engine.units, isTreadmill: false) : nil
        }
        return belt(for: engine.step, in: engine) ?? engine.cue
    }

    static func belt(for step: RunStep, in engine: RunEngine) -> String? {
        let speed = engine.beltSpeed(for: step).map { "\(RunFormat.speed($0, units: engine.units)) \(engine.units == .mi ? "mph" : "km/h")" }
        let incline = step.target.inclinePercent.map { "\(RunFormat.incline($0))%" }
        let parts = [speed, incline].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// "Rest · 2 min" and "5.5 mph · 0%" on a treadmill, or all of it in the first.
    static func next(after engine: RunEngine) -> (step: String, belt: String?)? {
        guard let next = engine.nextStep else { return nil }
        guard engine.isTreadmill, let belt = belt(for: next, in: engine) else {
            return (RunFormat.summary(of: next, units: engine.units, isTreadmill: engine.isTreadmill), nil)
        }
        let step = [RunFormat.name(of: next), UnitFormatter(units: engine.units).goal(of: next.target)]
        return (step.compactMap(\.self).joined(separator: " · "), belt)
    }
}

/// The same for a strength workout.
enum LiveStrengthText {
    static let symbol = "dumbbell.fill"

    static func title(of engine: StrengthEngine, in workout: LiveWorkout) -> String {
        if workout.state == .stopped { return String(localized: "Not recording") }
        if workout.clock.isPaused { return String(localized: "Paused") }
        return StrengthFormat.title(of: engine.part)
    }

    /// "Split squat · 10/leg". Nil in a rest, which has nothing to do.
    static func target(of engine: StrengthEngine) -> String? {
        engine.part.target.name?.nonEmpty == nil ? nil : StrengthFormat.summary(of: engine.part)
    }
}

/// What the live screen shows around any kind of workout.
extension LiveWorkout.Activity {
    var symbol: String {
        switch self {
        case .run: "figure.run"
        case .strength: LiveStrengthText.symbol
        }
    }

    var planTitle: String? {
        switch self {
        case .run(let engine): engine.plan?.title
        case .strength(let engine): engine.plan?.title
        }
    }

    var heartRate: Double? {
        switch self {
        case .run(let engine): engine.heartRate
        case .strength(let engine): engine.heartRate
        }
    }

    /// The time that matters most, to the tenth, once the workout has lasted this many seconds.
    func clock(at seconds: Double) -> String {
        switch self {
        case .run(let engine): RunFormat.clock(engine.mainClock(at: seconds), tenths: true)
        case .strength(let engine): RunFormat.clock(engine.mainClock(at: seconds), tenths: true)
        }
    }

    func title(in workout: LiveWorkout) -> String {
        switch self {
        case .run(let engine): workout.isOver ? String(localized: "Run finished") : LiveRunText.title(of: engine, in: workout)
        case .strength(let engine): workout.isOver ? String(localized: "Strength finished") : LiveStrengthText.title(of: engine, in: workout)
        }
    }
}
