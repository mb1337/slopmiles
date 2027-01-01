import Foundation

nonisolated enum StrengthActivityType: String, LenientStringEnum {
    case traditional, functional, core
    case other

    static let unknownCase = StrengthActivityType.other
}

/// One step of a structured strength workout: timed holds/rests use `durationSeconds`;
/// rep-based sets omit it (advance on the watch when done) and carry `reps`.
/// Mirrors `StrengthStep` in shared/types.ts.
nonisolated struct StrengthStep: Codable, Sendable, Hashable {
    var name: String?
    var durationSeconds: Double?
    var reps: String?
    /// `work` or `recovery` on the steps of a block.
    var purpose: String?
    /// How to do it, in a sentence or two. Missing on plans from before the coach wrote these.
    var description: String?
}

nonisolated struct StrengthStructure: Codable, Sendable, Hashable {
    struct Block: Codable, Sendable, Hashable {
        var `repeat`: Int
        var steps: [StrengthStep]
        /// What the set is for or how to do it, in a sentence or two.
        var description: String?

        enum CodingKeys: String, CodingKey { case `repeat`, steps, description }

        init(repeat: Int, steps: [StrengthStep], description: String? = nil) {
            self.repeat = `repeat`
            self.steps = steps
            self.description = description
        }

        init(from decoder: any Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            self.repeat = try c.decodeIfPresent(Int.self, forKey: .repeat) ?? 1
            self.steps = try c.decode([StrengthStep].self, forKey: .steps)
            self.description = try c.decodeIfPresent(String.self, forKey: .description)
        }
    }

    var title: String?
    var activity: StrengthActivityType?
    var warmup: StrengthStep?
    var blocks: [Block]
    var cooldown: StrengthStep?
}

/// A planned strength workout, on a day of its own or added to a run or rest day, as the iPhone
/// hands it to the watch app.
nonisolated struct StrengthPlan: Codable, Sendable, Hashable, Identifiable {
    /// Made from the `PlannedWorkout` it came from, whose own ID belongs to the day's run.
    var id: String
    /// Local `YYYY-MM-DD`.
    var date: String
    var title: String
    /// Nil when it's added to a day, whose minutes are the run's.
    var minutes: Double?
    var structure: StrengthStructure
    var isDone: Bool
    /// It was started by itself, on no plan.
    var isAdHoc: Bool?
    /// The athlete skipped it. Nil from an iPhone app that didn't know skipping.
    var isSkipped: Bool?

    static func id(for workoutID: String) -> String { "\(workoutID).strength" }

    /// Total work sets across all blocks without allocating a `StrengthEngine`.
    var setCount: Int {
        structure.blocks.reduce(0) { total, block in
            total + max(1, block.repeat) * block.steps.count { $0.purpose != "recovery" }
        }
    }
}

/// One step of a strength workout, with repeats written out.
nonisolated struct StrengthPart: Codable, Sendable, Hashable {
    var kind: RunStep.Kind
    var target: StrengthStep
    /// The same for every repeat of a step: `0.1` is the second step of the first block.
    var row: String
    /// Which time through its block this is, when there's more than one.
    var set: Int?
    var setCount: Int?

    /// Nil when the athlete ends it.
    var seconds: Double? { target.durationSeconds.flatMap { $0 > 0 ? $0 : nil } }

    /// A plan's steps in the order they're done. Without a plan it's one step.
    static func parts(of structure: StrengthStructure?) -> [StrengthPart] {
        var parts: [StrengthPart] = []
        if let warmup = structure?.warmup { parts.append(StrengthPart(kind: .warmup, target: warmup, row: "warmup")) }
        for (index, block) in (structure?.blocks ?? []).enumerated() {
            let count = max(1, block.repeat)
            for set in 1...count {
                parts += block.steps.enumerated().map { position, step in
                    StrengthPart(
                        kind: step.purpose == "recovery" ? .recovery : .work, target: step, row: "\(index).\(position)",
                        set: count > 1 ? set : nil, setCount: count > 1 ? count : nil
                    )
                }
            }
        }
        if let cooldown = structure?.cooldown { parts.append(StrengthPart(kind: .cooldown, target: cooldown, row: "cooldown")) }
        return parts.isEmpty ? [StrengthPart(kind: .steady, target: StrengthStep(), row: "steady")] : parts
    }
}
