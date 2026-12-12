import Foundation

nonisolated enum UnitPreference: String, LenientStringEnum, CaseIterable {
    case mi, km
    static let unknownCase = UnitPreference.mi
}

nonisolated enum ThemeColorID: String, LenientStringEnum, CaseIterable {
    case tangerine, cobalt, matcha, berry, grape, slate
    static let unknownCase = ThemeColorID.tangerine
}

nonisolated struct AthleteProfile: Codable, Sendable, Hashable {
    var name: String
    var goalEvent: String?
    var runDaysPerWeek: Int?
    var preferredLongRunDay: String?
    var units: UnitPreference
    var injuriesOrConstraints: String?
    var coachingPhilosophy: String?
    var strengthDaysPerWeek: Int?
    var strengthEquipment: String?
    var strengthNotes: String?
}

nonisolated struct ScheduleConfig: Codable, Sendable, Hashable {
    var enabled: Bool
    var dayOfWeek: Int
    var hour: Int
    var minute: Int
    var timezone: String
    var lookbackDays: Int
}

/// The subset of `AppSettings` the app displays. Unknown keys are ignored by `JSONDecoder`.
nonisolated struct AppSettings: Codable, Sendable, Hashable {
    var dataSource: String
    var aiProvider: String
    var themeColor: ThemeColorID
    /// "system", "light" or "dark" — the web header's light/dark toggle.
    var themeMode: String?
    var stravaConnected: Bool
    var stravaAthleteName: String?
    var athlete: AthleteProfile
    var schedule: ScheduleConfig
    var currentVdot: VdotRecord?
    /// Local 24h "HH:MM" per lowercase weekday name.
    var defaultWorkoutTimes: [String: String]?
    var appleHealth: AppleHealthStatus?
}

/// The athlete's current Daniels VDOT, which anchors training paces.
nonisolated struct VdotRecord: Codable, Sendable, Hashable {
    var value: Double
    var source: String
    var detail: String
    var effortDate: String
    var runId: String?
    var setBy: String
    var updatedAt: String
}

nonisolated struct VdotHistoryEntry: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var recordedAt: String
    var setBy: String
    var value: Double?
    var source: String?
    var detail: String?
    var effortDate: String?
}

nonisolated struct VdotResponse: Codable, Sendable {
    var currentVdot: VdotRecord?
    var history: [VdotHistoryEntry]
}
