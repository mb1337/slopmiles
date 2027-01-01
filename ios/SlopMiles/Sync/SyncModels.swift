import Foundation

/// Entity types participating in delta sync (`shared/sync.ts`) and CloudKit zones.
nonisolated enum SyncEntityType: String, Codable, Sendable, CaseIterable, Hashable {
    // Tier 1: user-authored, bidirectional
    case plannedWorkout = "planned_workout"
    case savedWorkout = "saved_workout"
    case shoe = "shoe"
    case course = "course"
    case race = "race"
    case vdotEntry = "vdot_entry"
    case runShoe = "run_shoe"
    case runNote = "run_note"
    case runCorrection = "run_correction"
    case athleteSettings = "athlete_settings"

    // Tier 2: lightweight telemetry summaries (single-writer in CloudKit, synced from server when paired)
    case activityRun = "activity_run"
    case activityOther = "activity_other"
    case dailyMetrics = "daily_metrics"

    // Tier 3: coach artifacts (server-owned, replicated read-only to local DB for offline access)
    case weeklyReview = "weekly_review"
    case assessment = "assessment"
    case roadmap = "roadmap"
    case coachMemory = "coach_memory"
    case coachChatSession = "coach_chat_session"
    case coachChatMessage = "coach_chat_message"
}

/// Mutually exclusive active sync transport. Never runs iCloud and Server sync simultaneously.
nonisolated enum SyncTransport: Sendable, Equatable {
    case icloud
    case server(URL)
    case none

    var label: String {
        switch self {
        case .icloud: String(localized: "iCloud")
        case .server(let url): url.host() ?? url.absoluteString
        case .none: String(localized: "This Device Only")
        }
    }
}

/// Notice written to CloudKit when another device switches from iCloud to a self-hosted server,
/// so an iPad can prompt the user to pair instead of silently diverging.
nonisolated struct SyncMovedToServerNotice: Codable, Sendable, Equatable {
    var host: String
    var deviceName: String
    var movedAt: String
}

nonisolated struct SyncTombstone: Codable, Sendable, Hashable {
    var entityType: SyncEntityType
    var entityId: String
    var deletedAt: String
    var syncRev: Int?
}

/// First-class planned workout record decoupled from `weekly_reports` (`SyncPlannedWorkout` in shared/sync.ts).
nonisolated struct SyncPlannedWorkout: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var date: String
    var reportId: String?
    var dataSource: String
    var origin: String // "manual" | "coach"
    var workout: PlannedWorkout
    var createdAt: String
    var updatedAt: String
    var syncRev: Int?
}

/// Coach weekly review record decoupled from planned workouts (`SyncWeeklyReview` in shared/sync.ts).
nonisolated struct SyncWeeklyReview: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var createdAt: String
    var amendedAt: String?
    var assessmentId: String?
    var weekStartDate: String
    var weekEndDate: String
    var planStartDate: String
    var planEndDate: String
    var dataSource: String
    var generatorMode: String
    var modelUsed: String
    var triggerType: String
    var runsCount: Int
    var totalDistanceKm: Double
    var totalMovingSeconds: Double
    var totalElevationMeters: Double
    var avgHeartrate: Double?
    var reviewMarkdown: String
    var nextWeekTargetDistanceKm: Double?
    var nextWeekTargetMinutes: Double?
    var followUpQuestions: [CoachFollowUpQuestion]?
    var planVdot: VdotRecord?
    var unread: Bool
    var syncRev: Int?
}

nonisolated struct TimestampedSetting<Value: Codable & Sendable & Hashable>: Codable, Sendable, Hashable {
    var value: Value
    var updatedAt: String
}

nonisolated struct SyncedSettingsPayload: Codable, Sendable, Hashable {
    var athlete: TimestampedSetting<AthleteProfile>?
    var schedule: TimestampedSetting<ScheduleConfig>?
    var defaultWorkoutTimes: TimestampedSetting<[String: String]>?
    var notifications: TimestampedSetting<PushNotificationConfig>?
    var themeColor: TimestampedSetting<ThemeColorID>?
    var themeMode: TimestampedSetting<String>?
    /// Where zones 2 to 5 start in the iPhone's Apple Health, for the iPad. The server gets them with the health data.
    var heartRateZones: TimestampedSetting<[Int]>?

    var isEmpty: Bool {
        athlete == nil && schedule == nil && defaultWorkoutTimes == nil
            && notifications == nil && themeColor == nil && themeMode == nil && heartRateZones == nil
    }

    /// When each was changed, by its key in the database.
    var versions: [(key: String, updatedAt: String)] {
        [
            ("athlete", athlete?.updatedAt), ("schedule", schedule?.updatedAt),
            ("defaultWorkoutTimes", defaultWorkoutTimes?.updatedAt), ("notifications", notifications?.updatedAt),
            ("themeColor", themeColor?.updatedAt), ("themeMode", themeMode?.updatedAt),
            ("heartRateZones", heartRateZones?.updatedAt),
        ].compactMap { key, updatedAt in updatedAt.map { (key, $0) } }
    }
}

nonisolated struct SyncRunShoeAssignment: Codable, Sendable, Hashable {
    var runId: String
    var shoeId: String
    var assignedAt: String
}

nonisolated struct SyncRunCorrection: Codable, Sendable, Hashable {
    var runId: String
    var reason: String
    var overrides: RunCorrectionOverrides
    var originalSnapshot: RunCorrectionOriginal?
    var source: String
    var createdAt: String
    var updatedAt: String
}

nonisolated struct SyncDailyMetricsRecord: Codable, Sendable, Hashable {
    var source: String
    var metrics: HealthDailyUpload
    var updatedAt: String
}

nonisolated struct SyncOtherActivityRecord: Codable, Sendable, Hashable {
    var source: String
    var workout: HealthWorkoutUpload
    var updatedAt: String
}

nonisolated struct SyncShoeRecord: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var name: String
    var brand: String?
    var initialDistanceMeters: Double
    var maxDistanceMeters: Double?
    var isDefault: Bool
    var retired: Bool
    var retiredAt: String?
    var hasImage: Bool
    var imageUpdatedAt: String?
    var imageHash: String?
    var notes: String?
    var accentColor: String?
    var curationPending: Bool?
    var sortOrder: Int
    var createdAt: String
    var updatedAt: String
}

nonisolated extension SyncShoeRecord {
    /// Keeps when, which tells the server that it was removed, and isn't just missing here. Later than the photo,
    /// whose time can come from a clock that's ahead.
    mutating func removePhoto(at now: String) {
        guard hasImage || imageHash != nil else { return }
        let photoAt = imageUpdatedAt.flatMap(DateFormatting.parseTimestamp)
        imageUpdatedAt = max(now, photoAt.map { LocalDatabase.isoNow($0.addingTimeInterval(0.01)) } ?? "")
        (hasImage, imageHash) = (false, nil)
    }

    init(from shoe: Shoe) {
        self.id = shoe.id
        self.name = shoe.name
        self.brand = shoe.brand
        self.initialDistanceMeters = shoe.initialDistanceMeters
        self.maxDistanceMeters = shoe.maxDistanceMeters
        self.isDefault = false
        self.retired = shoe.retired
        self.retiredAt = shoe.retiredAt
        self.hasImage = shoe.hasImage
        self.imageUpdatedAt = shoe.imageUpdatedAt
        self.imageHash = shoe.imageHash
        self.notes = shoe.notes
        self.accentColor = shoe.accentColor
        self.curationPending = shoe.curationPending
        self.sortOrder = shoe.sortOrder ?? 0
        self.createdAt = shoe.createdAt
        self.updatedAt = shoe.updatedAt
    }

    func toShoe(loggedDistanceMeters: Double = 0, runsCount: Int = 0, lastUsedDate: String? = nil) -> Shoe {
        Shoe(
            id: id,
            name: name,
            brand: brand,
            initialDistanceMeters: initialDistanceMeters,
            maxDistanceMeters: maxDistanceMeters,
            isDefault: false,
            retired: retired,
            retiredAt: retiredAt,
            hasImage: hasImage,
            imageUpdatedAt: imageUpdatedAt,
            imageHash: imageHash,
            notes: notes,
            accentColor: accentColor,
            curationPending: curationPending,
            sortOrder: sortOrder,
            createdAt: createdAt,
            updatedAt: updatedAt,
            loggedDistanceMeters: loggedDistanceMeters,
            totalDistanceMeters: initialDistanceMeters + loggedDistanceMeters,
            runsCount: runsCount,
            lastUsedDate: lastUsedDate
        )
    }
}

nonisolated struct SyncMutationBatch: Codable, Sendable {
    var plannedWorkouts: [SyncPlannedWorkout]?
    var savedWorkouts: [SavedWorkout]?
    var shoes: [SyncShoeRecord]?
    var courses: [MeasuredCourse]?
    var races: [RaceEvent]?
    var vdotEntries: [VdotHistoryEntry]?
    var runShoes: [SyncRunShoeAssignment]?
    var runNotes: [RunNote]?
    var runCorrections: [SyncRunCorrection]?
    var settings: SyncedSettingsPayload?
    var tombstones: [SyncTombstone]?

    var isEmpty: Bool {
        (plannedWorkouts?.isEmpty ?? true)
            && (savedWorkouts?.isEmpty ?? true)
            && (shoes?.isEmpty ?? true)
            && (courses?.isEmpty ?? true)
            && (races?.isEmpty ?? true)
            && (vdotEntries?.isEmpty ?? true)
            && (runShoes?.isEmpty ?? true)
            && (runNotes?.isEmpty ?? true)
            && (runCorrections?.isEmpty ?? true)
            && (settings?.isEmpty ?? true)
            && (tombstones?.isEmpty ?? true)
    }
}

nonisolated struct SyncAssessmentRecord: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var createdAt: String
    var updatedAt: String?
    var windowStartDate: String
    var windowEndDate: String
    var lookbackDays: Int
    var dataSource: String?
    var generatorMode: String
    var modelUsed: String
    var triggerType: String
    var triggerReason: String?
    var raceId: String?
    var raceName: String?
    var roadmapId: String?
    var runsCount: Int
    var totalDistanceKm: Double
    var totalMovingSeconds: Double
    var totalElevationMeters: Double
    var avgHeartrate: Double?
    var markdown: String
    var unread: Bool?

    var roadmapAssessment: RoadmapAssessment {
        RoadmapAssessment(
            id: id,
            roadmapId: roadmapId,
            triggerType: triggerType,
            dataSource: dataSource,
            createdAt: createdAt,
            windowStartDate: windowStartDate,
            windowEndDate: windowEndDate,
            lookbackDays: Double(lookbackDays),
            generatorMode: generatorMode,
            modelUsed: modelUsed,
            triggerReason: triggerReason,
            raceName: raceName,
            runsCount: runsCount,
            totalDistanceKm: totalDistanceKm,
            totalMovingSeconds: totalMovingSeconds,
            totalElevationMeters: totalElevationMeters,
            avgHeartrate: avgHeartrate,
            markdown: markdown
        )
    }
}

nonisolated struct SyncEntityBatch: Codable, Sendable {
    var plannedWorkouts: [SyncPlannedWorkout] = []
    var savedWorkouts: [SavedWorkout] = []
    var shoes: [SyncShoeRecord] = []
    var courses: [MeasuredCourse] = []
    var races: [RaceEvent] = []
    var vdotEntries: [VdotHistoryEntry] = []
    var runShoes: [SyncRunShoeAssignment] = []
    var runNotes: [RunNote] = []
    var runCorrections: [SyncRunCorrection] = []
    var settings: SyncedSettingsPayload?
    var activityRuns: [SyncedRun] = []
    var activityOthers: [SyncOtherActivityRecord] = []
    var dailyMetrics: [SyncDailyMetricsRecord] = []
    var weeklyReviews: [SyncWeeklyReview] = []
    var assessments: [SyncAssessmentRecord] = []
    var roadmaps: [MacrocycleRoadmap] = []
    var coachMemories: [CoachMemory] = []
    var coachChatSessions: [CoachChatSession] = []
    var coachChatMessages: [CoachChatMessage] = []
}

nonisolated extension SyncMutationBatch {
    /// The athlete's own rows of a batch.
    init(_ batch: SyncEntityBatch) {
        self.init(
            plannedWorkouts: batch.plannedWorkouts, savedWorkouts: batch.savedWorkouts, shoes: batch.shoes, courses: batch.courses,
            races: batch.races, vdotEntries: batch.vdotEntries, runShoes: batch.runShoes, runNotes: batch.runNotes,
            runCorrections: batch.runCorrections, settings: batch.settings
        )
    }
}

nonisolated struct SyncConflict: Codable, Sendable, Hashable {
    var entityType: SyncEntityType
    var entityId: String
    var date: String?
    var reason: String
    var resolution: String
}

nonisolated struct SyncServerState: Codable, Sendable, Hashable {
    var coachEnabled: Bool
    var dataSource: String
    var garminConnected: Bool
    var onboardingCompleted: Bool
    var appleHealthUploader: AppleHealthStatus.Uploader?
}

nonisolated struct SyncRequest: Encodable, Sendable {
    var cursor: Int
    var deviceId: String?
    var check: Bool?
    var includeHealth: Bool
    var changes: SyncMutationBatch
}

nonisolated struct SyncResponse: Decodable, Sendable {
    var cursor: Int
    var serverTime: String
    var resetRequired: Bool?
    var upserts: SyncEntityBatch
    var tombstones: [SyncTombstone]
    var conflicts: [SyncConflict]
    var serverState: SyncServerState
}

nonisolated struct BlobUploadResponse: Decodable, Sendable {
    var ok: Bool
    var hash: String
    var mime: String
    var sizeBytes: Int
    var linkedShoeIds: [String]?
}
