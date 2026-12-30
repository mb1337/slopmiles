import Foundation
import Observation
import WatchConnectivity

/// Hands the plan's upcoming runs and strength workouts to the SlopMiles app on Apple Watch, which
/// keeps them, so a workout needs neither the phone nor the server.
@Observable
final class WatchLink: NSObject {
    /// What the athlete's watch has of the plan, for Settings.
    enum Status: Equatable {
        case noWatch, notInstalled
        /// Installed, and the latest plan hasn't been handed over.
        case waiting
        case sent(workouts: Int)
    }

    static let shared = WatchLink()
    nonisolated static let contextKey = "runs"
    /// How far ahead the watch knows about.
    nonisolated static let daysAhead = 13

    private(set) var status = Status.noWatch

    private var latest: RunPlanBook?
    @ObservationIgnored private var sent: RunPlanBook?

    /// Replaces what the watch has. It gets there when the two next talk, even with neither app open.
    func send(_ book: RunPlanBook) {
        latest = book
        guard WCSession.isSupported() else { return }
        activate()
        deliver()
    }

    /// At every launch, since the watch may have started the app to show a workout.
    func activate() {
        guard WCSession.isSupported(), WCSession.default.delegate == nil else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// The day's workout or its strength, as the watch app would run it. Nil when there's no watch with the
    /// app, or no steps to follow.
    func plan(for workoutID: String, isStrength: Bool) -> WatchPlan? {
        switch status {
        case .noWatch, .notInstalled: return nil
        case .waiting, .sent: break
        }
        if isStrength {
            let id = StrengthPlan.id(for: workoutID)
            return latest?.strength?.first { $0.id == id }.map(WatchPlan.strength)
        }
        return latest?.plans.first { $0.id == workoutID }.map(WatchPlan.run)
    }

    /// Asks the watch to do something with the workout going on. Returns the workout after it.
    func send(_ command: LiveCommand) async throws -> LiveWorkout? {
        LiveWorkout(encoded: try await ask(command.encoded()))
    }

    /// Asks about a workout that's yet to start. Nil when the watch app is too old to know how.
    func send(_ command: StartCommand) async throws -> StartAnswer? {
        StartAnswer(encoded: try await ask(command.encoded()))
    }

    private func ask(_ data: Data) async throws -> Data {
        // `@Sendable`, since these are called on a background queue.
        try await withCheckedThrowingContinuation { continuation in
            WCSession.default.sendMessageData(
                data, replyHandler: { @Sendable in continuation.resume(returning: $0) },
                errorHandler: { @Sendable in continuation.resume(throwing: $0) }
            )
        }
    }

    private func deliver() {
        let session = WCSession.default
        defer { updateStatus() }
        guard let latest, latest != sent, session.activationState == .activated,
              session.isPaired, session.isWatchAppInstalled,
              let data = try? JSONEncoder().encode(latest) else { return }
        do {
            try session.updateApplicationContext([Self.contextKey: data])
            sent = latest
        } catch {
            // Tried again with the next change, or when the watch comes back.
        }
    }

    private func updateStatus() {
        let session = WCSession.default
        status = if session.activationState != .activated || !session.isPaired { .noWatch }
            else if !session.isWatchAppInstalled { .notInstalled }
            else if let sent, sent == latest { .sent(workouts: sent.workouts.count { !$0.isDone }) }
            else { .waiting }
    }

    /// The runs and structured strength workouts from today on, with today's even when they're done, and
    /// the saved tracks and the theme's accent.
    nonisolated static func book(
        weeks: [TrainingWeek], today: String, units: UnitPreference, defaultTimes: [String: String]?, courses: [MeasuredCourse]?,
        accent: UInt32
    ) -> RunPlanBook {
        let last = TrainingWeekBuilder.addDays(today, daysAhead)
        let workouts = weeks.flatMap(\.days)
            .filter { $0.date >= today && $0.date <= last }
            .sorted { $0.date < $1.date }
            .compactMap(\.workout)
        let plans = workouts
            .filter(\.workoutType.isRun)
            .map { workout in
                RunPlan(
                    id: workout.id,
                    date: workout.date,
                    time: workout.resolvedScheduledTime(defaults: defaultTimes),
                    title: workout.title,
                    isTreadmill: workout.isTreadmill,
                    isTrack: workout.track == true,
                    course: workout.course,
                    minutes: workout.targetDurationMinutes,
                    meters: workout.targetDistanceKm * 1000,
                    paceCue: workout.targetPaceDescription?.nonEmpty,
                    heartRateCue: workout.targetHrZone?.nonEmpty,
                    structure: workout.structure,
                    isDone: workout.completed == true
                )
            }
        return RunPlanBook(
            units: units, plans: plans, strength: workouts.compactMap(strengthPlan), tracks: courses?.compactMap(\.savedTrack),
            accent: accent
        )
    }

    /// The strength day, or the strength added to a run or rest day. Nil without steps to follow.
    private nonisolated static func strengthPlan(for workout: PlannedWorkout) -> StrengthPlan? {
        let isWholeDay = workout.workoutType == .strength
        guard isWholeDay || workout.hasSeparateStrength, let structure = workout.strengthStructure else { return nil }
        return StrengthPlan(
            id: StrengthPlan.id(for: workout.id),
            date: workout.date,
            title: structure.title?.nonEmpty ?? (isWholeDay ? workout.title : String(localized: "Strength")),
            minutes: isWholeDay && workout.targetDurationMinutes > 0 ? workout.targetDurationMinutes : nil,
            structure: structure,
            isDone: (isWholeDay ? workout.completed : workout.strengthCompleted) == true
        )
    }
}

extension WatchLink: WCSessionDelegate {
    nonisolated func session(_: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: (any Error)?) {
        Task { @MainActor in self.deliver() }
    }

    /// The workout going on, every few seconds.
    nonisolated func session(_: WCSession, didReceiveMessageData data: Data) { receive(data) }

    /// Its end, when the watch couldn't reach the iPhone at the time.
    nonisolated func session(_: WCSession, didReceiveUserInfo info: [String: Any] = [:]) {
        if let data = info[LiveWorkout.key] as? Data { receive(data) }
    }

    private nonisolated func receive(_ data: Data) {
        guard let workout = LiveWorkout(encoded: data) else { return }
        Task { @MainActor in LiveWorkoutStore.shared.receive(workout) }
    }

    nonisolated func sessionDidBecomeInactive(_: WCSession) {}

    /// The athlete switched to another watch, which has nothing yet.
    nonisolated func sessionDidDeactivate(_: WCSession) {
        Task { @MainActor in
            self.sent = nil
            WCSession.default.activate()
        }
    }

    /// The watch app was installed or removed.
    nonisolated func sessionWatchStateDidChange(_: WCSession) {
        Task { @MainActor in
            self.sent = nil
            self.deliver()
        }
    }
}
