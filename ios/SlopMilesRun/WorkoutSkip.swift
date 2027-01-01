import Foundation

/// What can be skipped on a day: its workout, the strength added to it, or the warmup or cooldown that a race
/// day records by itself. Mirrors `WorkoutPart` in shared/types.ts.
nonisolated enum WorkoutPart: String, Codable, Sendable, CaseIterable {
    case main, strength, warmup, cooldown
}

/// A workout that the athlete skipped on the watch, or planned again. It waits for the iPhone when that's away.
nonisolated struct WatchSkip: Codable, Sendable, Equatable {
    static let key = "skip"

    /// The `PlannedWorkout`'s ID.
    var workoutID: String
    /// `strength` also for a day that is only strength, which the watch can't tell from strength added to a day.
    var part: WorkoutPart
    var isSkipped: Bool
}

nonisolated extension WatchPlan {
    /// As the iPhone last knew.
    var isSkipped: Bool {
        switch self {
        case .run(let plan): plan.isSkipped == true
        case .strength(let plan): plan.isSkipped == true
        }
    }

    /// Nil for one of the athlete's own, which is on no plan.
    var skipTarget: (workoutID: String, part: WorkoutPart)? {
        switch self {
        case .run(let plan):
            guard plan.adHoc == nil else { return nil }
            switch plan.racePart {
            case .warmup: return (plan.workoutID, .warmup)
            case .cooldown: return (plan.workoutID, .cooldown)
            case .race, nil: return (plan.id, .main)
            }
        case .strength(let plan):
            let suffix = StrengthPlan.id(for: "")
            guard plan.isAdHoc != true, plan.id.hasSuffix(suffix) else { return nil }
            return (String(plan.id.dropLast(suffix.count)), .strength)
        }
    }
}
