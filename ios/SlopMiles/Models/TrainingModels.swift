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

/// The Apple Health workout that completed a strength day or strength add-on. Mirrors
/// `MatchedHealthStrength` in shared/types.ts.
nonisolated struct MatchedHealthStrength: Codable, Sendable, Hashable {
    var workoutId: String
    var activityType: String
    var startDate: String
    var endDate: String
    /// IANA zone the workout was recorded in.
    var timeZone: String?
    var durationSeconds: Double
    var activeEnergyKcal: Double?
    var averageHeartrate: Double?
    var maxHeartrate: Double?
    /// Athlete-rated effort, else Apple Watch's estimate, 1–10.
    var effortScore: Double?

    /// `healthStrengthActivityLabel`: "Functional Strength", "Core Training" or "Strength Training".
    var activityLabel: String {
        let type = activityType.lowercased()
        if type.contains("functional") { return String(localized: "Functional Strength") }
        if type.contains("core") { return String(localized: "Core Training") }
        return String(localized: "Strength Training")
    }

    /// `HH:MM` the workout started, on the clock it was recorded on (else `fallback`).
    func localStartTime(fallback: TimeZone) -> String? {
        guard let date = DateFormatting.parseTimestamp(startDate) else { return nil }
        return DateFormatting.timeString(from: date, in: timeZone.flatMap(TimeZone.init(identifier:)) ?? fallback)
    }

    /// `describeSyncedStrength`'s `summary`: start time, duration and energy, for the day's row.
    func summary(fallback: TimeZone) -> [String] {
        [
            localStartTime(fallback: fallback).map(DateFormatting.clockTime),
            durationText,
            energyText,
        ].compactMap(\.self)
    }

    /// `describeSyncedStrength`'s `telemetry`: the line on the Logged Activity card.
    func telemetry(fallback: TimeZone) -> [String] {
        [
            localStartTime(fallback: fallback).map { String(localized: "Started \(DateFormatting.clockTime($0))") },
            durationText,
            energyText,
            (averageHeartrate ?? 0) > 0 ? String(localized: "Avg \(Int((averageHeartrate ?? 0).rounded())) bpm") : nil,
            (maxHeartrate ?? 0) > 0 ? String(localized: "Max \(Int((maxHeartrate ?? 0).rounded())) bpm") : nil,
            (effortScore ?? 0) > 0 ? String(localized: "Effort \(Int((effortScore ?? 0).rounded()))/10") : nil,
        ].compactMap(\.self)
    }

    private var durationText: String? {
        durationSeconds > 0 ? UnitFormatter.compactDuration(seconds: durationSeconds) : nil
    }

    private var energyText: String? {
        (activeEnergyKcal ?? 0) > 0 ? "\(Int((activeEnergyKcal ?? 0).rounded())) kcal" : nil
    }
}

/// Several runs added up as if they were one recording, ignoring the gaps between them.
/// Mirrors `combineRuns` in shared/workoutSession.ts.
nonisolated struct SessionTotals: Sendable, Hashable {
    var distanceMeters: Double
    var movingTimeSeconds: Double
    var averageSpeedMps: Double
    /// Weighted by moving time, over the runs that recorded heart rate.
    var averageHeartrate: Double?

    init(_ runs: [MatchedSyncedRun]) {
        distanceMeters = runs.reduce(0) { $0 + $1.distanceMeters }
        movingTimeSeconds = runs.reduce(0) { $0 + $1.movingTimeSeconds }
        // A single run keeps its own recorded averages.
        if runs.count == 1 {
            averageSpeedMps = runs[0].averageSpeedMps
            averageHeartrate = runs[0].averageHeartrate
            return
        }
        averageSpeedMps = movingTimeSeconds > 0 ? distanceMeters / movingTimeSeconds : 0
        let withHeartRate = runs.filter { ($0.averageHeartrate ?? 0) > 0 }
        let seconds = withHeartRate.reduce(0) { $0 + $1.movingTimeSeconds }
        averageHeartrate = seconds > 0
            ? withHeartRate.reduce(0) { $0 + ($1.averageHeartrate ?? 0) * $1.movingTimeSeconds } / seconds
            : nil
    }
}

/// One step of a structured workout: a time or a distance, or neither when the athlete ends it.
/// Mirrors `WorkoutStep` in shared/types.ts.
nonisolated struct WorkoutStep: Codable, Sendable, Hashable {
    var durationSeconds: Double?
    var distanceMeters: Double?
    var minSpeedMps: Double?
    var maxSpeedMps: Double?
    var minHeartrate: Double?
    var maxHeartrate: Double?
    /// What to set a treadmill's incline to.
    var inclinePercent: Double?
    /// `work` or `recovery` on the steps of a block.
    var purpose: String?
    /// How many times the step is done. Only in comparisons.
    var `repeat`: Int?
}

nonisolated struct WorkoutStructure: Codable, Sendable, Hashable {
    struct Block: Codable, Sendable, Hashable {
        var `repeat`: Int
        var steps: [WorkoutStep]
    }

    var warmup: WorkoutStep?
    var blocks: [Block]
    var cooldown: WorkoutStep?
}

nonisolated enum StrengthActivityType: String, LenientStringEnum {
    case traditional, functional, core
    case other

    static let unknownCase = StrengthActivityType.other
}

/// One step of a structured strength workout: timed holds/rests use `durationSeconds`;
/// rep-based sets omit it (advance on the watch when done) and carry `reps`.
/// Mirrors `StrengthStep` in shared/types.ts.
nonisolated struct StrengthStep: Codable, Sendable, Hashable {
    var name: String?
    var durationSeconds: Double?
    var reps: String?
    /// `work` or `recovery` on the steps of a block.
    var purpose: String?
}

nonisolated struct StrengthStructure: Codable, Sendable, Hashable {
    struct Block: Codable, Sendable, Hashable {
        var `repeat`: Int
        var steps: [StrengthStep]
    }

    var title: String?
    var activity: StrengthActivityType?
    var warmup: StrengthStep?
    var blocks: [Block]
    var cooldown: StrengthStep?
}

/// A structured workout's steps next to what was run for each. Mirrors shared/workoutComparison.ts.
nonisolated struct WorkoutComparison: Codable, Sendable, Hashable {
    struct Piece: Codable, Sendable, Hashable {
        var durationSeconds: Double
        var distanceMeters: Double
        var averageSpeedMps: Double
        var averageHeartrate: Double?
    }

    enum Kind: String, LenientStringEnum {
        case warmup, work, recovery, cooldown, other
        static let unknownCase = Kind.other
    }

    struct Step: Codable, Sendable, Hashable {
        var kind: Kind
        var planned: WorkoutStep
        var pieces: [Piece]
        var completed: Int
        var average: Piece?
    }

    var steps: [Step]
    /// Some hard parts were found from changes in pace.
    var estimated: Bool
    /// The pieces' distances and paces can't be trusted.
    var treadmill: Bool?
}

nonisolated struct WorkoutComparisonResponse: Codable, Sendable {
    /// Nil when the steps can't be told apart in the workout's runs.
    var comparison: WorkoutComparison?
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
    /// Nil for steady runs and from older servers.
    var structure: WorkoutStructure?
    /// Planned by time, belt speed, incline and heart rate: recorded treadmill distance and pace are unreliable.
    var treadmill: Bool?
    var strengthAddon: String?
    /// Structured strength steps for Apple Watch, on standalone strength days or strength add-ons.
    var strengthStructure: StrengthStructure?
    var rationale: String?
    var completed: Bool?
    var completionSource: String?
    /// The main run of `matchedRuns`.
    var matchedRun: MatchedSyncedRun?
    /// Every run recorded for this workout, in the order they were run. Nil from older servers; read `sessionRuns`.
    var matchedRuns: [MatchedSyncedRun]?
    var strengthCompleted: Bool?
    /// `synced_health` when an Apple Health workout completed the strength add-on.
    var strengthCompletionSource: String?
    /// The Health workout that completed this day's strength (the strength day or its add-on).
    var matchedStrength: MatchedHealthStrength?
    var athleteNotes: String?

    var isTreadmill: Bool { treadmill == true }

    /// Mirrors `getSessionRuns` in shared/workoutSession.ts.
    var sessionRuns: [MatchedSyncedRun] {
        if let matchedRuns, !matchedRuns.isEmpty { return matchedRuns }
        return matchedRun.map { [$0] } ?? []
    }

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
}

/// How hard a run was against its plan. Mirrors shared/workoutEffort.ts.
nonisolated struct WorkoutEffort: Codable, Sendable, Hashable {
    /// 0 (much easier) through 2 (as planned) to 4 (much harder), and can fall between levels.
    var score: Double
    /// 0–1.
    var confidence: Double

    enum Verdict: Int, Sendable {
        case muchEasier, littleEasier, asPlanned, littleHarder, muchHarder
    }

    /// Below this the answer is too spread out to show as a verdict.
    static let minimumConfidence = 0.5

    /// Nil when it's hard to tell.
    var verdict: Verdict? {
        confidence < Self.minimumConfidence ? nil : Verdict(rawValue: Int(score.rounded()))
    }
}

nonisolated struct WorkoutEffortResponse: Codable, Sendable {
    /// Nil when scoring is off on the server, or the workout has no matched run.
    var effort: WorkoutEffort?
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

    var unansweredQuestions: [CoachFollowUpQuestion] {
        (analysis.followUpQuestions ?? []).filter { !$0.isAnswered }
    }

    /// The non-blank drafts that answer a question still open on this report.
    func openAnswers(in drafts: [String: String]) -> [String: String] {
        let open = Set(unansweredQuestions.map(\.id))
        return drafts.filter { open.contains($0.key) }.compactMapValues(\.nonEmpty)
    }

    func covers(_ day: String) -> Bool { planStartDate <= day && day <= planEndDate }
}

extension [WeeklyReport] {
    /// Whether the server would amend this report's plan with new follow-up answers: only the
    /// newest report in its history, while its plan is still running.
    func canAmendPlan(of report: WeeklyReport, today: String) -> Bool {
        let latest = filter { DataSources.sharesHistory($0.dataSource, report.dataSource) }
            .max { $0.createdAt < $1.createdAt }
        return latest?.id == report.id && report.hasReview && report.planEndDate >= today
    }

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
