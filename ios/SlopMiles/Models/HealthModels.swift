import Foundation

// MARK: - Server responses

/// `AppleHealthStatus` in shared/types.ts.
nonisolated struct AppleHealthStatus: Codable, Sendable, Hashable {
    /// The one device whose uploads the server accepts.
    struct Uploader: Codable, Sendable, Hashable {
        /// Missing for older apps, which don't send one.
        var id: String?
        var name: String?
    }

    var enabled: Bool
    var hasData: Bool
    var lastSyncAt: String?
    var deviceLabel: String?
    /// Nil when no device uploads, or the server is too old to say.
    var uploader: Uploader?
    var workoutsCount: Int
    var runsCount: Int
    var dailyMetricsCount: Int
    var earliestWorkoutDate: String?
    var latestWorkoutDate: String?
    var latestDailyDate: String?
}

nonisolated struct AppleHealthStatusResponse: Codable, Sendable {
    var status: AppleHealthStatus
}

/// Disabling and deleting return the new state. DELETE also returns a dictionary of deletion counts.
nonisolated struct AppleHealthStateResponse: Decodable, Sendable {
    var status: AppleHealthStatus
    var settings: AppSettings
}

/// `POST /api/apple-health/sync`.
nonisolated struct AppleHealthSyncResponse: Decodable, Sendable {
    struct Counts: Decodable, Sendable {
        var workouts: Int
        var runs: Int
        var days: Int
    }

    var status: AppleHealthStatus
    var settings: AppSettings
    var upserted: Counts?
    var deleted: Int?
    var autoAmendmentStarted: Bool?
}

/// `GarminStatus` in shared/types.ts.
nonisolated struct GarminStatus: Codable, Sendable, Hashable {
    var enabled: Bool
    var connected: Bool
    var hasData: Bool
    var mfaPending: Bool?
    var accountName: String?
    var domain: String?
    var autoPushWorkouts: Bool
    var lastSyncAt: String?
    var lastSyncError: String?
    var lastWorkoutPushAt: String?
    var lastWorkoutPushError: String?
    var pushedWorkoutsCount: Int
    var workoutsCount: Int
    var runsCount: Int
    var dailyMetricsCount: Int
    var earliestWorkoutDate: String?
    var latestWorkoutDate: String?
    var latestDailyDate: String?
}

nonisolated struct GarminStatusResponse: Decodable, Sendable {
    var status: GarminStatus
}

nonisolated struct GarminLoginResponse: Decodable, Sendable {
    var status: String
    var mfaSessionId: String?
    var message: String?
    var garmin: GarminStatus
    var settings: AppSettings?
}

nonisolated struct GarminStateResponse: Decodable, Sendable {
    var ok: Bool?
    var status: GarminStatus
    var settings: AppSettings
}

nonisolated struct GarminSyncCounts: Decodable, Sendable {
    var workoutsUpserted: Int
    var runsUpserted: Int
    var dailyMetricsUpserted: Int
}

nonisolated struct GarminSyncResponse: Decodable, Sendable {
    var ok: Bool?
    var synced: GarminSyncCounts?
    var status: GarminStatus
    var settings: AppSettings
    var autoAmendmentStarted: Bool?
}

nonisolated struct GarminWorkoutPushResult: Decodable, Sendable {
    var pushed: Int
    var updated: Int
    var removed: Int
    var skipped: Int
    var errors: [String]
}

nonisolated struct GarminWorkoutPushResponse: Decodable, Sendable {
    var ok: Bool?
    var result: GarminWorkoutPushResult
    var status: GarminStatus
    var settings: AppSettings
}

nonisolated struct GarminClearWorkoutsResponse: Decodable, Sendable {
    var ok: Bool?
    var removed: Int
    var errors: [String]?
    var status: GarminStatus
    var settings: AppSettings
}

nonisolated struct HealthLap: Codable, Sendable, Hashable {
    var index: Int
    var kind: String
    /// Set when the watch logged both kilometer and mile segments; show the athlete's units.
    var unit: UnitPreference?
    var startOffsetSeconds: Double
    var durationSeconds: Double
    var distanceMeters: Double?
    var averageSpeedMps: Double?
    var averageHeartrate: Double?
    var maxHeartrate: Double?
    var averagePowerWatts: Double?
    var averageCadenceSpm: Double?
    var elevationGainMeters: Double?
}

/// Extra metrics on Apple Health runs (`SyncedRun.health`).
nonisolated struct HealthRunSummary: Codable, Sendable, Hashable {
    var activityType: String
    var isIndoor: Bool?
    var sourceName: String?
    var deviceName: String?
    var activeEnergyKcal: Double?
    var effortScore: Double?
    var estimatedEffortScore: Double?
    var temperatureC: Double?
    var humidityPercent: Double?
    var minHeartrate: Double?
    var heartRateRecoveryBpm: Double?
    var averagePowerWatts: Double?
    var maxPowerWatts: Double?
    var averageStrideLengthMeters: Double?
    var averageVerticalOscillationCm: Double?
    var averageGroundContactTimeMs: Double?
    var hrZoneSeconds: [Double]?
    var aerobicDecouplingPct: Double?
    var trimp: Double?
    var laps: [HealthLap]?
    var hasSeries: Bool?
}

// MARK: - Uploads (`AppleHealthSyncRequest`)

/// `[secondsSinceStart, value]` pairs.
typealias HealthSeriesPoints = [[Double]]

nonisolated struct HealthStatUpload: Codable, Sendable, Hashable {
    var avg: Double?
    var min: Double?
    var max: Double?
    var sum: Double?

    var isEmpty: Bool { avg == nil && min == nil && max == nil && sum == nil }
}

nonisolated struct HealthWorkoutUpload: Codable, Sendable, Hashable {
    struct Stats: Codable, Sendable, Hashable {
        var heartRate: HealthStatUpload?
        var runningPower: HealthStatUpload?
        var runningSpeed: HealthStatUpload?
        var strideLength: HealthStatUpload?
        var verticalOscillation: HealthStatUpload?
        var groundContactTime: HealthStatUpload?
        var stepCount: HealthStatUpload?
        var cyclingPower: HealthStatUpload?
        var cyclingCadence: HealthStatUpload?
    }

    struct Event: Codable, Sendable, Hashable {
        var type: String
        var start: String
        var end: String?
    }

    struct Activity: Codable, Sendable, Hashable {
        var activityType: String
        var start: String
        var end: String?
        var durationSeconds: Double?
        var distanceMeters: Double?
        var averageHeartrate: Double?
    }

    struct Series: Codable, Sendable, Hashable {
        var heartRate: HealthSeriesPoints?
        var distance: HealthSeriesPoints?
        var speed: HealthSeriesPoints?
        var power: HealthSeriesPoints?
        var cadence: HealthSeriesPoints?
        var strideLength: HealthSeriesPoints?
        var verticalOscillation: HealthSeriesPoints?
        var groundContactTime: HealthSeriesPoints?
        var altitude: HealthSeriesPoints?
    }

    var id: String
    var activityType: String
    var isIndoor: Bool?
    var startDate: String
    var endDate: String
    var timeZone: String?
    var durationSeconds: Double
    var distanceMeters: Double?
    var activeEnergyKcal: Double?
    var elevationAscendedMeters: Double?
    var elevationDescendedMeters: Double?
    var sourceName: String?
    var sourceBundleId: String?
    var deviceName: String?
    var deviceModel: String?
    var temperatureC: Double?
    var humidityPercent: Double?
    var averageMETs: Double?
    var effortScore: Double?
    var estimatedEffortScore: Double?
    var heartRateRecoveryBpm: Double?
    var stats: Stats?
    var events: [Event]?
    var activities: [Activity]?
    var series: Series?
}

nonisolated struct HealthSleepUpload: Codable, Sendable, Hashable {
    var inBedMinutes: Double?
    var asleepMinutes: Double?
    var coreMinutes: Double?
    var deepMinutes: Double?
    var remMinutes: Double?
    var awakeMinutes: Double?
    var bedtime: String?
    var wakeTime: String?
}

nonisolated struct HealthDailyUpload: Codable, Sendable, Hashable {
    var date: String
    var restingHeartRate: Double?
    var hrvSdnnMs: Double?
    var respiratoryRate: Double?
    var oxygenSaturationPct: Double?
    var wristTemperatureC: Double?
    var vo2Max: Double?
    var walkingHeartRateAverage: Double?
    var heartRateRecoveryBpm: Double?
    var steps: Double?
    var activeEnergyKcal: Double?
    var exerciseMinutes: Double?
    var daylightMinutes: Double?
    var bodyMassKg: Double?
    var bodyFatPct: Double?
    var sleep: HealthSleepUpload?

    /// True when nothing besides the date was recorded.
    var isEmpty: Bool {
        restingHeartRate == nil && hrvSdnnMs == nil && respiratoryRate == nil && oxygenSaturationPct == nil
            && wristTemperatureC == nil && vo2Max == nil && walkingHeartRateAverage == nil
            && heartRateRecoveryBpm == nil && steps == nil && activeEnergyKcal == nil && exerciseMinutes == nil
            && daylightMinutes == nil && bodyMassKg == nil && bodyFatPct == nil && sleep == nil
    }
}

nonisolated struct HealthCharacteristicsUpload: Codable, Sendable, Hashable {
    var dateOfBirth: String?
    var biologicalSex: String?
    var heightCm: Double?
}

nonisolated struct AppleHealthSyncRequest: Encodable, Sendable {
    struct Device: Encodable, Sendable {
        var id: String?
        var name: String?
        var model: String?
        var systemVersion: String?
        var appVersion: String?
    }

    var enable: Bool?
    /// Replaces the device that uploads now, which the server refuses from then on.
    var takeOver: Bool?
    var device: Device?
    var characteristics: HealthCharacteristicsUpload?
    var workouts: [HealthWorkoutUpload]?
    var deletedWorkoutIds: [String]?
    var dailyMetrics: [HealthDailyUpload]?
    var final: Bool
}

// MARK: - Data sources

/// Mirrors shared/dataSources.ts.
nonisolated enum DataSources {
    /// Apple Health and Garmin share the athlete's real training history; demo has its own.
    static func sharesHistory(_ a: String?, _ b: String?) -> Bool {
        guard let a, let b else { return true }
        if a == b { return true }
        return (a == "demo") == (b == "demo")
    }

    static func label(_ source: String?) -> String {
        switch source {
        case "demo": String(localized: "Demo")
        case "garmin": String(localized: "Garmin")
        default: String(localized: "Apple Health")
        }
    }

    static func watchLabel(_ source: String?) -> String {
        switch source {
        case "garmin": String(localized: "Garmin")
        case "apple_health": String(localized: "Apple Watch")
        default: String(localized: "Watch")
        }
    }
}

extension HealthRunSummary {
    /// The laps the run card lists, or nil when there are fewer than two. The watch can log
    /// kilometer and mile segments side by side (tagged `unit`); this keeps the athlete's units.
    func displayedLaps(units: UnitPreference) -> [HealthLap]? {
        guard let laps else { return nil }
        let tagged = laps.compactMap(\.unit)
        let shown = tagged.first.map { fallback in
            let unit = tagged.contains(units) ? units : fallback
            return laps.filter { $0.unit == unit }
        } ?? laps
        return shown.count > 1 ? shown : nil
    }
}
