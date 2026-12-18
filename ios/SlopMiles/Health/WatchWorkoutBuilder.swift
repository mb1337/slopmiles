import CryptoKit
import Foundation
import HealthKit
import WorkoutKit

/// A planned workout as Apple Watch's Workout app gets it.
nonisolated struct WatchWorkout: Sendable, Hashable {
    enum Kind: String, Sendable, Hashable {
        case primary
        case strengthAddon
    }

    /// The `PlannedWorkout` it came from.
    var workoutID: String
    /// Main workout (run or standalone strength) vs. a post-run or rest-day strength add-on.
    var kind: Kind = .primary
    /// The plan's ID is made from its contents, so a workout that changes in any way gets a new one.
    var plan: WorkoutPlan
    /// Local date and time, without a time zone: 07:00 wherever the athlete is.
    var date: DateComponents
}

/// The plan's runs and structured strength workouts, sorted into what belongs on the watch.
nonisolated struct WatchSchedule: Sendable, Hashable {
    var today: String
    /// Workouts still to do, soonest first.
    var upcoming: [WatchWorkout] = []
    /// Plan IDs of workouts already done, however they were recorded.
    var completed: Set<UUID> = []
}

/// Turns planned runs and structured strength routines into WorkoutKit workouts. `WorkoutStep`
/// here is the app's own type; WorkoutKit's has the module name in front.
nonisolated enum WatchWorkoutBuilder {
    static func schedule(
        weeks: [TrainingWeek],
        today: String,
        units: UnitPreference,
        defaultTimes: [String: String]?
    ) -> WatchSchedule {
        var schedule = WatchSchedule(today: today)
        for day in weeks.flatMap(\.days).sorted(by: { $0.date < $1.date }) {
            guard let workout = day.workout else { continue }
            if let primary = watchWorkout(for: workout, units: units, defaultTimes: defaultTimes) {
                if workout.completed == true {
                    schedule.completed.insert(primary.plan.id)
                } else if day.date >= today {
                    schedule.upcoming.append(primary)
                }
            }
            if let addon = strengthAddonWatchWorkout(for: workout, defaultTimes: defaultTimes) {
                if workout.strengthCompleted == true {
                    schedule.completed.insert(addon.plan.id)
                } else if day.date >= today {
                    schedule.upcoming.append(addon)
                }
            }
        }
        return schedule
    }

    /// Every watch workout for one planned day (the primary workout, plus a strength add-on if any).
    static func watchWorkouts(
        for workout: PlannedWorkout,
        units: UnitPreference,
        defaultTimes: [String: String]?
    ) -> [WatchWorkout] {
        [
            watchWorkout(for: workout, units: units, defaultTimes: defaultTimes),
            strengthAddonWatchWorkout(for: workout, defaultTimes: defaultTimes),
        ].compactMap(\.self)
    }

    /// The day's primary watch workout (a run, or a standalone structured strength session).
    static func watchWorkout(
        for workout: PlannedWorkout,
        units: UnitPreference,
        defaultTimes: [String: String]?
    ) -> WatchWorkout? {
        if workout.workoutType == .strength {
            guard let structure = workout.strengthStructure,
                  let time = workout.resolvedScheduledTime(defaults: defaultTimes),
                  let date = dateComponents(day: workout.date, time: time) else { return nil }
            let title = structure.title?.nonEmpty ?? workout.title
            return WatchWorkout(
                workoutID: workout.id,
                kind: .primary,
                plan: WorkoutPlan(
                    .custom(customStrengthWorkout(structure, title: title)),
                    id: strengthPlanID(for: workout, kind: .primary, time: time, title: title, structure: structure)
                ),
                date: date
            )
        }
        guard workout.workoutType.isRun,
              let time = workout.resolvedScheduledTime(defaults: defaultTimes),
              let date = dateComponents(day: workout.date, time: time) else { return nil }
        let location: HKWorkoutSessionLocationType = workout.isTreadmill ? .indoor : .outdoor
        let content: WorkoutPlan.Workout = if let structure = workout.structure ?? steadyTreadmillStep(workout) {
            .custom(customWorkout(structure, title: workout.title, location: location, units: units))
        } else {
            // Not a custom workout: the watch would record it as one long step instead of mile splits.
            .goal(SingleGoalWorkout(activity: .running, location: location, goal: goal(of: workout, units: units)))
        }
        return WatchWorkout(
            workoutID: workout.id,
            kind: .primary,
            plan: WorkoutPlan(content, id: planID(for: workout, time: time, units: units)),
            date: date
        )
    }

    /// A structured post-run or rest-day strength add-on, scheduled right after the day's run when there is one.
    static func strengthAddonWatchWorkout(
        for workout: PlannedWorkout,
        defaultTimes: [String: String]?
    ) -> WatchWorkout? {
        guard workout.hasSeparateStrength,
              let structure = workout.strengthStructure,
              let baseTime = workout.resolvedScheduledTime(defaults: defaultTimes) else { return nil }
        let offsetMinutes = workout.workoutType == .rest ? 0 : max(0, Int(workout.targetDurationMinutes.rounded()))
        let time = offsetMinutes > 0
            ? offsetTime(baseTime, addingMinutes: offsetMinutes)
            : (workout.workoutType.isRun ? offsetTime(baseTime, addingMinutes: 1) : baseTime)
        guard let date = dateComponents(day: workout.date, time: time) else { return nil }
        let title = structure.title?.nonEmpty ?? String(localized: "Strength")
        return WatchWorkout(
            workoutID: workout.id,
            kind: .strengthAddon,
            plan: WorkoutPlan(
                .custom(customStrengthWorkout(structure, title: title)),
                id: strengthPlanID(for: workout, kind: .strengthAddon, time: time, title: title, structure: structure)
            ),
            date: date
        )
    }

    /// A steady treadmill run as one step, when the coach gave a belt speed and incline ("6.4 mph
    /// at 1%") or a range such as "135-148 bpm". An ordinary goal run can't show them.
    private static func steadyTreadmillStep(_ workout: PlannedWorkout) -> WorkoutStructure? {
        guard workout.isTreadmill, workout.targetDurationMinutes > 0 else { return nil }
        var step = WorkoutStep(durationSeconds: workout.targetDurationMinutes * 60, purpose: "work")
        if let range = workout.targetHrZone?.firstMatch(of: /(\d{2,3})\s*[-–]\s*(\d{2,3})\s*bpm/),
           let low = Double(range.1), let high = Double(range.2), low < high {
            step.minHeartrate = low
            step.maxHeartrate = high
        }
        if let range = workout.targetPaceDescription?
            .firstMatch(of: /(\d{1,2}(?:\.\d+)?)(?:\s*[-–]\s*(\d{1,2}(?:\.\d+)?))?\s*(mph|km\/h)/),
            let slow = Double(range.1), let fast = range.2.map({ Double($0) }) ?? slow, slow <= fast {
            let unit = UnitFormatter(units: range.3 == "mph" ? .mi : .km).speedUnitMps
            step.minSpeedMps = slow * unit
            step.maxSpeedMps = fast * unit
        }
        step.inclinePercent = workout.targetPaceDescription?
            .firstMatch(of: /(\d{1,2}(?:\.\d+)?)\s*%/).flatMap { Double($0.1) }
        guard step.minHeartrate != nil || step.minSpeedMps != nil || step.inclinePercent != nil else { return nil }
        return WorkoutStructure(blocks: [.init(repeat: 1, steps: [step])])
    }

    static func customWorkout(
        _ structure: WorkoutStructure,
        title: String,
        location: HKWorkoutSessionLocationType,
        units: UnitPreference
    ) -> CustomWorkout {
        CustomWorkout(
            activity: .running,
            location: location,
            displayName: title,
            warmup: structure.warmup.map { step($0, treadmill: location == .indoor, units: units) },
            blocks: structure.blocks.map { block in
                IntervalBlock(
                    steps: block.steps.map {
                        IntervalStep($0.purpose == "recovery" ? .recovery : .work, step: step($0, treadmill: location == .indoor, units: units))
                    },
                    iterations: block.repeat
                )
            },
            cooldown: structure.cooldown.map { step($0, treadmill: location == .indoor, units: units) }
        )
    }

    static func customStrengthWorkout(
        _ structure: StrengthStructure,
        title: String
    ) -> CustomWorkout {
        CustomWorkout(
            activity: hkActivity(for: structure.activity),
            location: .indoor,
            displayName: title,
            warmup: structure.warmup.map(strengthStep),
            blocks: structure.blocks.map { block in
                IntervalBlock(
                    steps: block.steps.map {
                        IntervalStep($0.purpose == "recovery" ? .recovery : .work, step: strengthStep($0))
                    },
                    iterations: block.repeat
                )
            },
            cooldown: structure.cooldown.map(strengthStep)
        )
    }

    private static func hkActivity(for activity: StrengthActivityType?) -> HKWorkoutActivityType {
        switch activity {
        case .functional: .functionalStrengthTraining
        case .core: .coreTraining
        case .traditional, .other, nil: .traditionalStrengthTraining
        }
    }

    private static func strengthStep(_ step: StrengthStep) -> WorkoutKit.WorkoutStep {
        let goal: WorkoutGoal = step.durationSeconds.map { .time($0, .seconds) } ?? .open
        let displayName: String? = switch (step.name?.nonEmpty, step.reps?.nonEmpty) {
        case (let name?, let reps?): "\(name) · \(reps)"
        case (let name?, nil): name
        case (nil, let reps?): reps
        case (nil, nil): nil
        }
        return WorkoutKit.WorkoutStep(goal: goal, displayName: displayName)
    }

    private static func step(_ step: WorkoutStep, treadmill: Bool, units: UnitPreference) -> WorkoutKit.WorkoutStep {
        // The target is the step's name, so it can be read without an alert. With none, the watch
        // shows the kind of step.
        WorkoutKit.WorkoutStep(
            goal: goal(of: step, units: units),
            alert: alert(for: step),
            displayName: UnitFormatter(units: units).target(of: step, treadmill: treadmill)
        )
    }

    /// With neither a time nor a distance, the athlete ends the step on the watch.
    static func goal(of step: WorkoutStep, units: UnitPreference) -> WorkoutGoal {
        if let seconds = step.durationSeconds { return .time(seconds, .seconds) }
        return step.distanceMeters.map { distanceGoal(meters: $0, units: units) } ?? .open
    }

    /// The coach plans by time, so distance is only an estimate when both are there.
    private static func goal(of workout: PlannedWorkout, units: UnitPreference) -> WorkoutGoal {
        if workout.targetDurationMinutes > 0 { return .time(workout.targetDurationMinutes, .minutes) }
        if workout.targetDistanceKm > 0 { return distanceGoal(meters: workout.targetDistanceKm * 1000, units: units) }
        return .open
    }

    /// Reads as the app shows it (`UnitFormatter.goal(of:)`): "1 mi", "5 km" and "800 m" as
    /// written, other long distances in the athlete's units.
    private static func distanceGoal(meters: Double, units: UnitPreference) -> WorkoutGoal {
        let miles = meters / 1609.344
        if miles > 0.95, abs(miles - miles.rounded()) * 1609.344 < 10 { return .distance(miles.rounded(), .miles) }
        if meters.truncatingRemainder(dividingBy: 1000) == 0 { return .distance(meters / 1000, .kilometers) }
        if meters < 2000 { return .distance(meters, .meters) }
        let length = units == .mi ? miles : meters / 1000
        return .distance((length * 100).rounded() / 100, units == .mi ? .miles : .kilometers)
    }

    /// Heart rate takes a minute or two to settle, so a shorter step would only set alerts off.
    private static let shortestAlertSeconds = 180.0
    private static let shortestAlertMeters = 800.0

    /// Only heart rate. Pace alerts go off all the time and cover what's left of the rep.
    private static func alert(for step: WorkoutStep) -> (any WorkoutAlert)? {
        guard let low = step.minHeartrate, let high = step.maxHeartrate, low <= high,
              (step.durationSeconds ?? .infinity) >= shortestAlertSeconds,
              (step.distanceMeters ?? .infinity) >= shortestAlertMeters else { return nil }
        return HeartRateRangeAlert.heartRate(low...high)
    }

    // MARK: Dates and IDs

    static func dateComponents(day: String, time: String) -> DateComponents? {
        let date = day.split(separator: "-").compactMap { Int($0) }
        let clock = time.split(separator: ":").compactMap { Int($0) }
        guard date.count == 3, clock.count == 2 else { return nil }
        return DateComponents(year: date[0], month: date[1], day: date[2], hour: clock[0], minute: clock[1])
    }

    /// Shifts an `HH:MM` local time forward within the same day, clamping at 23:59.
    static func offsetTime(_ time: String, addingMinutes: Int) -> String {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { return time }
        let total = min(23 * 60 + 59, max(0, parts[0] * 60 + parts[1] + addingMinutes))
        return String(format: "%02d:%02d", total / 60, total % 60)
    }

    /// `YYYY-MM-DD`
    static func day(of date: DateComponents) -> String {
        String(format: "%04d-%02d-%02d", date.year ?? 0, date.month ?? 0, date.day ?? 0)
    }

    private struct Identity: Encodable {
        var workoutID: String
        var date: String
        var time: String
        var title: String
        var minutes: Double
        var distanceKm: Double
        var structure: WorkoutStructure?
        var treadmill: Bool
        var heartRate: String?
        var speed: String?
        var units: UnitPreference
    }

    private static func planID(for workout: PlannedWorkout, time: String, units: UnitPreference) -> UUID {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let data = try? encoder.encode(Identity(
            workoutID: workout.id,
            date: workout.date,
            time: time,
            title: workout.title,
            minutes: workout.targetDurationMinutes,
            distanceKm: workout.targetDistanceKm,
            structure: workout.structure,
            treadmill: workout.isTreadmill,
            // Only a steady treadmill run is sent with these.
            heartRate: workout.isTreadmill ? workout.targetHrZone : nil,
            speed: workout.isTreadmill ? workout.targetPaceDescription : nil,
            units: units
        ))
        let bytes = Array(SHA256.hash(data: data ?? Data(workout.id.utf8)).prefix(16))
        return bytes.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    }

    private struct StrengthIdentity: Encodable {
        var kind: String
        var workoutID: String
        var date: String
        var time: String
        var title: String
        var structure: StrengthStructure
    }

    private static func strengthPlanID(
        for workout: PlannedWorkout,
        kind: WatchWorkout.Kind,
        time: String,
        title: String,
        structure: StrengthStructure
    ) -> UUID {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        let data = try? encoder.encode(StrengthIdentity(
            kind: kind.rawValue,
            workoutID: workout.id,
            date: workout.date,
            time: time,
            title: title,
            structure: structure
        ))
        let bytes = Array(SHA256.hash(data: data ?? Data("\(workout.id)-\(kind.rawValue)".utf8)).prefix(16))
        return bytes.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    }
}
