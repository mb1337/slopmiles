import Foundation

/// Distance/pace formatting in the athlete's preferred units (Settings → athlete → units).
nonisolated struct UnitFormatter: Sendable, Hashable {
    var units: UnitPreference

    private static let metersPerMile = 1609.344

    var unitLabel: String { units == .mi ? "mi" : "km" }
    var metersPerUnit: Double { units == .mi ? Self.metersPerMile : 1000 }

    func distanceValue(meters: Double) -> Double { meters / metersPerUnit }

    /// "5.2 mi" — one decimal by default, like the web's `formatDistance`.
    func distance(meters: Double, decimals: Int = 1) -> String {
        "\(distanceValue(meters: meters).formatted(.number.precision(.fractionLength(decimals)).grouping(.never))) \(unitLabel)"
    }

    /// Formats a meter distance for a decimal text field in `units`, e.g. "5.00".
    func distanceInput(meters: Double) -> String {
        guard meters.isFinite, meters > 0 else { return "" }
        return String(format: "%.2f", distanceValue(meters: meters))
    }

    /// Parses a user-entered distance in `units` into meters (0 < m <= 500,000), or nil if invalid.
    func parseDistanceMeters(_ raw: String) -> Double? {
        let normalized = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: ",", with: ".")
        guard normalized.wholeMatch(of: /(?:\d+(?:\.\d+)?|\.\d+)/) != nil,
              let value = Double(normalized),
              value.isFinite, value > 0
        else { return nil }
        let meters = ((value * metersPerUnit) * 10).rounded() / 10
        guard meters > 0, meters <= 500_000 else { return nil }
        return meters
    }

    func distance(km: Double) -> String { distance(meters: km * 1000) }

    /// "8:32 /mi" (`formatPace`: whole minutes, rounded seconds).
    func pace(speedMps: Double) -> String {
        guard speedMps > 0 else { return "—" }
        return "\(paceClock(speedMps: speedMps)) /\(unitLabel)"
    }

    /// "8:32" — pace without its unit (`formatPaceClock`).
    func paceClock(speedMps: Double) -> String {
        guard speedMps > 0 else { return "—" }
        let perUnit = metersPerUnit / speedMps
        var minutes = Int(perUnit / 60)
        var seconds = Int((perUnit.truncatingRemainder(dividingBy: 60)).rounded())
        if seconds == 60 { minutes += 1; seconds = 0 }
        return String(format: "%d:%02d", minutes, seconds)
    }

    /// "1:02:03" or "45:10"
    static func duration(seconds: Double) -> String {
        let total = Int(seconds.rounded())
        let h = total / 3600, m = (total % 3600) / 60, s = total % 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s) : String(format: "%d:%02d", m, s)
    }

    /// "4h 7m", "4h 0m" or "45 min" (`formatMinutes`).
    static func minutes(_ minutes: Double) -> String {
        let total = max(0, Int(minutes.rounded()))
        let h = total / 60, m = total % 60
        return h > 0 ? "\(h)h \(m)m" : "\(m) min"
    }

    /// "1h 36m", "54m 10s" or "40s" (`formatDuration`).
    static func compactDuration(seconds: Double) -> String {
        let h = Int(seconds) / 3600
        let m = (Int(seconds) % 3600) / 60
        let s = Int(seconds.truncatingRemainder(dividingBy: 60).rounded())
        if h > 0 { return "\(h)h \(m)m" }
        if m > 0 { return s > 0 ? "\(m)m \(s)s" : "\(m)m" }
        return "\(s)s"
    }

    func elevation(meters: Double) -> String {
        units == .mi
            ? "\(Int((meters * 3.28084).rounded())) ft"
            : "\(Int(meters.rounded())) m"
    }
}

extension String {
    /// The trimmed string, or nil when it's blank.
    nonisolated var nonEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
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

    /// "3:12–3:17" for a rep, "6:25–6:35 /mi" for longer or timed steps, or "150–160 bpm", or on a treadmill "9.2 mph at 1% · 150–160 bpm"
    /// (`formatStepTarget`). A zone without its range goes by its name: "Easy pace". Nil when the step has no target.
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
        if let total = step.targetTotal {
            let (from, to) = (Self.duration(seconds: total.lowerBound), Self.duration(seconds: total.upperBound))
            return from == to ? from : "\(from)–\(to)"
        }
        if let slow = step.minSpeedMps, let fast = step.maxSpeedMps {
            let (from, to) = (paceClock(speedMps: fast), paceClock(speedMps: slow))
            return "\(from == to ? from : "\(from)–\(to)") /\(unitLabel)"
        }
        guard let low = step.minHeartrate, let high = step.maxHeartrate else { return step.zone?.name }
        return "\(Int(low))–\(Int(high)) bpm"
    }
}
