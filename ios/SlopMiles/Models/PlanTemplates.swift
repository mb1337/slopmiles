import Foundation

nonisolated extension PlannedWorkout {
    /// The day's workout by itself, to edit, save or share. Nil for rest and cross-training, which aren't
    /// built in the app. What the coach wrote about it stays behind.
    var template: WorkoutTemplate? {
        guard WorkoutTemplate.types.contains(workoutType) else { return nil }
        typealias Limits = WorkoutTemplate.Limits
        let name = String(title.prefix(Limits.title))
        var template = WorkoutTemplate(title: name, workoutType: workoutType)
        template.targetDurationMinutes = targetDurationMinutes > 0 ? targetDurationMinutes : nil
        if workoutType == .strength {
            template.strengthStructure = strengthStructure
        } else {
            template.targetDistanceKm = targetDistanceKm > 0 && !isTreadmill ? targetDistanceKm : nil
            template.targetPaceDescription = targetPaceDescription?.nonEmpty.map { String($0.prefix(Limits.text)) }
            template.targetHrZone = targetHrZone?.nonEmpty.map { String($0.prefix(Limits.text)) }
            template.treadmill = isTreadmill ? true : nil
            template.track = track == true && !isTreadmill ? true : nil
            template.courseId = isTreadmill || track == true ? nil : course?.id
            template.structure = structure
        }
        if var checked = try? template.validated() {
            // The steps say how long it is. The day's figures are an estimate from them.
            if checked.structure != nil || checked.strengthStructure != nil {
                (checked.targetDurationMinutes, checked.targetDistanceKm) = (nil, nil)
            }
            return checked
        }
        // The coach may write longer steps than the editor takes.
        (template.structure, template.strengthStructure) = (nil, nil)
        return try? template.validated()
    }

    /// The strength added to a run.
    var strengthTemplate: WorkoutTemplate? {
        guard hasSeparateStrength, let title = normalizedStrengthAddon else { return nil }
        var template = WorkoutTemplate(title: String(title.prefix(WorkoutTemplate.Limits.title)), workoutType: .strength)
        template.strengthStructure = strengthStructure
        if let checked = try? template.validated() { return checked }
        template.strengthStructure = nil
        return try? template.validated()
    }
}

/// A week of workouts as a JSON file. Like `WorkoutFile`, it has only what the workouts are made of. Its
/// days have names, not dates, so it fits any week.
nonisolated struct WeekFile: Codable, Sendable, Equatable {
    struct Day: Codable, Sendable, Equatable {
        /// "Monday" to "Sunday", in English in every language.
        var day: String
        var workout: WorkoutTemplate?
        /// Added to the day's run.
        var strength: WorkoutTemplate?
        /// A second run that day.
        var secondRun: WorkoutTemplate?
    }

    static let dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    var format = WorkoutFile.format
    var version = WorkoutFile.version
    var kind = "week"
    var days: [Day]

    /// Nil when there's nothing to share.
    init?(_ week: TrainingWeek) {
        days = week.days.compactMap { day in
            var shared = Day(day: Self.dayNames[day.weekday - 1])
            shared.workout = day.workout?.template
            shared.strength = day.workout?.strengthTemplate
            shared.workout?.courseId = nil
            if shared.workout != nil { shared.secondRun = day.workout?.second?.template }
            shared.secondRun?.courseId = nil
            // Whoever opens it has zones of their own.
            shared.workout = shared.workout?.withoutZoneRanges
            shared.secondRun = shared.secondRun?.withoutZoneRanges
            return shared.workout == nil && shared.strength == nil ? nil : shared
        }
        if days.isEmpty { return nil }
    }

    /// Keeps only what is valid, or throws a `WorkoutFile.Problem`.
    func validated() throws -> WeekFile {
        guard (1...7).contains(days.count), Set(days.map(\.day)).count == days.count,
              days.allSatisfy({ Self.dayNames.contains($0.day) }) else { throw WorkoutFile.Problem.notAWorkout }
        var file = self
        file.days = try days.map { day in
            var day = day
            day.workout = try day.workout?.validated().withoutZoneRanges
            day.strength = try day.strength?.validated()
            day.workout?.courseId = nil
            day.secondRun = try day.secondRun?.validated().withoutZoneRanges
            day.secondRun?.courseId = nil
            if let second = day.secondRun {
                guard !second.isStrength, day.workout?.isStrength == false else { throw WorkoutFile.Problem.notAWorkout }
            }
            guard day.workout != nil || day.strength != nil, day.strength?.isStrength != false,
                  day.strength == nil || day.workout?.isStrength != true else { throw WorkoutFile.Problem.notAWorkout }
            return day
        }
        return file
    }

    /// What it changes in a week, from today on. Its other days stay as they are.
    func changes(in week: TrainingWeek) -> [PlanDayChange] {
        week.days.compactMap { target in
            guard !target.isPast, !target.isPlanDone,
                  let day = days.first(where: { $0.day == Self.dayNames[target.weekday - 1] })
            else { return nil }
            var change = PlanDayChange(
                date: target.date, workout: day.workout.map { .set($0) } ?? .remove, strength: day.strength.map { .set($0) } ?? .remove
            )
            change.secondRun = day.secondRun.map { .set($0) } ?? .remove
            return change
        }
    }
}

/// What a file that was opened has in it.
nonisolated enum SharedFile: Sendable, Equatable {
    case workout(WorkoutTemplate)
    case week(WeekFile)
}

nonisolated extension TrainingDay {
    /// Its workout was done, so it can't be changed any more.
    var isPlanDone: Bool {
        if workout?.second?.completed == true { return true }
        guard let workout, workout.workoutType != .rest else { return workout?.strengthCompleted == true }
        return workout.completed == true || workout.strengthCompleted == true
    }

    /// Its run doesn't have a second one yet. The first may be done already.
    var canAddSecondRun: Bool { !isPast && workout?.canHaveSecondRun == true && workout?.second == nil }

    /// The workout that isn't rest.
    var plannedWorkout: PlannedWorkout? {
        guard let workout, workout.workoutType != .rest || workout.normalizedStrengthAddon != nil else { return nil }
        return workout
    }
}
