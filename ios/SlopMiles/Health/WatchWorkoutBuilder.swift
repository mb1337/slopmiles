import CryptoKit
import Foundation
import HealthKit
import WorkoutKit

/// A planned run as Apple Watch's Workout app gets it.
nonisolated struct WatchWorkout: Sendable, Hashable {
    /// The `PlannedWorkout` it came from.
    var workoutID: String
    /// The plan's ID is made from its contents, so a run that changes in any way gets a new one.
    var plan: WorkoutPlan
    /// Local date and time, without a time zone: 07:00 wherever the athlete is.
    var date: DateComponents
}

/// The plan's runs, sorted into what belongs on the watch.
nonisolated struct WatchSchedule: Sendable, Hashable {
    var today: String
    /// Runs still to do, soonest first.
    var upcoming: [WatchWorkout] = []
    /// Plan IDs of runs already done, however they were recorded.
    var completed: Set<UUID> = []
}

/// Turns planned runs into WorkoutKit workouts. `WorkoutStep` here is the app's own type;
/// WorkoutKit's has the module name in front.
nonisolated enum WatchWorkoutBuilder {
    static func schedule(
        weeks: [TrainingWeek],
        today: String,
        units: UnitPreference,
        defaultTimes: [String: String]?
    ) -> WatchSchedule {
        var schedule = WatchSchedule(today: today)
        for day in weeks.flatMap(\.days).sorted(by: { $0.date < $1.date }) {
            guard let workout = day.workout,
                  let converted = watchWorkout(for: workout, units: units, defaultTimes: defaultTimes) else { continue }
            if workout.completed == true {
                schedule.completed.insert(converted.plan.id)
            } else if day.date >= today {
                schedule.upcoming.append(converted)
            }
        }
        return schedule
    }

    /// Nil for anything that isn't a run.
    static func watchWorkout(
        for workout: PlannedWorkout,
        units: UnitPreference,
        defaultTimes: [String: String]?
    ) -> WatchWorkout? {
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
            plan: WorkoutPlan(content, id: planID(for: workout, time: time, units: units)),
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
}
