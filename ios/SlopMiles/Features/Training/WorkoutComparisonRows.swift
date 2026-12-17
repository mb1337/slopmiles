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
            var note: String?
            if times > 1 {
                note = String(localized: "\(step.completed) of \(times)")
                if heartRate == nil, !onTreadmill, step.pieces.count > 1, let slowest = step.pieces.map(\.averageSpeedMps).min() {
                    note? += " · " + String(localized: "slowest \(units.paceClock(speedMps: slowest))")
                }
            } else {
                note = hasDistanceGoal || onTreadmill ? howLong : howFar
            }
            return PlanVsActualRow(
                label: times > 1 ? "\(times) × \(name)" : name,
                planned: units.target(of: step.planned, treadmill: onTreadmill) ?? (onlyOneHardPart ? paceCue : nil),
                actual: heartRate.map { "\(Int($0.rounded())) bpm" }
                    ?? (onTreadmill ? nil : step.average.map { units.pace(speedMps: $0.averageSpeedMps) }),
                note: step.average == nil ? nil : note
            )
        }
    }
}

extension UnitFormatter {
    /// "800 m", "1 mi", "90 sec" or "15 min" (`formatStepGoal`). Nil when the step is open-ended.
    nonisolated func goal(of step: WorkoutStep) -> String? {
        if let duration = step.durationSeconds {
            let total = Int(duration.rounded())
            let (minutes, seconds) = (total / 60, total % 60)
            if total < 60 || (total < 120 && seconds != 0) { return "\(total) sec" }
            return seconds == 0 ? "\(minutes) min" : String(format: "%d:%02d min", minutes, seconds)
        }
        guard let meters = step.distanceMeters else { return nil }
        // Track distances and round miles or kilometers read as written, whatever the athlete's units.
        let miles = meters / 1609.344
        if miles > 0.95, abs(miles - miles.rounded()) * 1609.344 < 10 { return "\(Int(miles.rounded())) mi" }
        if meters.truncatingRemainder(dividingBy: 1000) == 0 { return "\(Int(meters / 1000)) km" }
        return meters < 2000 ? "\(Int(meters)) m" : distance(meters: meters)
    }

    /// Meters per second in one mph or km/h.
    nonisolated var speedUnitMps: Double { (units == .mi ? 1609.344 : 1000) / 3600 }

    /// "6:25–6:35 /mi" or "150–160 bpm", or on a treadmill "9.2 mph at 1% · 150–160 bpm"
    /// (`formatStepTarget`). Nil when the step has no range.
    nonisolated func target(of step: WorkoutStep, treadmill: Bool = false) -> String? {
        if treadmill {
            var speed: String?
            if let slow = step.minSpeedMps, let fast = step.maxSpeedMps {
                let (from, to) = (String(format: "%.1f", slow / speedUnitMps), String(format: "%.1f", fast / speedUnitMps))
                speed = "\(from == to ? from : "\(from)–\(to)") \(units == .mi ? "mph" : "km/h")"
            }
            let incline = step.inclinePercent.map { $0.formatted(.number.precision(.fractionLength(0...1))) + "%" }
            let belt = speed.map { speed in incline.map { "\(speed) at \($0)" } ?? speed } ?? incline.map { "\($0) incline" }
            var heartRate = step
            heartRate.minSpeedMps = nil
            let parts = [belt, target(of: heartRate)].compactMap(\.self)
            return parts.isEmpty ? nil : parts.joined(separator: " · ")
        }
        if let slow = step.minSpeedMps, let fast = step.maxSpeedMps {
            let (from, to) = (paceClock(speedMps: fast), paceClock(speedMps: slow))
            return "\(from == to ? from : "\(from)–\(to)") /\(unitLabel)"
        }
        guard let low = step.minHeartrate, let high = step.maxHeartrate else { return nil }
        return "\(Int(low))–\(Int(high)) bpm"
    }
}
