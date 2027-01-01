import Foundation

/// One day of `PUT /api/plan-days`. Mirrors `PlanDayChange` in shared/planEditing.ts.
nonisolated struct PlanDayChange: Encodable, Sendable, Hashable {
    enum Part: Sendable, Hashable {
        case keep, remove
        case set(WorkoutTemplate)
    }

    var date: String
    var clears = false
    var from: String?
    var workout = Part.keep
    var strength = Part.keep
    /// On a day without a run yet, it becomes the day's workout.
    var secondRun = Part.keep
    /// The workout that `workout` or `secondRun` is a new version of, which keeps its time and notes.
    var editing: String?

    /// Leaves nothing on the day.
    static func clear(_ date: String) -> PlanDayChange {
        var change = PlanDayChange(date: date)
        change.clears = true
        return change
    }

    /// What is planned on another day. A move when that day changes too, and otherwise a copy.
    static func take(from other: String, to date: String) -> PlanDayChange {
        var change = PlanDayChange(date: date)
        change.from = other
        return change
    }

    /// The day's run, or its strength when that's all it has. `editing` is the workout it replaces with
    /// a new version, which keeps its time and notes.
    init(date: String, workout: WorkoutTemplate, editing: String? = nil) {
        self.date = date
        self.workout = .set(workout)
        self.editing = editing
    }

    init(date: String, workout: Part = .keep, strength: Part = .keep) {
        (self.date, self.workout, self.strength) = (date, workout, strength)
    }

    init(date: String, secondRun: Part, editing: String? = nil) {
        (self.date, self.secondRun, self.editing) = (date, secondRun, editing)
    }

    /// With the athlete's own paces and heart rates in steps that have only a zone.
    func resolved(for athlete: AthleteZones) -> PlanDayChange {
        func resolved(_ part: Part) -> Part {
            if case .set(let template) = part { .set(template.resolved(for: athlete)) } else { part }
        }
        var change = self
        (change.workout, change.secondRun) = (resolved(workout), resolved(secondRun))
        return change
    }

    private enum CodingKeys: String, CodingKey { case date, clear, from, workout, strength, secondRun, editing }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(date, forKey: .date)
        if clears { return try container.encode(true, forKey: .clear) }
        if let from { return try container.encode(from, forKey: .from) }
        for (part, key) in [(workout, CodingKeys.workout), (strength, .strength), (secondRun, .secondRun)] {
            switch part {
            case .keep: break
            case .remove: try container.encodeNil(forKey: key)
            case .set(let template): try container.encode(template, forKey: key)
            }
        }
        try container.encodeIfPresent(editing, forKey: .editing)
    }
}
