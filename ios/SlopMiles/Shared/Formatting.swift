import Foundation

nonisolated enum DateFormatting {
    private static var calendar: Calendar { Calendar.current }

    /// Local `YYYY-MM-DD` for a date (the format the server uses for plan and race days).
    static func dayString(from date: Date) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static var today: String { dayString(from: .now) }

    /// Parses `YYYY-MM-DD` as local midnight.
    static func parseDay(_ day: String) -> Date? {
        let parts = day.prefix(10).split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// Parses ISO-8601 timestamps with or without fractional seconds.
    static func parseTimestamp(_ value: String) -> Date? {
        if let date = try? Date(value, strategy: .iso8601.year().month().day().time(includingFractionalSeconds: true)) {
            return date
        }
        return try? Date(value, strategy: .iso8601)
    }

    /// Strava's `startDateLocal` is wall-clock time with a misleading `Z`; read it as local time.
    static func parseLocalWallClock(_ value: String) -> Date? {
        let trimmed = value.replacingOccurrences(of: "Z", with: "")
        let parts = trimmed.split(whereSeparator: { "-T:.".contains($0) }).compactMap { Int($0) }
        guard parts.count >= 5 else { return nil }
        return calendar.date(from: DateComponents(
            year: parts[0], month: parts[1], day: parts[2],
            hour: parts[3], minute: parts[4], second: parts.count > 5 ? parts[5] : 0
        ))
    }

    static func daysBetween(_ from: String, _ to: String) -> Int? {
        guard let a = parseDay(from), let b = parseDay(to) else { return nil }
        return calendar.dateComponents([.day], from: a, to: b).day
    }

    /// "Mon, Dec 8"
    static func shortDay(_ day: String) -> String {
        guard let date = parseDay(day) else { return day }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    /// "Dec 8"
    static func monthDay(_ day: String) -> String {
        guard let date = parseDay(day) else { return day }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    /// "Mon"
    static func weekdayAbbreviation(_ day: String) -> String {
        guard let date = parseDay(day) else { return "" }
        return date.formatted(.dateTime.weekday(.abbreviated))
    }

    /// "Saturday, Dec 12"
    static func weekdayMonthDay(_ day: String) -> String {
        guard let date = parseDay(day) else { return day }
        return date.formatted(.dateTime.weekday(.wide).month(.abbreviated).day())
    }

    /// "Dec 14 – Dec 20" (the web's week selector label).
    static func weekRange(_ start: String, _ end: String) -> String {
        "\(monthDay(start)) – \(monthDay(end))"
    }

    /// "Saturday, April 18, 2027"
    static func longDay(_ day: String) -> String {
        guard let date = parseDay(day) else { return day }
        return date.formatted(date: .complete, time: .omitted)
    }

    /// "Dec 8 – 14" or "Dec 29 – Jan 4"
    static func range(_ start: String, _ end: String) -> String {
        guard let a = parseDay(start), let b = parseDay(end) else { return "\(start) – \(end)" }
        return (a..<max(a, b).addingTimeInterval(1)).formatted(.interval.month(.abbreviated).day())
    }

    /// "07:00" -> "7:00 AM" in the user's locale.
    static func clockTime(_ hhmm: String) -> String {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2,
              let date = calendar.date(from: DateComponents(hour: parts[0], minute: parts[1]))
        else { return hhmm }
        return date.formatted(date: .omitted, time: .shortened)
    }

    static func relative(_ timestamp: String) -> String {
        guard let date = parseTimestamp(timestamp) else { return timestamp }
        return date.formatted(.relative(presentation: .named))
    }

    /// "in 23 days", "tomorrow", "today", "5 days ago"
    static func countdown(to day: String, from today: String = DateFormatting.today) -> String {
        guard let days = daysBetween(today, day) else { return "" }
        switch days {
        case 0: return String(localized: "Today")
        case 1: return String(localized: "Tomorrow")
        case -1: return String(localized: "Yesterday")
        case 2...: return String(localized: "in \(days) days")
        default: return String(localized: "\(-days) days ago")
        }
    }
}

/// Distance/pace formatting in the athlete's preferred units (Settings → athlete → units).
nonisolated struct UnitFormatter: Sendable, Hashable {
    var units: UnitPreference

    private static let metersPerMile = 1609.344

    var unitLabel: String { units == .mi ? "mi" : "km" }
    var metersPerUnit: Double { units == .mi ? Self.metersPerMile : 1000 }

    func distanceValue(meters: Double) -> Double { meters / metersPerUnit }

    /// "5.2 mi" — one decimal, like the web's `formatDistance`.
    func distance(meters: Double) -> String {
        "\(distanceValue(meters: meters).formatted(.number.precision(.fractionLength(1)).grouping(.never))) \(unitLabel)"
    }

    func distance(km: Double) -> String { distance(meters: km * 1000) }

    /// Seconds per unit for a speed in m/s, or nil when not moving.
    func paceSeconds(speedMps: Double) -> Double? {
        guard speedMps > 0.1 else { return nil }
        return metersPerUnit / speedMps
    }

    /// "8:32 /mi" (`formatPace`: whole minutes, rounded seconds).
    func pace(speedMps: Double) -> String {
        guard speedMps > 0 else { return "—" }
        let perUnit = metersPerUnit / speedMps
        var minutes = Int(perUnit / 60)
        var seconds = Int((perUnit.truncatingRemainder(dividingBy: 60)).rounded())
        if seconds == 60 { minutes += 1; seconds = 0 }
        return String(format: "%d:%02d /%@", minutes, seconds, unitLabel)
    }

    static func minutesSeconds(_ seconds: Double) -> String {
        let total = Int(seconds.rounded())
        return String(format: "%d:%02d", total / 60, total % 60)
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
