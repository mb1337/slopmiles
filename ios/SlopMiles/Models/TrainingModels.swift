import Foundation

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

    /// `describeSyncedStrength`'s `telemetry`: the line under the logged workout's name.
    func telemetry(fallback: TimeZone) -> [String] {
        [
            localStartTime(fallback: fallback).map { DateFormatting.clockTime($0) },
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

/// A strength workout started by itself, for the day it was done on. Mirrors `AdHocStrength` in shared/types.ts.
nonisolated struct AdHocStrength: Codable, Sendable, Hashable, Identifiable {
    /// Local `YYYY-MM-DD`.
    var date: String
    var title: String
    var strength: MatchedHealthStrength

    var id: String { strength.workoutId }

    private enum CodingKeys: String, CodingKey { case date, title }

    init(date: String, title: String, strength: MatchedHealthStrength) {
        (self.date, self.title, self.strength) = (date, title, strength)
    }

    /// The server puts them all on one level.
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        date = try c.decode(String.self, forKey: .date)
        title = try c.decode(String.self, forKey: .title)
        strength = try MatchedHealthStrength(from: decoder)
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(date, forKey: .date)
        try c.encode(title, forKey: .title)
        try strength.encode(to: encoder)
    }
}

nonisolated extension PlannedWorkout {
    /// The workout a run was started as by itself, in the shape a run is compared with (`adHocPlannedWorkout`).
    init?(adHoc run: SyncedRun, date: String) {
        guard let workout = run.adHocWorkout else { return nil }
        self.init(
            id: "adhoc-\(run.id)", dayOfWeek: "", date: date, title: workout.title, workoutType: workout.workoutType,
            targetDistanceKm: workout.targetDistanceKm ?? 0, targetDurationMinutes: workout.targetDurationMinutes ?? 0,
            targetPaceDescription: workout.targetPaceDescription, targetHrZone: workout.targetHrZone,
            structure: workout.structure, treadmill: workout.treadmill, track: workout.track,
            matchedRuns: [MatchedSyncedRun(
                runId: run.id, name: run.name, sportType: run.sportType, startDate: run.startDate,
                distanceMeters: run.distanceMeters, movingTimeSeconds: run.movingTimeSeconds,
                averageSpeedMps: run.averageSpeedMps, averageHeartrate: run.averageHeartrate
            )]
        )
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
        /// Required repeats that were done; optional ones are counted on their own.
        var completed: Int
        var optionalCompleted: Int?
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
    /// What the coach says about the whole workout, as plain text. Sets and steps have their own.
    var description: String?
    /// Instructions in Markdown, from before `description`. Empty on newer plans.
    var details: String?
    /// Nil for steady runs and from older servers.
    var structure: WorkoutStructure?
    /// Planned by time, belt speed, incline and heart rate: recorded treadmill distance and pace are unreliable.
    var treadmill: Bool?
    /// To run on a 400 m track.
    var track: Bool?
    /// The measured course to run it on.
    var course: Course?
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
    /// The parts the athlete decided not to do. Read it with `isSkipped(_:)`. Plain text, so a part from a newer
    /// server doesn't lose the workout.
    var skipped: [String]?
    var athleteNotes: String?
    /// A second run that day. Read it with `second`.
    var secondRun: SecondRun?

    var isTreadmill: Bool { treadmill == true }

    /// "Treadmill", "Track" or the course's name. Nil for a run anywhere else. Mirrors
    /// `workoutPlaceLabel` in shared/courses.ts.
    var placeLabel: String? {
        isTreadmill ? String(localized: "Treadmill") : track == true ? String(localized: "Track") : course?.name
    }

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

    /// Planned by the athlete, not the coach.
    var isHandBuilt: Bool { generatorMode == "manual" }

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
    /// newest one that the coach wrote in its history, while its plan is still running.
    func canAmendPlan(of report: WeeklyReport, today: String) -> Bool {
        let latest = filter { !$0.isHandBuilt && DataSources.sharesHistory($0.dataSource, report.dataSource) }
            .max { $0.createdAt < $1.createdAt }
        return latest?.id == report.id && report.hasReview && report.planEndDate >= today
    }
}

/// `GET /api/unread`: reviews and assessments that haven't been on screen on any device.
nonisolated struct UnreadItems: Codable, Sendable, Hashable {
    var reportIds: [String] = []
    var assessmentIds: [String] = []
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
