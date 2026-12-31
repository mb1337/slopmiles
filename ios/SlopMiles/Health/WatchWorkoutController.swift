import Foundation
import Observation
import WatchConnectivity
import WorkoutKit

/// The parts of WorkoutKit's `WorkoutScheduler` the app uses.
protocol WatchWorkoutScheduling {
    var isSupported: Bool { get }
    var maxCount: Int { get }
    func isAuthorized() async -> Bool
    func requestAuthorization() async -> Bool
    func scheduled() async -> [ScheduledWorkoutPlan]
    func schedule(_ plan: WorkoutPlan, at date: DateComponents) async
    func remove(_ plan: WorkoutPlan, at date: DateComponents) async
    func markComplete(_ plan: WorkoutPlan, at date: DateComponents) async
}

nonisolated struct SystemWorkoutScheduler: WatchWorkoutScheduling {
    /// Also false on iPad: an Apple Watch pairs with an iPhone, which is where it gets workouts from.
    var isSupported: Bool { WorkoutScheduler.isSupported && WCSession.isSupported() }
    var maxCount: Int { WorkoutScheduler.maxAllowedScheduledWorkoutCount }
    // WorkoutKit's authorization state isn't `Sendable`, so it's read where WorkoutKit returns it.
    @concurrent func isAuthorized() async -> Bool { await WorkoutScheduler.shared.authorizationState == .authorized }
    @concurrent func requestAuthorization() async -> Bool { await WorkoutScheduler.shared.requestAuthorization() == .authorized }
    func scheduled() async -> [ScheduledWorkoutPlan] { await WorkoutScheduler.shared.scheduledWorkouts }
    func schedule(_ plan: WorkoutPlan, at date: DateComponents) async {
        await WorkoutScheduler.shared.schedule(plan, at: date)
    }
    func remove(_ plan: WorkoutPlan, at date: DateComponents) async {
        await WorkoutScheduler.shared.remove(plan, at: date)
    }
    func markComplete(_ plan: WorkoutPlan, at date: DateComponents) async {
        await WorkoutScheduler.shared.markComplete(plan, at: date)
    }
}

/// Keeps the plan's upcoming runs and structured strength workouts in Apple's Workout app on the
/// watch. iOS delivers them; the SlopMiles watch app gets its runs from `WatchLink`.
@Observable
final class WatchWorkoutController {
    /// The Workout app shows a week back and a week ahead.
    static let daysKept = 7

    private struct PlanKey: Hashable {
        var workoutID: String
        var kind: WatchWorkout.Kind
    }

    private(set) var isEnabled: Bool
    /// The athlete allowed SlopMiles to schedule workouts. Assumed until checked.
    private(set) var isAllowed = true
    /// `PlannedWorkout` IDs of upcoming primary workouts (runs or standalone strength) iOS has accepted.
    private(set) var scheduledWorkoutIDs: Set<String> = []
    /// `PlannedWorkout` IDs of upcoming post-run or rest-day strength add-ons iOS has accepted.
    private(set) var scheduledStrengthAddonIDs: Set<String> = []
    /// Total upcoming workouts (runs and strength) currently scheduled on Apple Watch.
    private(set) var scheduledCount = 0
    private(set) var lastError: String?

    private var scheduledPlans: [PlanKey: WorkoutPlan] = [:]

    /// The scheduled `WorkoutPlan` for a day's primary workout or strength add-on, for previewing on iPhone.
    func plan(for workoutID: String, kind: WatchWorkout.Kind = .primary) -> WorkoutPlan? {
        scheduledPlans[PlanKey(workoutID: workoutID, kind: kind)]
    }

    @ObservationIgnored private let scheduler: any WatchWorkoutScheduling
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let enabledKey: String
    @ObservationIgnored private var latest: WatchSchedule?
    @ObservationIgnored private var applied: WatchSchedule?
    @ObservationIgnored private var reopenedPlanIDs: Set<UUID> = []
    @ObservationIgnored private var isStopped = false
    /// Changes run one after another, so an older plan can't overwrite a newer one.
    @ObservationIgnored private var queue: Task<Void, Never>?

    init(
        serverURL: URL,
        defaults: UserDefaults = .standard,
        scheduler: any WatchWorkoutScheduling = SystemWorkoutScheduler()
    ) {
        self.scheduler = scheduler
        self.defaults = defaults
        enabledKey = "watchWorkouts.\(serverURL.absoluteString).enabled"
        isEnabled = defaults.bool(forKey: enabledKey)
    }

    /// The next server, or this phone by itself, keeps WorkoutKit scheduling on or off, as on the last one.
    static func carryOver(from old: URL, to new: URL, defaults: UserDefaults = .standard) {
        guard let wasEnabled = defaults.object(forKey: "watchWorkouts.\(old.absoluteString).enabled") as? Bool else { return }
        defaults.set(wasEnabled, forKey: "watchWorkouts.\(new.absoluteString).enabled")
    }

    var isSupported: Bool { scheduler.isSupported }

    // MARK: Turning it on and off

    func enable() async throws {
        guard await scheduler.requestAuthorization() else {
            throw APIError.server(status: 0, message: String(localized: "SlopMiles isn't allowed to schedule workouts. In the Watch app on this iPhone, open Workout and allow SlopMiles."))
        }
        guard !isStopped else { return }
        setEnabled(true)
        await recheck()
    }

    /// Takes the runs still to do off the watch. Done ones stay in its history.
    func disable() async {
        setEnabled(false)
        await enqueue { await self.removeUpcoming() }.value
    }

    /// Called on sign-out: this server's runs shouldn't stay on the watch.
    func stop() {
        isStopped = true
        if isEnabled { enqueue { await self.removeUpcoming() } }
    }

    private func setEnabled(_ enabled: Bool) {
        isEnabled = enabled
        defaults.set(enabled, forKey: enabledKey)
    }

    // MARK: Keeping up with the plan

    /// Called with the whole schedule whenever plans, runs or settings change.
    func update(_ schedule: WatchSchedule) {
        latest = schedule
        guard isEnabled, !isStopped, schedule != applied else { return }
        enqueue { await self.apply() }
    }

    /// Lets a workout that the user unchecked in the app be removed and rescheduled on the watch,
    /// instead of staying marked complete.
    func allowReschedule(_ planIDs: Set<UUID>) {
        guard !planIDs.isEmpty else { return }
        reopenedPlanIDs.formUnion(planIDs)
        applied = nil
    }

    /// Compares with what iOS has again, in case permission or the watch changed.
    func recheck() async {
        guard isEnabled, !isStopped else { return }
        applied = nil
        await enqueue { await self.apply() }.value
    }

    /// Waits for the changes so far, for background launches that end soon after.
    func finishUpdates() async {
        await queue?.value
    }

    @discardableResult
    private func enqueue(_ operation: @escaping () async -> Void) -> Task<Void, Never> {
        let previous = queue
        let task = Task {
            await previous?.value
            await operation()
        }
        queue = task
        return task
    }

    private func apply() async {
        guard isEnabled, !isStopped, let schedule = latest, schedule != applied else { return }
        isAllowed = await scheduler.isAuthorized()
        guard isAllowed else {
            clearScheduledState()
            return
        }

        let oldest = TrainingWeekBuilder.addDays(schedule.today, -Self.daysKept)
        let wanted = Set(schedule.upcoming.map(\.plan.id))
        let reopened = reopenedPlanIDs
        var kept: Set<UUID> = []
        for existing in await scheduler.scheduled() {
            let id = existing.plan.id
            let isRecent = WatchWorkoutBuilder.day(of: existing.date) >= oldest
            if isRecent, existing.complete, !reopened.contains(id) {
                kept.insert(id)
            } else if isRecent, !existing.complete, wanted.contains(id) {
                kept.insert(id)
            } else if isRecent, !existing.complete, schedule.completed.contains(id) {
                await scheduler.markComplete(existing.plan, at: existing.date)
                kept.insert(id)
            } else {
                await scheduler.remove(existing.plan, at: existing.date)
            }
        }
        reopenedPlanIDs.subtract(reopened)

        let room = max(0, scheduler.maxCount - kept.count)
        for workout in schedule.upcoming.filter({ !kept.contains($0.plan.id) }).prefix(room) {
            await scheduler.schedule(workout.plan, at: workout.date)
        }

        // Scheduling reports no errors, so look at what arrived.
        let present = Set(await scheduler.scheduled().map(\.plan.id))
        let accepted = schedule.upcoming.filter { present.contains($0.plan.id) }
        scheduledWorkoutIDs = Set(accepted.filter { $0.kind == .primary }.map(\.workoutID))
        scheduledStrengthAddonIDs = Set(accepted.filter { $0.kind == .strengthAddon }.map(\.workoutID))
        scheduledCount = accepted.count
        scheduledPlans = Dictionary(
            accepted.map { (PlanKey(workoutID: $0.workoutID, kind: $0.kind), $0.plan) },
            uniquingKeysWith: { first, _ in first }
        )
        let missing = schedule.upcoming.count - accepted.count
        lastError = missing == 0 ? nil : String(localized: "iOS didn't accept \(missing) of your upcoming workouts.")
        applied = missing == 0 ? schedule : nil
    }

    private func removeUpcoming() async {
        for existing in await scheduler.scheduled() where !existing.complete {
            await scheduler.remove(existing.plan, at: existing.date)
        }
        clearScheduledState()
        reopenedPlanIDs.removeAll()
        lastError = nil
        applied = nil
    }

    private func clearScheduledState() {
        scheduledWorkoutIDs = []
        scheduledStrengthAddonIDs = []
        scheduledCount = 0
        scheduledPlans = [:]
    }
}
