import Foundation

/// A second run inside the day's workout. A struct can't hold itself, so an array does.
nonisolated struct SecondRun: Codable, Sendable, Hashable {
    private var value: [PlannedWorkout]
    var workout: PlannedWorkout { value[0] }

    init(_ workout: PlannedWorkout) { value = [workout] }
    init(from decoder: any Decoder) throws { value = [try PlannedWorkout(from: decoder)] }
    func encode(to encoder: any Encoder) throws { try workout.encode(to: encoder) }
}

/// Days with two runs. Mirrors shared/doubles.ts.
nonisolated extension PlannedWorkout {
    /// The day's second run, a whole workout of its own.
    var second: PlannedWorkout? {
        get { secondRun?.workout }
        set { secondRun = newValue.map(SecondRun.init) }
    }

    /// The one that the day is known by, and then its second run.
    var dayWorkouts: [PlannedWorkout] { [self, second].compactMap(\.self) }

    /// The same, in the order they're planned for.
    var dayWorkoutsInOrder: [PlannedWorkout] {
        guard let second, let time = scheduledTime, let secondTime = second.scheduledTime, secondTime < time else { return dayWorkouts }
        return [second, self]
    }

    /// Strength and rest have no second run: a run that's added to them is the day's first.
    var canHaveSecondRun: Bool { workoutType != .rest && workoutType != .strength }

    /// When a second run is planned for, until the athlete says otherwise.
    static func secondRunTime(after firstTime: String?) -> String {
        firstTime.map { $0 >= "14:00" } == true ? "07:00" : "17:00"
    }

    /// This workout as the second run of a day, which goes by the day's date.
    func asSecondRun(of day: PlannedWorkout) -> PlannedWorkout {
        var run = self
        (run.secondRun, run.strengthAddon, run.strengthStructure) = (nil, nil, nil)
        (run.date, run.dayOfWeek) = (day.date, day.dayOfWeek)
        if scheduledTimeCustomized != true || scheduledTime == nil {
            run.scheduledTime = Self.secondRunTime(after: day.scheduledTime)
        }
        return run
    }

    /// Changes the workout with that ID, whether it's this one or its second run. False when it's neither.
    @discardableResult
    mutating func update(id: String, _ change: (inout PlannedWorkout) throws -> Void) rethrows -> Bool {
        if self.id == id {
            try change(&self)
            return true
        }
        guard var run = second, run.id == id else { return false }
        try change(&run)
        second = run
        return true
    }
}

nonisolated extension Sequence<PlannedWorkout> {
    /// A plan's workouts, second runs too.
    var withSecondRuns: [PlannedWorkout] { flatMap(\.dayWorkouts) }

    func workout(id: String) -> PlannedWorkout? { withSecondRuns.first { $0.id == id } }
}

nonisolated extension TrainingDay {
    var workouts: [PlannedWorkout] { workout?.dayWorkouts ?? [] }
    var workoutsInOrder: [PlannedWorkout] { workout?.dayWorkoutsInOrder ?? [] }
}
