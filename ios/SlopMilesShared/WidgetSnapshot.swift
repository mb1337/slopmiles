import Foundation

/// The server's theme accent and widget background, as `0xRRGGBB` for light and dark mode.
nonisolated protocol WidgetThemed {
    var accentLight: UInt32 { get }
    var accentDark: UInt32 { get }
    var backgroundLight: UInt32 { get }
    var backgroundDark: UInt32 { get }
}

/// What the home and lock screen widgets show, written by the app into the shared App Group
/// whenever its training weeks change, and read by the widget extension (which never talks to
/// the server itself). Compiled into both targets, so it only uses Foundation.
///
/// It holds the current and next training week and the upcoming workouts, so the widget can
/// move on to the next week and the next workout at midnight without the app running.
nonisolated struct WidgetSnapshot: Codable, Sendable, Equatable, WidgetThemed {
    nonisolated struct Week: Codable, Sendable, Equatable {
        /// Local `YYYY-MM-DD`, inclusive.
        var startDate: String
        var endDate: String
        /// All logged moving time this week.
        var loggedMinutes: Double
        /// Logged moving time between the first and last planned day (what the app's progress bar uses).
        var planWindowMinutes: Double
        /// The plan's target minutes; 0 when the week has no plan.
        var targetMinutes: Double
        /// The app's week stats, already formatted in the athlete's units ("22.1 mi", "9:28 /mi",
        /// "+262 ft", "148 bpm" or "—"). Optional so snapshots saved by older builds still decode.
        var distance: String?
        var pace: String?
        var elevation: String?
        var heartRate: String?

        func contains(_ day: String) -> Bool { startDate <= day && day <= endDate }

        /// How much of the target is done, capped at 1 (0 without a target).
        var progress: Double {
            guard targetMinutes > 0 else { return 0 }
            return min(1, max(0, planWindowMinutes / targetMinutes))
        }

        /// Whole percent of the target, capped at 150 like the app's volume header.
        var percent: Int {
            guard targetMinutes > 0 else { return 0 }
            return min(150, Int((planWindowMinutes / targetMinutes * 100).rounded()))
        }
    }

    nonisolated struct Workout: Codable, Sendable, Equatable, Identifiable {
        var id: String
        /// Local `YYYY-MM-DD`.
        var date: String
        /// Local 24h `HH:MM`, when it has one.
        var scheduledTime: String?
        var title: String
        /// `WorkoutType` raw value.
        var workoutType: String
        /// Localized type label ("Easy", "Long Run", …).
        var typeLabel: String
        /// The type's accent color as `0xRRGGBB`.
        var typeColorHex: UInt32
        var targetDurationMinutes: Double
        /// Already formatted in the athlete's units ("5.0 mi"); nil when there's no distance target.
        var targetDistance: String?
        var isDone: Bool
    }

    var accentLight: UInt32
    var accentDark: UInt32
    var backgroundLight: UInt32
    var backgroundDark: UInt32
    var weeks: [Week]
    /// Planned workouts from today on (rest days excluded), oldest first.
    var workouts: [Workout]
    /// The server's time zone identifier, which the days above are in. Optional so snapshots
    /// saved by older builds still decode.
    var timeZone: String?

    /// The calendar whose midnight moves the widget to the next day.
    var calendar: Calendar {
        var calendar = Calendar.current
        if let zone = timeZone.flatMap(TimeZone.init(identifier:)) { calendar.timeZone = zone }
        return calendar
    }

    func week(containing day: String) -> Week? {
        weeks.first { $0.contains(day) }
    }

    /// The first workout on or after `day` that isn't done yet.
    func nextWorkout(onOrAfter day: String) -> Workout? {
        workouts
            .filter { $0.date >= day && !$0.isDone }
            .min { ($0.date, $0.scheduledTime ?? "") < ($1.date, $1.scheduledTime ?? "") }
    }

    /// Local `YYYY-MM-DD` for a date, the format plan days use.
    static func dayString(from date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// The deep link a widget tap opens: the Training tab at `day` (the next workout's day),
    /// or just the Training tab without one. Parsed by `NotificationRoute(appURL:)` in the app.
    static func trainingURL(day: String?) -> URL {
        var components = URLComponents()
        components.scheme = "slopmiles"
        components.host = "training"
        if let day { components.queryItems = [URLQueryItem(name: "date", value: day)] }
        return components.url ?? URL(string: "slopmiles://training")!
    }

    /// The last day the snapshot says anything about.
    var lastDay: String? {
        (weeks.map(\.endDate) + workouts.map(\.date)).max()
    }
}

/// Reads and writes the widgets' snapshots in the App Group's shared defaults.
nonisolated enum WidgetSnapshotStore {
    /// Widget kind identifiers, used to reload timelines from the app.
    static let trainingWidgetKind = "TrainingWeekWidget"
    static let fitnessWidgetKind = "FitnessWidget"

    private static let key = "widgetSnapshot.v1"
    private static let fitnessKey = "fitnessSnapshot.v1"

    /// `SlopMilesAppGroup` in Info.plist, set from the `SLOPMILES_APP_GROUP` build setting.
    static var appGroupID: String? {
        Bundle.main.object(forInfoDictionaryKey: "SlopMilesAppGroup") as? String
    }

    static var defaults: UserDefaults? {
        appGroupID.flatMap { UserDefaults(suiteName: $0) }
    }

    static func load(from defaults: UserDefaults? = Self.defaults) -> WidgetSnapshot? {
        read(key, from: defaults)
    }

    static func loadFitness(from defaults: UserDefaults? = Self.defaults) -> FitnessSnapshot? {
        read(fitnessKey, from: defaults)
    }

    /// Saves the snapshot, or clears it when `nil` (signed out). Returns whether anything changed.
    @discardableResult
    static func save(_ snapshot: WidgetSnapshot?, to defaults: UserDefaults? = Self.defaults) -> Bool {
        write(snapshot, key, to: defaults)
    }

    @discardableResult
    static func saveFitness(_ snapshot: FitnessSnapshot?, to defaults: UserDefaults? = Self.defaults) -> Bool {
        write(snapshot, fitnessKey, to: defaults)
    }

    private static func read<Value: Decodable>(_ key: String, from defaults: UserDefaults?) -> Value? {
        guard let data = defaults?.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Value.self, from: data)
    }

    private static func write<Value: Codable & Equatable>(_ snapshot: Value?, _ key: String, to defaults: UserDefaults?) -> Bool {
        guard let defaults else { return false }
        guard let snapshot else {
            guard defaults.object(forKey: key) != nil else { return false }
            defaults.removeObject(forKey: key)
            return true
        }
        if read(key, from: defaults) == snapshot { return false }
        guard let data = try? JSONEncoder().encode(snapshot) else { return false }
        defaults.set(data, forKey: key)
        return true
    }
}
