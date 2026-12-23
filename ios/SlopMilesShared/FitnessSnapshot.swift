import Foundation

/// What the Fitness widget shows: the Races tab's training load, VDOT and VO2max. The app saves it
/// apart from `WidgetSnapshot` because it comes from its own request. Foundation only, like that one.
nonisolated struct FitnessSnapshot: Codable, Sendable, Equatable, WidgetThemed {
    /// One day's training load: 42-day fitness, 7-day fatigue, and form going into the day.
    nonisolated struct Day: Codable, Sendable, Equatable {
        /// Local `YYYY-MM-DD`.
        var date: String
        var fitness: Double
        var fatigue: Double
        var form: Double
    }

    /// Six weeks: long enough to see fitness move, short enough to read at widget size.
    static let chartDays = 42

    var accentLight: UInt32
    var accentDark: UInt32
    var backgroundLight: UInt32
    var backgroundDark: UInt32
    /// The last `chartDays` days, oldest first; empty until there's enough heart rate data.
    var load: [Day]
    var vdot: Double?
    /// The latest Apple Watch estimate.
    var vo2Max: Double?
    /// The server's time zone identifier, which the days above are in.
    var timeZone: String

    var today: Day? { load.last }

    /// How much fitness moved in four weeks; nil without that much history.
    var fitnessChange: Double? {
        guard let today, load.count > 28 else { return nil }
        return today.fitness - load[load.count - 29].fitness
    }

    var calendar: Calendar {
        var calendar = Calendar.current
        if let zone = TimeZone(identifier: timeZone) { calendar.timeZone = zone }
        return calendar
    }

    /// The deep link a widget tap opens, parsed by `NotificationRoute(appURL:)` in the app.
    static let racesURL = URL(string: "slopmiles://races")!
}
