import Foundation

nonisolated struct RunSplit: Codable, Sendable, Hashable, Identifiable {
    var splitNumber: Int
    var distanceMeters: Double
    var elapsedSeconds: Double
    var averageSpeedMps: Double
    /// Net change from start to end (Strava's `elevation_difference`).
    var elevationDiffMeters: Double?
    /// Climbing within the split (Apple Health runs).
    var elevationGainMeters: Double?
    var averageHeartrate: Double?

    var id: Int { splitNumber }
}

nonisolated struct RunNote: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var runId: String
    var content: String
    var source: String
    var sessionId: String?
    var createdAt: String
    var updatedAt: String

    var isFromCoach: Bool { source == "coach_chat" }
}

nonisolated struct RunCorrectionOverrides: Codable, Sendable, Hashable {
    var name: String?
    var sportType: String?
    var distanceMeters: Double?
    var movingTimeSeconds: Double?
    var elapsedTimeSeconds: Double?
    var totalElevationGainMeters: Double?
    var averageHeartrate: Double?
    var maxHeartrate: Double?
    var perceivedExertion: Double?
    var description: String?
}

nonisolated struct RunCorrectionOriginal: Codable, Sendable, Hashable {
    var name: String?
    var sportType: String?
    var distanceMeters: Double
    var movingTimeSeconds: Double
    var elapsedTimeSeconds: Double?
    var totalElevationGainMeters: Double?
    var averageSpeedMps: Double
    var averageHeartrate: Double?
    var maxHeartrate: Double?
    var perceivedExertion: Double?
    var description: String?
}

nonisolated struct RunCorrectionInfo: Codable, Sendable, Hashable {
    var reason: String
    var correctedAt: String
    var source: String
    var overrides: RunCorrectionOverrides?
    var original: RunCorrectionOriginal?
}

nonisolated struct StravaRun: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var name: String
    var sportType: String
    /// ISO timestamp (UTC).
    var startDate: String
    /// Local wall-clock ISO string (Strava's convention, also used for Apple Health runs).
    var startDateLocal: String?
    var distanceMeters: Double
    var movingTimeSeconds: Double
    var elapsedTimeSeconds: Double
    var totalElevationGainMeters: Double
    var averageSpeedMps: Double
    var maxSpeedMps: Double?
    var averageHeartrate: Double?
    var maxHeartrate: Double?
    var averageCadence: Double?
    var description: String?
    var perceivedExertion: Double?
    var sufferScore: Double?
    /// Per-kilometer splits.
    var splits: [RunSplit]?
    /// Per-mile splits, when the server has them.
    var mileSplits: [RunSplit]?
    var source: String
    var correction: RunCorrectionInfo?
    var notes: [RunNote]?
    /// True for indoor/treadmill runs (Strava `trainer`/`VirtualRun` or Apple Health `isIndoor`).
    var isIndoor: Bool?
    /// Assigned running shoe ID, when tagged.
    var shoeId: String?
    /// Extra metrics on Apple Health runs.
    var health: HealthRunSummary?

    var hasCorrectedDistance: Bool {
        correction?.overrides?.distanceMeters != nil
    }

    var hasCorrectedDistanceOrTime: Bool {
        correction?.overrides?.distanceMeters != nil || correction?.overrides?.movingTimeSeconds != nil
    }

    /// Mirrors `isTreadmillRun` in `shared/runCorrections.ts`.
    func isTreadmillRun(workout: PlannedWorkout? = nil) -> Bool {
        if workout?.isTreadmill == true { return true }
        if isIndoor == true || health?.isIndoor == true { return true }
        if sportType == "VirtualRun" { return true }
        return name.range(of: #"\b(treadmill|indoor)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /// `YYYY-MM-DD` the run happened on: its own wall clock when known, else `timeZone` (the server's).
    func localDay(in timeZone: TimeZone) -> String {
        if let local = startDateLocal, local.count >= 10 { return String(local.prefix(10)) }
        return DateFormatting.dayString(from: DateFormatting.parseTimestamp(startDate) ?? .now, in: timeZone)
    }

    /// `HH:MM` the run started at, on the same clock as `localDay`. Nil when only the day is known.
    func localTime(in timeZone: TimeZone) -> String? {
        if let local = startDateLocal, local.count >= 10 {
            return local.firstMatch(of: /^\d{4}-\d{2}-\d{2}[T ](\d{2}:\d{2})/).map { String($0.1) }
        }
        guard let date = DateFormatting.parseTimestamp(startDate) else { return nil }
        return DateFormatting.timeString(from: date, in: timeZone)
    }
}

nonisolated extension [StravaRun] {
    /// Runs recorded by the active data source, as the web's `r.source === dataSource`. Unlike
    /// plans (`DataSources.sharesHistory`), Strava and Apple Health runs are never combined: the
    /// same run can come from both.
    func from(source: String?) -> [StravaRun] {
        guard let source else { return self }
        return filter { $0.source == source }
    }

    /// A workout's runs were on a treadmill: it was planned on one, or a run was recorded indoors.
    /// As `onTreadmill` in PlanVsActual.tsx.
    func onTreadmill(for workout: PlannedWorkout) -> Bool {
        workout.isTreadmill || contains { $0.isTreadmillRun(workout: workout) }
    }

    /// The watch's total distance and pace can be shown: off a treadmill, or every treadmill run's
    /// distance has been corrected. As `hideTreadmillDistance` in PlanVsActual.tsx.
    func distanceTrusted(for workout: PlannedWorkout) -> Bool {
        guard onTreadmill(for: workout) else { return true }
        let treadmillRuns = filter { $0.isTreadmillRun(workout: workout) }
        return !treadmillRuns.isEmpty && treadmillRuns.allSatisfy(\.hasCorrectedDistance)
    }
}

nonisolated struct LiveSyncState: Codable, Sendable, Hashable {
    var source: String
    var lookbackDays: Int
    var fetchedAt: String
    var fromCache: Bool?
}

/// `GET /api/runs`
nonisolated struct RunsResponse: Codable, Sendable {
    var source: String
    var runs: [StravaRun]
    var totalCount: Int
    var liveSync: LiveSyncState?
}

/// `GET /api/runs/live` — the runs array is ignored; the app reloads `/api/runs` after syncing.
nonisolated struct LiveRunsResponse: Codable, Sendable {
    var source: String
    var fetchedAt: String
    var fromCache: Bool?
    var autoAmendmentStarted: Bool?
}

nonisolated struct RunNotesResponse: Codable, Sendable {
    var notes: [RunNote]
}
