import Foundation

/// One line of a plan vs. actual table.
nonisolated struct PlanVsActualRow: Hashable {
    var label: String
    var planned: String?
    var actual: String?
    /// Smaller text under the actual value.
    var note: String?
}

extension WorkoutComparison {
    /// Mirrors `comparisonRows` in shared/workoutComparison.ts: warmup and cooldown only say how
    /// long they were, and recoveries are left out. `paceCue` is the plan's own wording, for a
    /// hard part with no range of its own.
    nonisolated func rows(units: UnitFormatter, paceCue: String?) -> [PlanVsActualRow] {
        let shown = steps.filter { $0.kind == .warmup || $0.kind == .work || $0.kind == .cooldown }
        let onlyOneHardPart = shown.filter { $0.kind == .work }.count == 1
        return shown.map { step in
            let goal = units.goal(of: step.planned)
            let howFar = step.average.map { units.distance(meters: $0.distanceMeters) }
            let howLong = step.average.map { UnitFormatter.compactDuration(seconds: $0.durationSeconds) }
            let hasDistanceGoal = step.planned.distanceMeters != nil
            guard step.kind == .work else {
                return PlanVsActualRow(
                    label: step.kind == .warmup ? String(localized: "Warmup") : String(localized: "Cooldown"),
                    // In the same units as what was run, unlike a rep's familiar track distance.
                    planned: step.planned.distanceMeters.map { units.distance(meters: $0) } ?? goal,
                    actual: hasDistanceGoal ? howFar : howLong
                )
            }

            let times = step.planned.repeat ?? 1
            let name = goal ?? String(localized: "Hard part")
            let onTreadmill = treadmill == true
            let heartRate = step.planned.minHeartrate == nil && !onTreadmill ? nil : step.average?.averageHeartrate
            // A rep is judged by its total time, like its target, with the pace beside it.
            let byTotalTime = !onTreadmill && heartRate == nil && step.planned.targetTotal != nil
            let pace = step.average.map { units.pace(speedMps: $0.averageSpeedMps) }
            let extra = step.optionalCompleted.flatMap { $0 > 0 ? String(localized: "+\($0) optional") : nil }
            var note: String?
            if times > 1 || extra != nil {
                let slowest = heartRate == nil && !onTreadmill && step.pieces.count > 1
                    ? (byTotalTime
                        ? step.pieces.max { $0.durationSeconds < $1.durationSeconds }
                        : step.pieces.min { $0.averageSpeedMps < $1.averageSpeedMps })
                    : nil
                note = [
                    String(localized: "\(step.completed) of \(times)"),
                    extra,
                    byTotalTime ? pace : nil,
                    slowest.map {
                        let value = byTotalTime
                            ? UnitFormatter.duration(seconds: $0.durationSeconds)
                            : units.paceClock(speedMps: $0.averageSpeedMps)
                        return String(localized: "slowest \(value)")
                    },
                ].compactMap(\.self).joined(separator: " · ")
            } else {
                note = byTotalTime ? pace : hasDistanceGoal || onTreadmill ? howLong : howFar
            }
            return PlanVsActualRow(
                label: times > 1 ? "\(times) × \(name)" : name,
                planned: units.target(of: step.planned, treadmill: onTreadmill) ?? (onlyOneHardPart ? paceCue : nil),
                actual: heartRate.map { "\(Int($0.rounded())) bpm" }
                    ?? (onTreadmill ? nil : byTotalTime
                        ? step.average.map { UnitFormatter.duration(seconds: $0.durationSeconds) }
                        : pace),
                note: step.average == nil ? nil : note
            )
        }
    }
}
