import Foundation

nonisolated enum PhaseType: String, LenientStringEnum, CaseIterable {
    case base, build, peak, taper, race, recovery, transition
    static let unknownCase = PhaseType.build
}

/// A block of the macrocycle (`RoadmapPhase` in shared/types.ts).
nonisolated struct RoadmapPhase: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var name: String
    var phaseType: PhaseType
    var startDate: String
    var endDate: String
    var weeksCount: Int
    var targetWeeklyMinutesMin: Double
    var targetWeeklyMinutesMax: Double
    var targetWeeklyDistanceKmMin: Double?
    var targetWeeklyDistanceKmMax: Double?
    var details: String
}

/// `MacrocycleRoadmap`: the coach's multi-week plan from an assessment.
nonisolated struct MacrocycleRoadmap: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var createdAt: String
    var dataSource: String?
    var generatorMode: String
    var modelUsed: String
    var title: String
    var summary: String
    var startDate: String
    var endDate: String
    var goalRaceName: String?
    var goalRaceDate: String?
    var sourceAssessmentId: String?
    var phases: [RoadmapPhase]

    func covers(_ day: String) -> Bool { startDate <= day && day <= endDate }
    func phase(on day: String) -> RoadmapPhase? { phases.first { $0.startDate <= day && day <= $0.endDate } }

    /// `findPhaseForWeek`: the phase holding the week's midpoint, else the one sharing the most days.
    func phase(forWeekFrom start: String, to end: String) -> RoadmapPhase? {
        if let middle = phase(on: TrainingWeekBuilder.addDays(start, 3)) { return middle }
        var best: RoadmapPhase?
        var bestOverlap = 0
        for phase in phases {
            let from = max(phase.startDate, start), to = min(phase.endDate, end)
            guard from <= to else { continue }
            let days = (DateFormatting.daysBetween(from, to) ?? 0) + 1
            if days > bestOverlap {
                bestOverlap = days
                best = phase
            }
        }
        return best ?? phases.last
    }

    /// The `weeks` of `buildMacrocycles`: the training weeks this roadmap touches, aligned to the
    /// review day like the Training tab. Logged minutes are clamped to `[startDate, statsCutoff]` so
    /// phase totals match the cycle header when a roadmap begins mid-week.
    /// `runs` are those from the active data source.
    func weeks(runs: [SyncedRun], reviewDayOfWeek: Int, today: String, cutoff: String? = nil, timeZone: TimeZone = .current) -> [RoadmapWeek] {
        let logged = runs.map { (day: $0.localDay(in: timeZone), seconds: $0.movingTimeSeconds) }
        let statsCutoff = cutoff ?? min(today, endDate)
        let weekStartDow = TrainingWeekBuilder.weekStartDow(reviewDayOfWeek: reviewDayOfWeek)
        let last = TrainingWeekBuilder.weekStart(for: endDate, weekStartDow: weekStartDow)
        var cursor = TrainingWeekBuilder.weekStart(for: startDate, weekStartDow: weekStartDow)
        var weeks: [RoadmapWeek] = []
        while cursor <= last, weeks.count < 60 {
            let start = cursor, end = TrainingWeekBuilder.addDays(cursor, 6)
            let phase = phase(forWeekFrom: start, to: end)
            let floor = max(start, startDate)
            let ceiling = min(end, statsCutoff)
            let minutes = floor <= ceiling
                ? (logged.filter { $0.day >= floor && $0.day <= ceiling }.reduce(0) { $0 + $1.seconds } / 60).rounded()
                : 0
            let targetMin = phase?.targetWeeklyMinutesMin ?? 0
            weeks.append(RoadmapWeek(
                number: weeks.count + 1,
                startDate: start,
                endDate: end,
                phaseID: phase?.id,
                targetMin: targetMin,
                targetMax: max(targetMin, phase?.targetWeeklyMinutesMax ?? 0),
                loggedMinutes: start > statsCutoff ? nil : minutes
            ))
            cursor = TrainingWeekBuilder.addDays(cursor, 7)
        }
        return weeks
    }
}

/// `MacrocycleWeekPoint`: one training week of a roadmap, planned and logged.
nonisolated struct RoadmapWeek: Sendable, Hashable, Identifiable {
    /// 1-based within the roadmap.
    var number: Int
    var startDate: String
    var endDate: String
    var phaseID: String?
    var targetMin: Double
    var targetMax: Double
    /// Nil for a week after the cycle's last counted day: still ahead, or past an early assessment.
    var loggedMinutes: Double?

    var id: Int { number }
    var label: String { "W\(number)" }
    var targetMid: Double { ((targetMin + targetMax) / 2).rounded() }

    /// The target as a bar at least `minHeight` tall, so a fixed target (min == max) still shows.
    /// Nil when the week has no target.
    func targetBar(minHeight: Double) -> ClosedRange<Double>? {
        guard targetMax > 0 else { return nil }
        guard targetMax - targetMin < minHeight else { return targetMin...targetMax }
        let bottom = max(0, (targetMin + targetMax - minHeight) / 2)
        return bottom...(bottom + minHeight)
    }

    /// The weeks to label on a chart's axis: all of a short cycle, at most 8 evenly spaced from 12 weeks up.
    static func axisLabels(_ weeks: [RoadmapWeek]) -> [String] {
        let step = weeks.count < 12 ? 1 : Int((Double(weeks.count) / 8).rounded(.up))
        return stride(from: 0, to: weeks.count, by: step).map { weeks[$0].label }
    }
}

/// One phase of a cycle, with what its row and details need worked out (`PhaseEntry` in
/// RoadmapPhaseViews.tsx).
nonisolated struct RoadmapPhaseEntry: Sendable, Hashable, Identifiable {
    var phase: RoadmapPhase
    /// The cycle's weeks it covers, such as "1–4".
    var weekSpan: String
    var isCurrent: Bool
    var isDone: Bool
    /// Minutes the phase's weeks add up to, at the middle of the weekly target.
    var plannedMinutes: Double
    var loggedMinutes: Double

    var id: String { phase.id }

    /// Whether opening the phase shows more than its row does.
    var hasDetails: Bool {
        (phase.targetWeeklyDistanceKmMin ?? 0) > 0 || (phase.targetWeeklyDistanceKmMax ?? 0) > 0
            || phase.details.nonEmpty != nil
    }

    /// `buildPhaseEntries`
    static func build(_ phases: [RoadmapPhase], weeks: [RoadmapWeek], currentID: String?, today: String) -> [RoadmapPhaseEntry] {
        var nextWeek = 1
        return phases.map { phase in
            let first = nextWeek, last = nextWeek + max(1, phase.weeksCount) - 1
            nextWeek = last + 1
            let phaseWeeks = weeks.filter { $0.phaseID == phase.id }
            return RoadmapPhaseEntry(
                phase: phase,
                weekSpan: first == last ? "\(first)" : "\(first)–\(last)",
                isCurrent: phase.id == currentID,
                isDone: phase.endDate < today,
                plannedMinutes: phaseWeeks.reduce(0) { $0 + $1.targetMid },
                loggedMinutes: phaseWeeks.reduce(0) { $0 + ($1.loggedMinutes ?? 0) }
            )
        }
    }
}

/// `AssessmentRecord`: the coach's look back over a window of training, either the initial
/// assessment (`triggerType == "initial"`) or the end-of-cycle review of a roadmap.
/// Fields past `dataSource` are optional so a sparse record still decodes.
nonisolated struct RoadmapAssessment: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var roadmapId: String?
    var triggerType: String?
    var dataSource: String?
    var createdAt: String?
    var windowStartDate: String?
    var windowEndDate: String?
    var lookbackDays: Double?
    var generatorMode: String?
    var modelUsed: String?
    var triggerReason: String?
    var raceName: String?
    var runsCount: Int?
    var totalDistanceKm: Double?
    var totalMovingSeconds: Double?
    var totalElevationMeters: Double?
    var avgHeartrate: Double?
    var markdown: String?

    var isInitial: Bool { triggerType == "initial" }
}

/// `GET /api/roadmaps`
nonisolated struct RoadmapsResponse: Codable, Sendable {
    var roadmaps: [MacrocycleRoadmap]
    var assessments: [RoadmapAssessment]?
}

/// `AssessmentPeriodStats`: what was logged over a cycle.
nonisolated struct PeriodStats: Sendable, Hashable {
    var runsCount: Int
    var distanceKm: Double
    var movingSeconds: Double
    var elevationMeters: Double
    var avgHeartrate: Double?

    var avgSpeedMps: Double { movingSeconds > 0 ? distanceKm * 1000 / movingSeconds : 0 }

    /// `computeRunStats`
    init(runs: [SyncedRun]) {
        let hr = runs.compactMap(\.averageHeartrate)
        runsCount = runs.count
        distanceKm = runs.reduce(0) { $0 + $1.distanceMeters } / 1000
        movingSeconds = runs.reduce(0) { $0 + $1.movingTimeSeconds }
        elevationMeters = runs.reduce(0) { $0 + $1.totalElevationGainMeters }
        avgHeartrate = hr.isEmpty ? nil : hr.reduce(0, +) / Double(hr.count)
    }

    /// `statsFromAssessment`
    init(assessment a: RoadmapAssessment) {
        runsCount = a.runsCount ?? 0
        distanceKm = a.totalDistanceKm ?? 0
        movingSeconds = a.totalMovingSeconds ?? 0
        elevationMeters = a.totalElevationMeters ?? 0
        avgHeartrate = a.avgHeartrate
    }
}

/// One entry of the Roadmap tab, as the web's `MacrocyclePeriod` (shared/macrocycles.ts): a
/// roadmap with the assessment that closed it, if any, or an assessment on its own (the initial
/// assessment, or one whose roadmap is gone).
nonisolated struct RoadmapCycle: Sendable, Identifiable {
    /// `roadmap:<id>` or `assessment:<id>`, as the web names periods.
    var id: String
    var startDate: String
    var endDate: String
    var totalWeeks: Int
    var roadmap: MacrocycleRoadmap?
    var assessment: RoadmapAssessment?
    var isInitialBaseline: Bool
    var isCurrent: Bool
    var isPast: Bool
    var isFuture: Bool
    var totalDays: Int
    var elapsedDays: Int
    /// Days until the cycle ends.
    var daysUntil: Int
    /// Days until a roadmap that hasn't begun starts, else 0.
    var daysUntilStart: Int
    var progressPct: Int
    var currentPhaseID: String?

    /// An assessment reviewed this cycle, so it's closed.
    var isAssessed: Bool { assessment != nil }

    /// What was logged over the cycle: runs from its start to today (or to the assessment that
    /// closed it), else the totals the assessment recorded.
    func stats(runs: [SyncedRun], dataSource: String?, today: String, timeZone: TimeZone = .current) -> PeriodStats {
        guard roadmap != nil else { return assessment.map(PeriodStats.init(assessment:)) ?? PeriodStats(runs: []) }
        let cutoff = assessment?.windowEndDate ?? min(today, endDate)
        let periodRuns = runs.from(source: dataSource).filter {
            let day = $0.localDay(in: timeZone)
            return day >= startDate && day <= cutoff
        }
        if periodRuns.isEmpty, let assessment { return PeriodStats(assessment: assessment) }
        return PeriodStats(runs: periodRuns)
    }

    /// `buildMacrocycles`: cycles with the current one first, then newest first.
    static func build(roadmaps: [MacrocycleRoadmap], assessments: [RoadmapAssessment], dataSource: String?, today: String) -> [RoadmapCycle] {
        let roadmaps = roadmaps
            .filter { DataSources.sharesHistory($0.dataSource, dataSource) }
            .sorted { ($0.endDate, $0.createdAt) > ($1.endDate, $1.createdAt) }
        let assessments = assessments
            .filter { DataSources.sharesHistory($0.dataSource, dataSource) }
            .sorted { ($0.windowEndDate ?? "", $0.createdAt ?? "") > ($1.windowEndDate ?? "", $1.createdAt ?? "") }
        var used = Set<String>()
        let latestID = roadmaps.first?.id

        var cycles: [RoadmapCycle] = roadmaps.map { roadmap in
            // The initial assessment, and the one that created this roadmap, never close it.
            let match = assessments.first {
                !used.contains($0.id) && !$0.isInitial
                    && $0.id != roadmap.sourceAssessmentId && $0.roadmapId == roadmap.id
            }
            if let match { used.insert(match.id) }
            let assessed = match != nil
            let latestUnassessed = roadmap.id == latestID && !assessed

            let anchor = TrainingWeekBuilder.addDays(roadmap.startDate, -1)
            let total = max(1, DateFormatting.daysBetween(anchor, roadmap.endDate) ?? 1)
            let elapsed = assessed ? total : min(total, max(0, DateFormatting.daysBetween(anchor, today) ?? 0))
            let isCurrent = !assessed && (roadmap.covers(today) || latestUnassessed)
            let isPast = assessed || (!latestUnassessed && roadmap.endDate < today)
            let span = (DateFormatting.daysBetween(roadmap.startDate, roadmap.endDate) ?? 0) + 1
            return RoadmapCycle(
                id: "roadmap:\(roadmap.id)",
                startDate: roadmap.startDate,
                endDate: roadmap.endDate,
                totalWeeks: max(1, Int((Double(span) / 7).rounded())),
                roadmap: roadmap,
                assessment: match,
                isInitialBaseline: false,
                isCurrent: isCurrent,
                isPast: isPast,
                isFuture: !isCurrent && !isPast && roadmap.startDate > today,
                totalDays: total,
                elapsedDays: elapsed,
                daysUntil: DateFormatting.daysBetween(today, roadmap.endDate) ?? 0,
                daysUntilStart: assessed ? 0 : max(0, DateFormatting.daysBetween(today, roadmap.startDate) ?? 0),
                progressPct: assessed ? 100 : Int((Double(elapsed) / Double(total) * 100).rounded()),
                currentPhaseID: activePhaseID(roadmap, today: today)
            )
        }

        // Assessments no roadmap claimed: the initial baseline, or one whose roadmap is gone.
        for assessment in assessments where !used.contains(assessment.id) {
            guard let start = assessment.windowStartDate, let end = assessment.windowEndDate else { continue }
            let total = max(1, (DateFormatting.daysBetween(start, end) ?? 0) + 1)
            cycles.append(RoadmapCycle(
                id: "assessment:\(assessment.id)",
                startDate: start,
                endDate: end,
                totalWeeks: max(1, Int(((assessment.lookbackDays ?? Double(total)) / 7).rounded())),
                roadmap: nil,
                assessment: assessment,
                isInitialBaseline: assessment.isInitial,
                isCurrent: false,
                isPast: true,
                isFuture: false,
                totalDays: total,
                elapsedDays: total,
                daysUntil: DateFormatting.daysBetween(today, end) ?? 0,
                daysUntilStart: 0,
                progressPct: 100,
                currentPhaseID: nil
            ))
        }

        return cycles.sorted { a, b in
            if a.isCurrent != b.isCurrent { return a.isCurrent }
            if a.endDate != b.endDate { return a.endDate > b.endDate }
            if a.startDate != b.startDate { return a.startDate > b.startDate }
            let aCreated = a.roadmap?.createdAt ?? a.assessment?.createdAt ?? ""
            let bCreated = b.roadmap?.createdAt ?? b.assessment?.createdAt ?? ""
            return aCreated > bCreated
        }
    }

    /// `getDefaultMacrocycleId`: the current roadmap, else the one covering today, else the
    /// newest roadmap, else the newest assessment.
    static func defaultID(_ cycles: [RoadmapCycle], today: String) -> String? {
        cycles.first { $0.isCurrent && $0.roadmap != nil }?.id
            ?? cycles.first { $0.roadmap?.covers(today) == true }?.id
            ?? cycles.first { $0.roadmap != nil }?.id
            ?? cycles.first?.id
    }

    /// Where a tapped assessment notification leads (the web's `?assessment=` handling): the
    /// roadmap the assessment closed or created, else the assessment on its own.
    static func id(forAssessment id: String, in cycles: [RoadmapCycle], roadmaps: [MacrocycleRoadmap]) -> String? {
        if let closing = cycles.first(where: { $0.assessment?.id == id && $0.roadmap != nil }) { return closing.id }
        if let created = roadmaps.first(where: { $0.sourceAssessmentId == id }),
           cycles.contains(where: { $0.id == "roadmap:\(created.id)" }) {
            return "roadmap:\(created.id)"
        }
        return cycles.first { $0.assessment?.id == id }?.id
    }

    /// `findActivePhaseId`
    static func activePhaseID(_ roadmap: MacrocycleRoadmap, today: String) -> String? {
        guard let first = roadmap.phases.first, let last = roadmap.phases.last else { return nil }
        if let containing = roadmap.phase(on: today) { return containing.id }
        if today < roadmap.startDate { return first.id }
        if today > roadmap.endDate { return last.id }
        return roadmap.phases.first { $0.endDate >= today }?.id ?? first.id
    }
}
