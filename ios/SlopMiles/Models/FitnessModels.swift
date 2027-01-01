import Foundation

/// `GET /api/fitness`: everything the Races tab shows besides the race list.
nonisolated struct FitnessResponse: Decodable, Sendable, Equatable {
    var todayIso: String
    var currentVdot: VdotRecord?
    /// Newest first.
    var vdotHistory: [VdotHistoryEntry]
    /// VDOT by the date of the effort behind it, oldest first; each value holds until the next.
    var vdotTrend: [DatedValue]
    /// Predicted finish times at the current VDOT; empty when there is none.
    var predictions: [RacePrediction]
    var races: [RaceInsight]
    /// Nil unless Apple Health is the run source and has data.
    var health: FitnessHealth?
}

nonisolated struct DatedValue: Decodable, Sendable, Hashable {
    var date: String
    var value: Double
}

nonisolated struct RacePrediction: Decodable, Sendable, Hashable, Identifiable {
    var label: String
    var distanceMeters: Double
    var seconds: Double
    var id: String { label }
}

/// One change to the athlete's VDOT. `value` is nil when the athlete cleared it.
nonisolated struct VdotHistoryEntry: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var recordedAt: String
    var setBy: String
    var value: Double?
    var source: String?
    var detail: String?
    var effortDate: String?
    var runId: String?
}

/// Predictions and suggestions for one race.
nonisolated struct RaceInsight: Decodable, Sendable, Hashable {
    var raceId: String
    /// Finish time the current VDOT predicts (upcoming races).
    var predictedSeconds: Double?
    var goalSeconds: Double?
    var finishSeconds: Double?
    /// The VDOT the result is worth.
    var resultVdot: Double?
    /// A logged run that looks like this race, offered while there is no result.
    var suggestedResult: SuggestedRaceResult?
    /// Offered when the result is newer than the current VDOT's effort.
    var vdotSuggestion: VdotUpdate?
}

nonisolated struct SuggestedRaceResult: Decodable, Sendable, Hashable {
    var runId: String
    var runName: String
    var finishTime: String
}

/// Body for `PUT /api/vdot`.
nonisolated struct VdotUpdate: Codable, Sendable, Hashable {
    var value: Double
    var source: String?
    var detail: String?
    var effortDate: String?
    var runId: String?
}

/// Training trends from Apple Health, oldest first. The coach works from the same numbers.
nonisolated struct FitnessHealth: Decodable, Sendable, Equatable {
    var load: [LoadDay]
    var zoneWeeks: [ZoneWeek]
    var zones: [HeartRateZone]
    /// `apple_health` when `zones` are the athlete's own from there, not worked out from the maximum and resting heart rate.
    var zonesSource: String?
    /// The athlete's own, else the highest measured or the one for their age. Nil when none is known, only guessed,
    /// and from older servers.
    var maxHeartRate: Int?
    var decoupling: [DecouplingRun]
    var vo2Max: [DatedValue]

    /// 42-day fitness, 7-day fatigue, and form (their difference) going into the day.
    nonisolated struct LoadDay: Decodable, Sendable, Hashable {
        var date: String
        var fitness: Double
        var fatigue: Double
        var form: Double
    }

    /// Seconds the week's runs spent in heart rate zones 1 to 5.
    nonisolated struct ZoneWeek: Decodable, Sendable, Hashable {
        var weekStartDate: String
        var zoneSeconds: [Double]
    }

    nonisolated struct HeartRateZone: Decodable, Sendable, Hashable {
        var zone: Int
        var minBpm: Int
        var maxBpm: Int
    }

    /// Pace-to-heart-rate drift of a longer easy outdoor run, in percent.
    nonisolated struct DecouplingRun: Decodable, Sendable, Hashable {
        var runId: String
        var date: String
        var pct: Double
    }
}

nonisolated extension AthleteZones {
    /// The athlete's own maximum goes before the one estimated from their runs.
    init(
        vdot: Double?, ownMaxHeartRate: Int?, estimatedMaxHeartRate: Int?, zones: [FitnessHealth.HeartRateZone], areApples: Bool
    ) {
        self.init(vdot: vdot, maxHeartRate: ownMaxHeartRate ?? estimatedMaxHeartRate)
        // Otherwise they'd go by a guess.
        guard areApples || estimatedMaxHeartRate != nil else { return }
        for zone in zones where zone.minBpm <= zone.maxBpm { heartRateZones[zone.zone] = zone.minBpm...zone.maxBpm }
    }
}
