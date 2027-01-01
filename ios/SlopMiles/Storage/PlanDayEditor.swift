import Foundation

/// What a set of days has after they change together. Mirrors `applyPlanDayChanges` in shared/planEditing.ts.
nonisolated struct PlanDayEditor {
    var changes: [PlanDayChange]
    /// What is planned on each day now.
    var planned: [String: PlannedWorkout]
    var courses: [MeasuredCourse]
    var defaultTimes: [String: String]
    /// For the paces and heart rates of steps that have only a zone.
    var athlete = AthleteZones()

    private struct Strength {
        var title: String
        var structure: StrengthStructure?
    }

    /// Every changed day. Nil for one with nothing on it.
    func result() throws -> [String: PlannedWorkout?] {
        var result: [String: PlannedWorkout?] = [:]
        for change in changes { result.updateValue(try workout(after: change), forKey: change.date) }
        return result
    }

    private func workout(after change: PlanDayChange) throws -> PlannedWorkout? {
        let now = planned[change.date]
        let second = now?.second
        if change.clears || change.from != nil {
            guard second?.completed != true else { throw Self.alreadyDone }
            return try first(after: change)
        }
        var wouldLoseStrength = false
        if case .set = change.secondRun, let now, !now.canHaveSecondRun {
            wouldLoseStrength = (now.workoutType != .rest && now.completed == true) || now.strengthCompleted == true
        }
        guard change.secondRun == .keep || second?.completed != true, !wouldLoseStrength else { throw Self.alreadyDone }
        // The rest of the day, which stays as it is when only the second run changes.
        let first = change.workout == .keep && change.strength == .keep ? now : try first(after: change)
        return switch change.secondRun {
        case .keep: with(second, after: first)
        case .remove: with(nil, after: first)
        case .set(let template):
            with(make(template, on: change.date, editing: change.editing != nil && second?.id == change.editing ? second : nil), after: first)
        }
    }

    private static var alreadyDone: APIError {
        .server(status: 400, message: String(localized: "A workout that's already done can't be changed."))
    }

    /// The day with that second run, or none. Without a run to follow, it's the day's own.
    private func with(_ second: PlannedWorkout?, after first: PlannedWorkout?) -> PlannedWorkout? {
        guard var second else {
            var alone = first
            alone?.second = nil
            return alone
        }
        guard var day = first else { return second }
        guard day.canHaveSecondRun else {
            set(strength(of: day), on: &second)
            return second
        }
        day.second = second.asSecondRun(of: day)
        return day
    }

    private func first(after change: PlanDayChange) throws -> PlannedWorkout? {
        let date = change.date
        let now = planned[date]
        let isRun = now.map { $0.workoutType != .strength && $0.workoutType != .rest } ?? false
        let isDone = now.map { $0.workoutType != .rest && $0.completed == true } ?? false
        guard !(isDone && !(onlyAdds(change) && isRun)), now?.strengthCompleted != true else { throw Self.alreadyDone }
        if change.clears { return nil }

        if let from = change.from {
            guard let source = planned[from], source.workoutType != .rest || strength(of: source) != nil else { return nil }
            let isMove = changes.contains { $0.date == from && !onlyAdds($0) } && changes.count { $0.from == from } == 1
            var workout = on(date, source, timeOf: source)
            // On another day it's planned again.
            workout.skipped = nil
            if var second = workout.second {
                second.skipped = nil
                if !isMove {
                    second.structure = second.structure?.resolved(for: athlete, renew: true)
                    second.id = UUID().uuidString.lowercased()
                    (second.completed, second.completionSource, second.matchedRun, second.matchedRuns) = (nil, nil, nil, nil)
                    (second.athleteNotes, second.rationale) = (nil, nil)
                }
                workout.second = second
            }
            if isMove { return workout }
            // A copy is planned anew, so its zones are what they are now.
            workout.structure = workout.structure?.resolved(for: athlete, renew: true)
            workout.id = UUID().uuidString.lowercased()
            (workout.completed, workout.completionSource, workout.matchedRun, workout.matchedRuns) = (nil, nil, nil, nil)
            (workout.strengthCompleted, workout.strengthCompletionSource, workout.matchedStrength) = (nil, nil, nil)
            (workout.athleteNotes, workout.rationale) = (nil, nil)
            if source.workoutType == .strength { workout.strengthAddon = nil } else { set(strength(of: source), on: &workout) }
            return workout
        }

        let kept = now.flatMap(strength(of:))
        if case .set(let template) = change.workout {
            var workout = make(template, on: date, editing: change.editing != nil && now?.id == change.editing ? now : nil)
            if template.workoutType == .strength { return workout }
            switch change.strength {
            case .keep: set(kept, on: &workout)
            case .remove: break
            case .set(let added): set(Strength(title: added.title, structure: added.strengthStructure), on: &workout)
            }
            return workout
        }
        if change.workout == .keep, isRun, var run = now {
            switch change.strength {
            case .keep: break
            case .remove: set(nil, on: &run)
            case .set(let added): set(Strength(title: added.title, structure: added.strengthStructure), on: &run)
            }
            return run
        }
        // Strength alone is the day's workout.
        if case .set(let added) = change.strength { return make(added, on: date, editing: nil) }
        guard change.strength == .keep, let kept else { return nil }
        return make(WorkoutTemplate(title: kept.title, workoutType: .strength, strengthStructure: kept.structure), on: date, editing: nil)
    }

    /// Changes the day's strength or second run, and keeps its workout.
    private func onlyAdds(_ change: PlanDayChange) -> Bool {
        !change.clears && change.from == nil && change.workout == .keep
    }

    /// The strength of a day, whether it's the day's workout or added to one.
    private func strength(of workout: PlannedWorkout) -> Strength? {
        (workout.workoutType == .strength ? workout.title : workout.normalizedStrengthAddon).map {
            Strength(title: $0, structure: workout.strengthStructure)
        }
    }

    private func set(_ strength: Strength?, on workout: inout PlannedWorkout) {
        (workout.strengthAddon, workout.strengthStructure) = (strength?.title, strength?.structure)
        workout.applySkips([.strength: false])
        (workout.strengthCompleted, workout.strengthCompletionSource, workout.matchedStrength) = (nil, nil, nil)
    }

    /// The workout on that day, at the time the athlete set for it, or the usual time of the new day.
    private func on(_ date: String, _ workout: PlannedWorkout, timeOf timed: PlannedWorkout?) -> PlannedWorkout {
        var workout = workout
        (workout.date, workout.dayOfWeek) = (date, LocalTrainingStore.weekdayName(for: date))
        if timed?.scheduledTimeCustomized == true, let time = timed?.scheduledTime {
            (workout.scheduledTime, workout.scheduledTimeCustomized) = (time, true)
        } else {
            (workout.scheduledTime, workout.scheduledTimeCustomized) = (defaultTimes[workout.dayOfWeek.lowercased()], nil)
        }
        workout.second = workout.second?.asSecondRun(of: workout)
        return workout
    }

    /// A new version of `edited` keeps its time and notes.
    private func make(_ template: WorkoutTemplate, on date: String, editing edited: PlannedWorkout?) -> PlannedWorkout {
        let template = template.resolved(for: athlete)
        let workout = PlannedWorkout(
            id: edited?.id ?? UUID().uuidString.lowercased(), dayOfWeek: "", date: date,
            title: template.title, workoutType: template.workoutType, targetDistanceKm: template.targetDistanceKm ?? 0,
            targetDurationMinutes: template.estimatedMinutes ?? 0,
            targetPaceDescription: template.targetPaceDescription, targetHrZone: template.targetHrZone,
            structure: template.structure, treadmill: template.treadmill, track: template.track,
            course: courses.first { $0.id == template.courseId && !$0.isTrack }?.course,
            strengthStructure: template.strengthStructure, athleteNotes: edited?.athleteNotes
        )
        return on(date, workout, timeOf: edited)
    }
}
