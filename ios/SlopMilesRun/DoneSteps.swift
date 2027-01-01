import Foundation

/// The steps that were done, in a few plain lines for where others read them, as on Strava. Only how far or long:
/// no targets, cues or descriptions, and no warm-up or cooldown. What was skipped or broken off isn't counted.
nonisolated enum DoneSteps {
    /// Where a workout in Health has them. The iPhone reads it when it uploads the workout to Strava.
    static let healthKey = "SlopMilesSteps"

    fileprivate static func line(_ parts: [String]) -> String { parts.joined(separator: " · ") }
    fileprivate static func times(_ count: Int, _ text: String) -> String { count > 1 ? "\(count) × \(text)" : text }
}

nonisolated extension RunEngine {
    /// "4 × 1200 m · 3 min rest", a line for each block. Nil for a run without steps.
    var doneSteps: String? {
        guard plan?.structure != nil else { return nil }
        let units = UnitFormatter(units: units)
        var blocks: Set<Int> = []
        let lines = results.compactMap(\.step.block).filter { blocks.insert($0).inserted }
            .compactMap { doneLine(ofBlock: $0, units: units) }
        return lines.joined(separator: "\n").nonEmpty
    }

    /// Nil when none of its hard parts were finished.
    private func doneLine(ofBlock block: Int, units: UnitFormatter) -> String? {
        let done = results.filter { $0.step.block == block && ($0.step.kind == .recovery || !$0.isCutShort) }
        let reps = done.filter { $0.step.kind == .work }
        let sets = Set(reps.map(\.step.iteration)).count
        guard sets > 0 else { return nil }
        var rows: Set<String> = []
        let steps = done.filter { rows.insert($0.step.row).inserted }.map { result in
            let goal = units.goal(of: result.step.target)
            guard result.step.kind == .recovery else { return goal ?? String(localized: "Open") }
            return goal.map { String(localized: "\($0) rest") } ?? String(localized: "Rest")
        }
        let isOneRep = Set(reps.map(\.step.row)).count == 1
        return DoneSteps.times(sets, sets == 1 || isOneRep ? DoneSteps.line(steps) : "(\(DoneSteps.line(steps)))")
    }
}

nonisolated extension StrengthEngine {
    /// "3 × Split squat · 10/leg", without the rests. Nil for a workout without steps.
    var doneSteps: String? {
        guard plan != nil else { return nil }
        let sets = exercises.filter { $0.done > 0 }.map { DoneSteps.times($0.done, StrengthFormat.summary(of: $0.part)) }
        return sets.joined(separator: "\n").nonEmpty
    }
}
