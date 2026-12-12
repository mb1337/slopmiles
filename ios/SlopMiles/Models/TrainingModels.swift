import Foundation

nonisolated enum WorkoutType: String, LenientStringEnum, CaseIterable {
    case easy, recovery, tempo, intervals, long, hills, race, strength, cross, rest
    case other

    static let unknownCase = WorkoutType.other

    /// Mirrors `isRunWorkoutType` in shared/workoutUtils.ts.
    var isRun: Bool {
        switch self {
        case .strength, .cross, .rest: false
        default: true
        }
    }

    /// Mirrors `canManuallyCompleteWorkout`: running workouts complete when a synced
    /// Strava run matches them; only cross-training and strength are checked off by hand.
    var isManuallyCompletable: Bool { self == .cross || self == .strength }
}

nonisolated struct MatchedSyncedRun: Codable, Sendable, Hashable {
    var runId: String
    var name: String
    var sportType: String
    var startDate: String
    var distanceMeters: Double
    var movingTimeSeconds: Double
    var averageSpeedMps: Double
    var averageHeartrate: Double?
}

nonisolated struct PlannedWorkout: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var dayOfWeek: String
    /// Local `YYYY-MM-DD`.
    var date: String
    /// Local 24h `HH:MM`.
    var scheduledTime: String?
    var scheduledTimeCustomized: Bool?
    var title: String
    var workoutType: WorkoutType
    var targetDistanceKm: Double
    var targetDurationMinutes: Double
    var targetPaceDescription: String?
    var targetHrZone: String?
    var details: String?
    var strengthAddon: String?
    var rationale: String?
    var completed: Bool?
    var completionSource: String?
    var matchedRun: MatchedSyncedRun?
    var strengthCompleted: Bool?
    var athleteNotes: String?

    /// Mirrors `normalizeStrengthAddon`: the coach sometimes writes "None" instead of leaving it blank.
    var normalizedStrengthAddon: String? {
        guard let trimmed = strengthAddon?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        if trimmed.wholeMatch(of: Self.emptyStrengthAddon) != nil { return nil }
        return trimmed
    }

    /// Same pattern as `EMPTY_STRENGTH_ADDON_RE` in shared/workoutUtils.ts.
    // Regex values are immutable once built.
    private nonisolated(unsafe) static let emptyStrengthAddon: Regex<AnyRegexOutput> = {
        // swiftlint:disable:next force_try
        try! Regex(
            #"(none|n\/?a|nil|null|[-–—]+|no\s+strength(\s+(add-?on|routine|training|session|work|today))?|none\s*([—–\-:(,].*|\b(today|scheduled|needed|required|planned)\b.*))\.?"#
        ).ignoresCase()
    }()

    /// Rest days count as done once they're in the past (`withRestDayCompletion`).
    func isDone(today: String) -> Bool {
        if workoutType == .rest { return date < today }
        return completed == true
    }
}

nonisolated struct CoachFollowUpQuestion: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var question: String
    var askedAt: String
    var answer: String?
    var answeredAt: String?

    var isAnswered: Bool { !(answer ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
}

nonisolated struct WeeklyReviewAnalysis: Codable, Sendable, Hashable {
    var reviewMarkdown: String
    var nextWeekTargetMinutes: Double?
    var nextWeekTargetDistanceKm: Double?
    var plan: [PlannedWorkout]
    var followUpQuestions: [CoachFollowUpQuestion]?
}

nonisolated struct WeeklyReport: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var createdAt: String
    var amendedAt: String?
    var weekStartDate: String
    var weekEndDate: String
    var planStartDate: String
    var planEndDate: String
    var dataSource: String?
    var generatorMode: String
    var modelUsed: String
    var triggerType: String
    var runsCount: Int
    var totalDistanceKm: Double
    var totalMovingSeconds: Double
    var totalElevationMeters: Double
    var avgHeartrate: Double?
    var analysis: WeeklyReviewAnalysis
    var planVdot: VdotRecord?

    var hasReview: Bool { !analysis.reviewMarkdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var sortedPlan: [PlannedWorkout] {
        analysis.plan.sorted { ($0.date, $0.scheduledTime ?? "") < ($1.date, $1.scheduledTime ?? "") }
    }

    var unansweredQuestions: [CoachFollowUpQuestion] {
        (analysis.followUpQuestions ?? []).filter { !$0.isAnswered }
    }

    func covers(_ day: String) -> Bool { planStartDate <= day && day <= planEndDate }
}

extension [WeeklyReport] {
    /// The report whose plan covers `today`, else the newest plan that already started,
    /// else the newest report. Mirrors how the web dashboard lands on the current week.
    func currentReport(today: String, dataSource: String? = nil) -> WeeklyReport? {
        let newestFirst = filter { DataSources.sharesHistory($0.dataSource, dataSource) }
            .sorted { $0.createdAt > $1.createdAt }
        return newestFirst.first { $0.covers(today) }
            ?? newestFirst.filter { $0.planStartDate <= today }.max { $0.planStartDate < $1.planStartDate }
            ?? newestFirst.first
    }
}

nonisolated struct ReportsResponse: Codable, Sendable {
    var reports: [WeeklyReport]
}

nonisolated struct ReportResponse: Codable, Sendable {
    var report: WeeklyReport
}

nonisolated struct FollowUpAnswersResponse: Codable, Sendable {
    var report: WeeklyReport
    var amendmentStarted: Bool
}
