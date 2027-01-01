import Foundation

/// How a run's numbers and steps read, on the watch and on the iPhone.
nonisolated enum RunFormat {
    /// Like a stopwatch at the track: "46", "99", then "1:40", and "102:05" instead of hours.
    static func clock(_ seconds: Double) -> String {
        let total = Int(seconds.rounded())
        return total < 100 ? "\(total)" : String(format: "%d:%02d", total / 60, total % 60)
    }
    /// How long a completed workout lasted: "43" + "s" under a minute, "1:13" from a minute up.
    static func summaryDuration(_ seconds: Double) -> (value: String, unit: String?) {
        let total = max(0, Int(seconds.rounded()))
        return total < 60 ? ("\(total)", "s") : (String(format: "%d:%02d", total / 60, total % 60), nil)
    }
    /// How long a run is planned to be: "95 min", to go with its clock.
    static func minutes(_ minutes: Double) -> String { String(localized: "\(Int(minutes.rounded())) min") }
    /// "38.4", "99.6" or "1:40.2", for track splits and short reps.
    static func tenths(_ seconds: Double) -> String {
        let total = Int((seconds * 10).rounded())
        return "\(clock(Double(total / 10))).\(total % 10)"
    }
    /// How long a step took: to the tenth when it's a short rep.
    static func result(_ seconds: Double, of step: RunStep) -> String {
        step.isShortRep ? tenths(seconds) : clock(seconds)
    }
    /// How a hard part went: its average pace when it went by time, since how long it took is no news,
    /// and else how long it took. On a treadmill the belt sets the pace, so that's its time too.
    static func result(_ result: RunStepResult, of engine: RunEngine) -> String {
        if !engine.isTreadmill, case .time = result.step.goal, result.speed > 0 {
            return UnitFormatter(units: engine.units).pace(speedMps: result.speed)
        }
        return self.result(result.seconds, of: result.step)
    }
    /// How long a split took: to the tenth on the track, but not every mile or km.
    static func split(_ split: RepSplit, of step: RunStep) -> String {
        step.isRepByDistance ? tenths(split.seconds) : clock(split.seconds)
    }
    /// A running clock counts the seconds that have passed. On screen it shows tenths, so that it's
    /// clear at a glance that it's running, wherever the screen can keep up.
    static func elapsed(_ seconds: Double, tenths: Bool = false) -> String {
        tenths ? self.tenths((seconds * 10).rounded(.down) / 10) : clock(seconds.rounded(.down))
    }
    /// A countdown reaches 0:00 when it's over, not a second before.
    static func left(_ seconds: Double, tenths: Bool = false) -> String {
        tenths ? self.tenths((seconds * 10).rounded(.up) / 10) : clock(seconds.rounded(.up))
    }
    /// A rest or warm-up counts down to zero, then up: "35", "0", "+12".
    static func countdown(_ seconds: Double, tenths: Bool = false) -> String {
        seconds > (tenths ? -0.1 : -1) ? left(max(0, seconds), tenths: tenths) : "+\(elapsed(-seconds, tenths: tenths))"
    }

    static func clock(_ clock: RunEngine.MainClock, tenths: Bool = false) -> String {
        switch clock {
        case .left(let left): countdown(left, tenths: tenths)
        case .step(let seconds), .run(let seconds): elapsed(seconds, tenths: tenths)
        }
    }

    static func range(_ range: ClosedRange<Double>) -> String {
        let (from, to) = (clock(range.lowerBound), clock(range.upperBound))
        return from == to ? from : "\(from)–\(to)"
    }

    /// "On target", "2s fast", "3s slow": how far outside the range.
    static func verdict(_ split: (seconds: Double, target: ClosedRange<Double>?)) -> (text: String, verdict: PaceVerdict)? {
        guard let target = split.target else { return nil }
        let verdict = PaceVerdict(seconds: split.seconds, target: target)
        let off = PaceVerdict.secondsOff(split.seconds, target: target)
        switch verdict {
        case .onTarget: return (String(localized: "On target"), verdict)
        case .tooFast: return (String(localized: "\(-off)s fast"), verdict)
        case .tooSlow: return (String(localized: "\(off)s slow"), verdict)
        }
    }

    /// "640" and "m" for a rep, "2.35" and "mi" for longer.
    static func distance(_ meters: Double, units: UnitPreference, long: Bool) -> (value: String, unit: String) {
        guard long else { return ("\(Int(meters.rounded()))", "m") }
        let formatter = UnitFormatter(units: units)
        return (String(format: "%.2f", formatter.distanceValue(meters: meters)), formatter.unitLabel)
    }

    /// "Last 400", "Last 1000", "Last mile"
    static func splitName(_ meters: Double, units: UnitPreference) -> String {
        let unit = UnitFormatter(units: units).metersPerUnit
        if abs(meters - unit) < 10 { return units == .mi ? String(localized: "mile") : String(localized: "km") }
        if meters <= 1000 { return "\(Int(meters.rounded()))" }
        return String(format: "%.2f %@", meters / unit, units.rawValue)
    }

    /// What's left of a step: "1.5 laps left" on a track, else "640 m left" or "2.35 mi left".
    static func left(_ meters: Double, of engine: RunEngine, long: Bool) -> String {
        if let lap = engine.lapMeters, !long || engine.step.isRepByDistance {
            return String(localized: "\(String(format: "%.1f", meters / lap)) laps left")
        }
        let shown = distance(meters, units: engine.units, long: long)
        return String(localized: "\(shown.value) \(shown.unit) left")
    }

    /// How far into a rep a split is: "800", or "3 mi" on a long one.
    static func splitMark(_ meters: Double, of step: RunStep, units: UnitPreference) -> String {
        if step.isRepByDistance { return "\(Int(meters.rounded()))" }
        let formatter = UnitFormatter(units: units)
        let distance = formatter.distanceValue(meters: meters).formatted(.number.precision(.fractionLength(0...2)))
        return "\(distance) \(formatter.unitLabel)"
    }

    /// Belt speed on its own: "9.2".
    static func speed(_ metersPerSecond: Double, units: UnitPreference) -> String {
        String(format: "%.1f", metersPerSecond / UnitFormatter(units: units).speedUnitMps)
    }

    static func incline(_ percent: Double) -> String {
        percent.formatted(.number.precision(.fractionLength(0...1)))
    }

    /// The plan with repeats together: "4 × 1200 m in 4:48–4:54", and after it the zone that is.
    static func lines(of plan: RunPlan, units: UnitPreference) -> [String] {
        func text(_ step: RunStep) -> String {
            let zone = step.target.zoneRange == nil ? nil : step.target.zone?.name
            return [summary(of: step, units: units, isTreadmill: plan.isTreadmill), zone].compactMap(\.self).joined(separator: " · ")
        }
        guard let structure = plan.structure else {
            return [text(RunStep.steps(for: plan, units: units)[0]), plan.heartRateCue].compactMap(\.self)
        }
        var lines: [String] = []
        if let warmup = structure.warmup { lines.append(text(RunStep(kind: .warmup, target: warmup, row: ""))) }
        for (index, block) in structure.blocks.enumerated() {
            for step in RunStep.steps(of: block, index: index, iteration: 0, units: units) {
                let times = block.repeat > 1 && step.kind == .work ? "\(block.repeat) × " : ""
                lines.append(times + text(step))
            }
            if let optional = block.optional {
                lines.append(String(localized: "+\(optional.repeat) if \(optional.condition)"))
            }
        }
        if let cooldown = structure.cooldown { lines.append(text(RunStep(kind: .cooldown, target: cooldown, row: ""))) }
        return lines
    }

    /// One line on what a step asks for: "800 m in 3:12–3:17", "200 m in 38–40 s", "2 min easy".
    static func summary(of step: RunStep, units: UnitPreference, isTreadmill: Bool) -> String {
        let formatter = UnitFormatter(units: units)
        let goal = formatter.goal(of: step.target)
        // On its own in a sentence, "38–40" needs its unit.
        let total = isTreadmill ? nil : step.target.targetTotal.map { $0.upperBound < 99.5 ? "\(range($0)) s" : range($0) }
        let target = total ?? formatter.target(of: step.target, treadmill: isTreadmill) ?? step.target.cue
        switch step.kind {
        case .warmup: return [String(localized: "Warm up"), goal, target].compactMap(\.self).joined(separator: " · ")
        case .cooldown:
            // What's left of the day is rarely a round number.
            let goal = step.target.durationSeconds.flatMap { $0 >= 120 ? minutes($0 / 60) : nil } ?? goal
            return [String(localized: "Cool down"), goal, target].compactMap(\.self).joined(separator: " · ")
        case .recovery: return [goal ?? String(localized: "Rest"), target ?? String(localized: "easy")].joined(separator: " · ")
        case .work, .steady, .extra:
            guard let goal else { return target ?? String(localized: "Run") }
            guard let target else { return goal }
            return !isTreadmill && step.target.targetTotal != nil ? String(localized: "\(goal) in \(target)") : "\(goal) · \(target)"
        }
    }

    /// A step to set the belt for: "Warm up · 10 min", "Run · 3 min · Hard but controlled".
    static func beltName(of step: RunStep, units: UnitPreference) -> String {
        let isHard = step.kind == .work
        return [isHard ? String(localized: "Run") : name(of: step), UnitFormatter(units: units).goal(of: step.target), isHard ? step.target.cue : nil]
            .compactMap(\.self).joined(separator: " · ")
    }

    static func name(of step: RunStep) -> String {
        switch step.kind {
        case .steady: String(localized: "Run")
        case .warmup: String(localized: "Warm up")
        case .cooldown: String(localized: "Cool down")
        case .recovery: String(localized: "Rest")
        case .extra: String(localized: "Plan done")
        case .work:
            if step.isOptional { String(localized: "Extra rep") }
            else if let rep = step.rep, let count = step.repCount, count > 1 { String(localized: "Rep \(rep) of \(count)") }
            else { String(localized: "Hard part") }
        }
    }
}
