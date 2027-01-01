import SwiftUI

/// What a workout consists of: its sets and steps with their targets and descriptions. Mirrors
/// shared/workoutOutline.ts.
nonisolated struct WorkoutOutline: Sendable, Hashable {
    struct Step: Sendable, Hashable {
        var isRest: Bool
        /// The exercise, or how far or long to run.
        var title: String
        /// "10/leg", "3:12–3:17", "Hard but controlled".
        var facts: [String]
        var description: String?
    }

    struct Part: Sendable, Hashable {
        /// "6 ×", "Warmup".
        var label: String
        var description: String?
        var steps: [Step]
        /// "+1 if you feel good".
        var optional: String?
    }

    var parts: [Part] = []

    var hasDescriptions: Bool {
        parts.contains { $0.description != nil || $0.steps.contains { $0.description != nil } }
    }

    init(_ structure: WorkoutStructure, isTreadmill: Bool, units: UnitFormatter) {
        func step(_ step: WorkoutStep) -> Step {
            let isRest = step.purpose == "recovery"
            let zone = step.zoneRange == nil ? nil : step.zone?.name
            let goal = units.goal(of: step)
            return Step(
                isRest: isRest, title: isRest ? String(localized: "Rest") : goal ?? String(localized: "Open"),
                facts: [isRest ? goal : nil, units.target(of: step, treadmill: isTreadmill), zone, step.cue?.nonEmpty].compactMap(\.self),
                description: step.description?.nonEmpty
            )
        }
        if let warmup = structure.warmup { parts.append(Part(label: Self.warmup, steps: [step(warmup)])) }
        parts += structure.blocks.map { block in
            Part(
                label: Self.label(block.repeat), description: block.description?.nonEmpty, steps: block.steps.map(step),
                optional: block.optional.map { String(localized: "+\($0.repeat) if \($0.condition)") }
            )
        }
        if let cooldown = structure.cooldown { parts.append(Part(label: Self.cooldown, steps: [step(cooldown)])) }
    }

    init(_ structure: StrengthStructure, units: UnitFormatter) {
        func step(_ step: StrengthStep) -> Step {
            let isRest = step.purpose == "recovery"
            let amount = step.reps?.nonEmpty ?? units.goal(of: WorkoutStep(durationSeconds: step.durationSeconds))
            let name = step.name?.nonEmpty ?? (isRest ? String(localized: "Rest") : nil)
            return Step(
                isRest: isRest, title: name ?? amount ?? String(localized: "Open"),
                facts: [name == nil ? nil : amount].compactMap(\.self), description: step.description?.nonEmpty
            )
        }
        if let warmup = structure.warmup { parts.append(Part(label: Self.warmup, steps: [step(warmup)])) }
        parts += structure.blocks.map { block in
            Part(label: Self.label(block.repeat), description: block.description?.nonEmpty, steps: block.steps.map(step))
        }
        if let cooldown = structure.cooldown { parts.append(Part(label: Self.cooldown, steps: [step(cooldown)])) }
    }

    private static var warmup: String { String(localized: "Warmup") }
    private static var cooldown: String { String(localized: "Cooldown") }
    private static func label(_ repeats: Int) -> String { repeats > 1 ? "\(repeats) ×" : String(localized: "Main") }

    /// A Markdown list, for a copied plan.
    var markdown: String {
        parts.flatMap { part in
            ["- **\(part.label)** \(part.description ?? "")".trimmingCharacters(in: .whitespaces)]
                + part.steps.map { step in
                    let line = ([step.title] + step.facts).joined(separator: " · ")
                    return "  - " + [line, step.description].compactMap(\.self).joined(separator: ". ")
                }
                + [part.optional.map { "  - \($0)" }].compactMap(\.self)
        }
        .joined(separator: "\n")
    }
}

nonisolated extension PlannedWorkout {
    /// The workout's own steps, without strength added to it. Nil when it has none.
    func outline(units: UnitFormatter) -> WorkoutOutline? {
        if workoutType == .strength { return strengthStructure.map { WorkoutOutline($0, units: units) } }
        return structure.map { WorkoutOutline($0, isTreadmill: isTreadmill, units: units) }
    }

    /// The strength added to the workout. Nil when its text already has the routine, as on older plans.
    func addedStrengthOutline(units: UnitFormatter) -> WorkoutOutline? {
        guard workoutType != .strength, let name = normalizedStrengthAddon, !name.contains("\n") else { return nil }
        return strengthStructure.map { WorkoutOutline($0, units: units) }
    }
}

nonisolated extension WorkoutTemplate {
    func outline(units: UnitFormatter) -> WorkoutOutline? {
        if isStrength { return strengthStructure.map { WorkoutOutline($0, units: units) } }
        return structure.map { WorkoutOutline($0, isTreadmill: isTreadmill, units: units) }
    }
}

/// The sets and steps one below the other, each with what the coach says about it (`WorkoutOutline.tsx`).
struct WorkoutOutlineView: View {
    let outline: WorkoutOutline

    @ScaledMetric(relativeTo: .footnote) private var labelWidth: CGFloat = 68

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(outline.parts.enumerated()), id: \.offset) { _, part in
                Hairline()
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(part.label)
                        .bodyFont(13, weight: .bold)
                        .foregroundStyle(SlopTheme.muted)
                        .frame(width: labelWidth, alignment: .leading)
                    VStack(alignment: .leading, spacing: 6) {
                        if let description = part.description {
                            Text(description).foregroundStyle(SlopTheme.body)
                        }
                        ForEach(Array(part.steps.enumerated()), id: \.offset) { row($1) }
                        if let optional = part.optional {
                            Text(optional).foregroundStyle(SlopTheme.secondary)
                        }
                    }
                    .bodyFont(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 10)
                .accessibilityElement(children: .combine)
            }
            Hairline()
        }
    }

    private func row(_ step: WorkoutOutline.Step) -> some View {
        let facts = step.facts.map { " · \($0)" }.joined()
        let title = step.isRest ? Text(step.title) : Text(step.title).bold().foregroundStyle(SlopTheme.ink)
        return VStack(alignment: .leading, spacing: 2) {
            Text("\(title)\(facts)")
            if let description = step.description { Text(description) }
        }
        .foregroundStyle(SlopTheme.secondary)
    }
}
