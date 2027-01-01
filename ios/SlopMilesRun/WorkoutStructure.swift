import Foundation

nonisolated enum UnitPreference: String, LenientStringEnum, CaseIterable {
    case mi, km
    static let unknownCase = UnitPreference.mi
}

/// One step of a structured workout: a time or a distance, or neither when the athlete ends it.
/// Mirrors `WorkoutStep` in shared/types.ts.
nonisolated struct WorkoutStep: Codable, Sendable, Hashable {
    var durationSeconds: Double?
    var distanceMeters: Double?
    var minSpeedMps: Double?
    var maxSpeedMps: Double?
    var minHeartrate: Double?
    var maxHeartrate: Double?
    /// The `TargetZone` that the pace or heart rate range is, also one that this version doesn't know. In a saved or
    /// shared workout it comes without the range.
    var targetZone: String?
    /// What to set a treadmill's incline to.
    var inclinePercent: Double?
    /// How far apart to give splits on a distance step: 200 or 400. Nil means every mile or km.
    var splitMeters: Double?
    /// How the step should feel: "Hard but controlled".
    var cue: String?
    /// How to run it, in a sentence or two.
    var description: String?
    /// `work` or `recovery` on the steps of a block.
    var purpose: String?
    /// How many times the step is done. Only in comparisons.
    var `repeat`: Int?
}

nonisolated struct WorkoutStructure: Codable, Sendable, Hashable {
    struct Block: Codable, Sendable, Hashable {
        /// More repeats the athlete may add on the day, on top of `repeat`.
        struct Extra: Codable, Sendable, Hashable {
            var `repeat`: Int
            /// When to add them: "you feel good".
            var condition: String
        }

        var `repeat`: Int
        var steps: [WorkoutStep]
        var optional: Extra?
        /// What the set is for or how to run it, in a sentence or two.
        var description: String?

        enum CodingKeys: String, CodingKey { case `repeat`, steps, optional, description }

        init(repeat: Int, steps: [WorkoutStep], optional: Extra? = nil, description: String? = nil) {
            self.repeat = `repeat`
            self.steps = steps
            self.optional = optional
            self.description = description
        }

        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.repeat = try c.decodeIfPresent(Int.self, forKey: .repeat) ?? 1
            self.steps = try c.decode([WorkoutStep].self, forKey: .steps)
            self.optional = try c.decodeIfPresent(Extra.self, forKey: .optional)
            self.description = try c.decodeIfPresent(String.self, forKey: .description)
        }
    }

    var warmup: WorkoutStep?
    var blocks: [Block]
    var cooldown: WorkoutStep?

    /// Only what the watch shows, for what is sent to it or kept in Health.
    var withoutDescriptions: WorkoutStructure {
        var structure = self
        structure.warmup?.description = nil
        structure.cooldown?.description = nil
        for block in structure.blocks.indices {
            structure.blocks[block].description = nil
            for step in structure.blocks[block].steps.indices { structure.blocks[block].steps[step].description = nil }
        }
        return structure
    }
}

extension WorkoutStep {
    /// From here on a distance step is checked every mile or km, by pace, instead of by its total time.
    nonisolated static let longStepMeters = 3000.0

    /// Short enough, or split finely enough, to be a rep and not a marathon-pace section or a race.
    nonisolated var isRepLength: Bool { distanceMeters.map { splitMeters != nil || $0 <= Self.longStepMeters } ?? false }

    /// The seconds a rep should take in all, when it's short enough to go by that. Mirrors
    /// `isTimedRep` in shared/workoutStructure.ts.
    nonisolated var targetTotal: ClosedRange<Double>? {
        guard let meters = distanceMeters, let slow = minSpeedMps, let fast = maxSpeedMps,
              slow > 0, fast >= slow, isRepLength else { return nil }
        return meters / fast...meters / slow
    }
}
