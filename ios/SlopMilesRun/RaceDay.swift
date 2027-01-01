import Foundation

/// A race day is recorded as up to three runs, each with its own shoe: the warm-up, the race and the cooldown.
/// The watch gets each as a plan of its own, so the race is ready to go from the gun and waiting at the start
/// isn't recorded.
nonisolated extension RunPlan {
    enum RacePart: String, Codable, Sendable, CaseIterable {
        case warmup, race, cooldown
    }

    /// The race keeps the workout's own ID.
    private static func id(of part: RacePart, for workoutID: String) -> String {
        part == .race ? workoutID : "\(workoutID).\(part.rawValue)"
    }

    /// The plan's warm-up, race and cooldown, those that it has. Only itself when there's nothing around the
    /// race, or it's on a treadmill, which nobody leaves in between.
    func raceParts(units: UnitPreference) -> [RunPlan] {
        guard !isTreadmill, let structure, !structure.blocks.isEmpty,
              structure.warmup != nil || structure.cooldown != nil else { return [self] }
        // The track or course is the race's.
        func easy(_ step: WorkoutStep, _ part: RacePart, _ title: String) -> RunPlan {
            RunPlan(
                id: Self.id(of: part, for: id), date: date, title: title, isTreadmill: false,
                minutes: (step.durationSeconds ?? 0) / 60, meters: step.distanceMeters ?? 0,
                heartRateCue: UnitFormatter(units: units).target(of: step) ?? step.cue, isDone: isDone, racePart: part
            )
        }
        var race = self
        race.structure = WorkoutStructure(blocks: structure.blocks)
        race.racePart = .race
        let steps = structure.blocks.flatMap { block in Array(repeating: block.steps, count: max(1, block.repeat)).joined() }
        if steps.allSatisfy({ ($0.distanceMeters ?? 0) > 0 }) {
            (race.minutes, race.meters) = (0, steps.reduce(0) { $0 + ($1.distanceMeters ?? 0) })
        } else {
            let around = (structure.warmup?.durationSeconds ?? 0) + (structure.cooldown?.durationSeconds ?? 0)
            race.minutes = max(0, minutes - around / 60)
        }
        return [
            structure.warmup.map { easy($0, .warmup, String(localized: "Warm-up")) },
            race,
            structure.cooldown.map { easy($0, .cooldown, String(localized: "Cooldown")) },
        ].compactMap(\.self)
    }

    /// The ID of the `PlannedWorkout`, also for a race's warm-up and cooldown.
    var workoutID: String {
        guard let racePart, racePart != .race else { return id }
        return String(id.dropLast(racePart.rawValue.count + 1))
    }

    /// The plans that are done once this one is. After the race it's too late for its warm-up, which may have
    /// been recorded by something else or not at all.
    var idsDone: [String] {
        guard let racePart, let last = RacePart.allCases.firstIndex(of: racePart) else { return [id] }
        return RacePart.allCases[...last].map { Self.id(of: $0, for: workoutID) }
    }
}
