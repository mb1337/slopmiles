import Foundation

/// How a strength workout's steps read, on the watch and on the iPhone.
nonisolated enum StrengthFormat {
    /// Where the workout is: "Set 2 of 3", "Rest".
    static func title(of part: StrengthPart) -> String {
        switch part.kind {
        case .steady: return String(localized: "Strength")
        case .warmup: return String(localized: "Warm up")
        case .cooldown: return String(localized: "Cool down")
        case .recovery: return String(localized: "Rest")
        case .extra: return String(localized: "Plan done")
        case .work:
            guard let set = part.set, let count = part.setCount else { return String(localized: "One set") }
            return String(localized: "Set \(set) of \(count)")
        }
    }

    /// The exercise, or what to do in a warm-up or cooldown.
    static func name(of part: StrengthPart) -> String { part.target.name?.nonEmpty ?? title(of: part) }

    /// "10/leg", or "45 sec" for a hold. Nil when neither was planned.
    static func amount(of part: StrengthPart) -> String? {
        part.target.reps?.nonEmpty ?? part.seconds.flatMap { UnitFormatter(units: .mi).goal(of: WorkoutStep(durationSeconds: $0)) }
    }

    /// "Split squat · 10/leg", "Rest · 60 sec", "Hip mobility · 5 min".
    static func summary(of part: StrengthPart) -> String {
        [name(of: part), amount(of: part)].compactMap(\.self).joined(separator: " · ")
    }

    /// The plan with repeats together: "3 × Split squat · 10/leg".
    static func lines(of structure: StrengthStructure) -> [String] {
        var lines: [String] = []
        for part in StrengthPart.parts(of: structure) where (part.set ?? 1) == 1 {
            let times = part.kind == .work ? part.setCount.map { "\($0) × " } ?? "" : ""
            lines.append(times + summary(of: part))
        }
        return lines
    }

    /// What the button that ends this step says.
    static func button(after engine: StrengthEngine) -> String {
        switch engine.part.kind {
        case .recovery: String(localized: "Start Set")
        case .warmup where engine.part.seconds != nil: String(localized: "Start")
        default: String(localized: "Done")
        }
    }
}
