import Foundation

nonisolated enum DateFormatting {
    private static var calendar: Calendar { Calendar.current }

    /// `YYYY-MM-DD` for a date (the format the server uses for plan and race days), in this
    /// phone's time zone unless given another.
    static func dayString(from date: Date, in timeZone: TimeZone = .current) -> String {
        var calendar = calendar
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// `HH:MM` (24h) for a date.
    static func timeString(from date: Date, in timeZone: TimeZone) -> String {
        var calendar = calendar
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    /// Today in the server's time zone; views use `AppSession.today`.
    static func today(in timeZone: TimeZone) -> String { dayString(from: .now, in: timeZone) }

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

    /// "Dec 8", or "Dec 8, 2025" when that isn't this year, for lists that go back further.
    static func monthDay(_ day: String, yearUnlessIn today: String) -> String {
        guard day.prefix(4) != today.prefix(4), let date = parseDay(day) else { return monthDay(day) }
        return date.formatted(.dateTime.month(.abbreviated).day().year())
    }

    /// "Dec 8", the day an ISO-8601 timestamp falls on in `timeZone`.
    static func monthDay(ofTimestamp timestamp: String, in timeZone: TimeZone) -> String {
        guard let date = parseTimestamp(timestamp) else { return monthDay(timestamp) }
        return monthDay(dayString(from: date, in: timeZone))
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

    /// "Dec 14 – Dec 20", or "Dec 15 – Dec 21, 2025" when the week didn't end this year.
    static func weekRange(_ start: String, _ end: String, yearUnlessIn today: String) -> String {
        "\(monthDay(start)) – \(monthDay(end, yearUnlessIn: today))"
    }

    /// "07:00" -> "7:00 AM" in the user's locale.
    static func clockTime(_ hhmm: String) -> String {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2,
              let date = calendar.date(from: DateComponents(hour: parts[0], minute: parts[1]))
        else { return hhmm }
        return date.formatted(date: .omitted, time: .shortened)
    }

    /// "Dec 20, 3:05 AM CST", an ISO-8601 timestamp in `timeZone`.
    static func dateTime(_ timestamp: String, in timeZone: TimeZone) -> String {
        guard let date = parseTimestamp(timestamp) else { return timestamp }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened)
        style.timeZone = timeZone
        let formatted = date.formatted(style)
        if let zone = timeZone.abbreviation(for: date) {
            return "\(formatted) \(zone)"
        }
        return formatted
    }

    static func relative(_ timestamp: String) -> String {
        guard let date = parseTimestamp(timestamp) else { return timestamp }
        return date.formatted(.relative(presentation: .named))
    }

    static func relative(_ date: Date, relativeTo now: Date = .now) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.dateTimeStyle = .named
        return formatter.localizedString(for: date, relativeTo: now)
    }

    /// "just now", "11m ago", "3h ago", then the date and time.
    static func ago(_ date: Date, now: Date) -> String {
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 45 { return String(localized: "just now") }
        let minutes = Int(seconds / 60)
        if minutes < 60 { return String(localized: "\(minutes)m ago") }
        let hours = minutes / 60
        if hours < 24 { return String(localized: "\(hours)h ago") }
        return date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    /// "in 23 days", "tomorrow", "today", "5 days ago"
    static func countdown(to day: String, from today: String) -> String {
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
