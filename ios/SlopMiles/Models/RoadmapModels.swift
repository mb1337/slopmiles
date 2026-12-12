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
}

/// The parts of an `AssessmentRecord` the app needs to tell finished cycles from the current one.
nonisolated struct RoadmapAssessment: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var roadmapId: String?
    var triggerType: String?
    var dataSource: String?
}

/// `GET /api/roadmaps`
nonisolated struct RoadmapsResponse: Codable, Sendable {
    var roadmaps: [MacrocycleRoadmap]
    var assessments: [RoadmapAssessment]?
}

/// A roadmap with the cycle status the web computes in `buildMacrocycles` (shared/macrocycles.ts).
nonisolated struct RoadmapCycle: Sendable, Identifiable {
    var roadmap: MacrocycleRoadmap
    /// An assessment reviewed this roadmap, so its cycle is closed.
    var isAssessed: Bool
    var isCurrent: Bool
    var totalDays: Int
    var elapsedDays: Int
    var daysUntil: Int
    var progressPct: Int
    var currentPhaseID: String?

    var id: String { roadmap.id }
    var isFuture: Bool { !isCurrent && !isAssessed && roadmap.startDate > DateFormatting.today }

    /// Cycles newest first, as the web orders them (end date, then creation time).
    static func build(roadmaps: [MacrocycleRoadmap], assessments: [RoadmapAssessment], dataSource: String?, today: String) -> [RoadmapCycle] {
        let roadmaps = roadmaps
            .filter { DataSources.sharesHistory($0.dataSource, dataSource) }
            .sorted { ($0.endDate, $0.createdAt) > ($1.endDate, $1.createdAt) }
        let assessments = assessments.filter { DataSources.sharesHistory($0.dataSource, dataSource) }
        var used = Set<String>()
        let latestID = roadmaps.first?.id

        return roadmaps.map { roadmap in
            let match = assessments.first {
                !used.contains($0.id) && $0.triggerType != "initial"
                    && $0.id != roadmap.sourceAssessmentId && $0.roadmapId == roadmap.id
            }
            if let match { used.insert(match.id) }
            let assessed = match != nil

            let anchor = TrainingWeekBuilder.addDays(roadmap.startDate, -1)
            let total = max(1, DateFormatting.daysBetween(anchor, roadmap.endDate) ?? 1)
            let elapsed = assessed ? total : min(total, max(0, DateFormatting.daysBetween(anchor, today) ?? 0))
            return RoadmapCycle(
                roadmap: roadmap,
                isAssessed: assessed,
                isCurrent: !assessed && (roadmap.covers(today) || roadmap.id == latestID),
                totalDays: total,
                elapsedDays: elapsed,
                daysUntil: DateFormatting.daysBetween(today, roadmap.endDate) ?? 0,
                progressPct: assessed ? 100 : Int((Double(elapsed) / Double(total) * 100).rounded()),
                currentPhaseID: activePhaseID(roadmap, today: today)
            )
        }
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
