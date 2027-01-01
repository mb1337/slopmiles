import Foundation

/// One calendar day of a training week: the planned workout, synced runs and races.
/// Mirrors `TrainingDay` in shared/trainingWeeks.ts.
nonisolated struct TrainingDay: Sendable, Hashable, Identifiable {
    var date: String
    var weekday: Int // 1 = Sunday … 7 = Saturday
    var isToday: Bool
    var isPast: Bool
    var isFuture: Bool
    var workout: PlannedWorkout?
    var workoutReportID: String?
    var runs: [SyncedRun]
    var races: [RaceEvent]
    /// Strength done that day that is on no plan.
    var adHocStrength: [AdHocStrength] = []

    var id: String { date }

    var loggedMovingSeconds: Double { runs.reduce(0) { $0 + $1.movingTimeSeconds } }
    var loggedDistanceMeters: Double { runs.reduce(0) { $0 + $1.distanceMeters } }

    /// `getDayPrimaryTitle`
    var primaryTitle: String {
        if workout != nil { return workoutsInOrder.map(\.title).joined(separator: " + ") }
        if runs.count == 1 { return runs[0].name }
        if runs.count > 1 { return "\(runs[0].name) +\(runs.count - 1)" }
        if let race = races.first { return race.name }
        if let strength = adHocStrength.first { return strength.title }
        return isPast ? String(localized: "No run") : String(localized: "Not planned")
    }

    /// The loaded runs recorded for a planned workout, in the order they were run.
    func runs(of workout: PlannedWorkout) -> [SyncedRun] {
        workout.sessionRuns.compactMap { matched in runs.first { $0.id == matched.runId } }
    }

    /// What a planned workout's runs add up to. The plan keeps a summary of each run, for when
    /// the run itself isn't loaded.
    func sessionTotals(of workout: PlannedWorkout) -> SessionTotals? {
        let matched = workout.sessionRuns
        guard !matched.isEmpty else { return nil }
        return SessionTotals(matched.map { summary in
            guard let run = runs.first(where: { $0.id == summary.runId }) else { return summary }
            var current = summary
            current.distanceMeters = run.distanceMeters
            current.movingTimeSeconds = run.movingTimeSeconds
            current.averageSpeedMps = run.averageSpeedMps
            current.averageHeartrate = run.averageHeartrate
            return current
        })
    }

    var isEmpty: Bool { workout == nil && runs.isEmpty && races.isEmpty && adHocStrength.isEmpty }

    /// A past, non-rest workout that was neither completed nor matched by a run. A workout started by itself
    /// doesn't stand in for it.
    var isMissed: Bool {
        let planned = workouts.filter { $0.workoutType != .rest && !$0.isSkipped(.main) }
        guard isPast, !planned.isEmpty else { return false }
        return planned.allSatisfy { $0.completed != true } && runs.allSatisfy { $0.adHocWorkout != nil }
    }

    /// `getDayMinutes`: minutes planned and minutes done, the two lengths a day's bar is drawn from.
    var minutes: (planned: Double, done: Double) {
        let planned = workouts.reduce(0) { $0 + $1.targetDurationMinutes }
        if !runs.isEmpty { return (planned, (loggedMovingSeconds / 60).rounded()) }
        if workout?.workoutType == .strength, let strength = workout?.syncedStrength {
            return (planned, (strength.durationSeconds / 60).rounded())
        }
        if workout == nil, !adHocStrength.isEmpty {
            return (0, (adHocStrength.reduce(0) { $0 + $1.strength.durationSeconds } / 60).rounded())
        }
        // Checked off by hand: nothing was recorded, so it counts as done to plan.
        return (planned, workouts.filter { $0.completed == true }.reduce(0) { $0 + $1.targetDurationMinutes })
    }
}

nonisolated struct TrainingWeekStats: Sendable, Hashable {
    var runsCount: Int
    var totalDistanceKm: Double
    var totalMovingSeconds: Double
    var totalElevationMeters: Double
    var avgHeartrate: Double?
    var avgSpeedMps: Double
    var targetMinutes: Double
    var planWindowMovingSeconds: Double
}

nonisolated struct TrainingWeek: Sendable, Hashable, Identifiable {
    var startDate: String
    var endDate: String
    var isCurrentWeek: Bool
    var isFutureWeek: Bool
    var days: [TrainingDay]
    var runs: [SyncedRun]
    var planReport: WeeklyReport?
    var reviewReport: WeeklyReport?
    var stats: TrainingWeekStats

    var id: String { startDate }

    /// Port of `isWeekReadyForEarlyReview`: every planned workout of the current week is done and
    /// nothing has reviewed the week yet, so Training offers the review and next week's plan now.
    var isReadyForEarlyReview: Bool {
        guard isCurrentWeek, planReport != nil, reviewReport == nil else { return false }
        let workouts = days.flatMap(\.workouts).filter { $0.workoutType != .rest }
        return !workouts.isEmpty && workouts.allSatisfy { $0.completed == true || $0.isSkipped(.main) }
    }
}

/// Port of `buildTrainingWeeks` / `getDefaultTrainingWeekId` (shared/trainingWeeks.ts).
nonisolated enum TrainingWeekBuilder {
    static func build(
        reports allReports: [WeeklyReport],
        runs: [SyncedRun],
        races: [RaceEvent],
        today: String,
        reviewDayOfWeek: Int,
        dataSource: String?,
        timeZone: TimeZone = .current,
        strength: [AdHocStrength] = [],
        showsNextWeek: Bool = false
    ) -> [TrainingWeek] {
        let weekStartDow = weekStartDow(reviewDayOfWeek: reviewDayOfWeek)
        let reports = allReports
            .filter { DataSources.sharesHistory($0.dataSource, dataSource) }
            .sorted { $0.createdAt > $1.createdAt }

        var runsByDate: [String: [SyncedRun]] = [:]
        var earliest = today, latest = today
        func track(_ day: String?) {
            guard let day, day.count == 10 else { return }
            if day < earliest { earliest = day }
            if day > latest { latest = day }
        }
        for run in runs.from(source: dataSource) {
            let day = run.localDay(in: timeZone)
            track(day)
            runsByDate[day, default: []].append(run)
        }
        for report in reports {
            track(report.planStartDate)
            track(report.planEndDate)
            if report.hasReview, (DateFormatting.daysBetween(report.weekStartDate, report.weekEndDate) ?? 99) <= 13 {
                track(report.weekStartDate)
                track(report.weekEndDate)
            }
        }

        let strengthByDate = Dictionary(grouping: strength, by: \.date)
        strengthByDate.keys.forEach(track)
        let racesByDate = Dictionary(grouping: races, by: \.date)
        var workoutByDate: [String: (PlannedWorkout, WeeklyReport)] = [:]
        for report in reports {
            for workout in report.analysis.plan where workoutByDate[workout.date] == nil {
                workoutByDate[workout.date] = (workout, report)
            }
        }

        // Once the next week has a plan, the one after it can be planned.
        if showsNextWeek { track(addDays(max(today, reports.map(\.planStartDate).max() ?? today), 7)) }

        let firstWeekStart = weekStart(for: earliest, weekStartDow: weekStartDow)
        var cursor = weekStart(for: latest, weekStartDow: weekStartDow)
        var weeks: [TrainingWeek] = []
        var guardCount = 0

        func pickPlanReport(from candidates: [WeeklyReport], start: String, end: String) -> WeeklyReport? {
            if let exact = candidates.first(where: { $0.planStartDate == start }) { return exact }
            var best: WeeklyReport?
            var bestOverlap = 0
            for report in candidates {
                let overlap = report.analysis.plan.count { $0.date >= start && $0.date <= end }
                if overlap > bestOverlap {
                    bestOverlap = overlap
                    best = report
                }
            }
            return best
        }
        let coachReports = reports.filter { $0.generatorMode != "manual" }

        while cursor >= firstWeekStart, guardCount < 260 {
            guardCount += 1
            let start = cursor
            let end = addDays(start, 6)

            // Prefer a coach-generated report over a trimmed hand-built stub for the same week.
            let planReport = pickPlanReport(from: coachReports, start: start, end: end)
                ?? pickPlanReport(from: reports, start: start, end: end)

            var days: [TrainingDay] = []
            var weekRuns: [SyncedRun] = []
            var fromPrimary = 0, plannedDays = 0
            for offset in 0..<7 {
                let date = addDays(start, offset)
                let dayRuns = (runsByDate[date] ?? []).sorted { $0.startDate < $1.startDate }
                weekRuns.append(contentsOf: dayRuns)
                let primary = planReport?.analysis.plan.first { $0.date == date }
                let fallback = primary == nil ? workoutByDate[date] : nil
                var workout = primary ?? fallback?.0
                let reportID = primary != nil ? planReport?.id : fallback?.1.id
                if workout != nil {
                    plannedDays += 1
                    if primary != nil { fromPrimary += 1 }
                }
                // `withRestDayCompletion`: rest days count as done once they're in the past.
                if workout?.workoutType == .rest {
                    workout?.completed = date < today
                    workout?.matchedRun = nil
                    workout?.matchedRuns = nil
                }
                days.append(TrainingDay(
                    date: date,
                    weekday: weekday(of: date),
                    isToday: date == today,
                    isPast: date < today,
                    isFuture: date > today,
                    workout: workout,
                    workoutReportID: reportID,
                    runs: dayRuns,
                    races: racesByDate[date] ?? [],
                    adHocStrength: (strengthByDate[date] ?? []).sorted { $0.strength.startDate < $1.strength.startDate }
                ))
            }
            weekRuns.sort { $0.startDate > $1.startDate }

            let reviewReport: WeeklyReport? = planReport.flatMap { plan in
                reports.first { $0.id != plan.id && $0.hasReview && $0.weekEndDate >= start && $0.weekEndDate <= end }
            }

            let totalDistanceKm = (weekRuns.reduce(0) { $0 + $1.distanceMeters / 1000 } * 100).rounded() / 100
            let totalMoving = weekRuns.reduce(0) { $0 + $1.movingTimeSeconds }
            let hrRuns = weekRuns.compactMap(\.averageHeartrate)
            let avgHR = hrRuns.isEmpty ? nil : ((hrRuns.reduce(0, +) / Double(hrRuns.count)) * 10).rounded() / 10

            let fullPlanFits = planReport != nil
                && fromPrimary == planReport?.analysis.plan.count
                && plannedDays == fromPrimary
            let target: Double = if fullPlanFits, let planReport {
                planTargetMinutes(planReport)
            } else {
                days.reduce(0) { sum, day in
                    sum + day.workouts.filter(\.workoutType.isRun).reduce(0) { $0 + $1.targetDurationMinutes }
                }
            }

            let planned = days.filter { $0.workout != nil }.map(\.date)
            let planWindow: Double = if let first = planned.first, let last = planned.last {
                days.filter { $0.date >= first && $0.date <= last }.reduce(0) { $0 + $1.loggedMovingSeconds }
            } else {
                totalMoving
            }

            weeks.append(TrainingWeek(
                startDate: start,
                endDate: end,
                isCurrentWeek: start <= today && end >= today,
                isFutureWeek: start > today,
                days: days,
                runs: weekRuns,
                planReport: planReport,
                reviewReport: reviewReport,
                stats: TrainingWeekStats(
                    runsCount: weekRuns.count,
                    totalDistanceKm: totalDistanceKm,
                    totalMovingSeconds: totalMoving,
                    totalElevationMeters: weekRuns.reduce(0) { $0 + $1.totalElevationGainMeters }.rounded(),
                    avgHeartrate: avgHR,
                    avgSpeedMps: totalMoving > 0 ? totalDistanceKm * 1000 / totalMoving : 0,
                    targetMinutes: target,
                    planWindowMovingSeconds: planWindow
                )
            ))
            cursor = addDays(cursor, -7)
        }
        return weeks
    }

    /// `getDefaultTrainingWeekId`
    static func defaultWeekID(_ weeks: [TrainingWeek], today: String) -> String? {
        if let current = weeks.first(where: \.isCurrentWeek), current.planReport != nil { return current.id }
        // The coach's first plan can begin next week. One made by hand is just planning ahead.
        if let upcoming = weeks.filter({ $0.startDate > today && $0.planReport?.isHandBuilt == false }).min(by: { $0.startDate < $1.startDate }) {
            return upcoming.id
        }
        return weeks.first(where: \.isCurrentWeek)?.id ?? weeks.first?.id
    }

    /// `getPlanTargetMinutes`
    static func planTargetMinutes(_ report: WeeklyReport) -> Double {
        if let target = report.analysis.nextWeekTargetMinutes, target > 0 { return target }
        return report.analysis.plan.withSecondRuns.filter(\.workoutType.isRun).reduce(0) { $0 + $1.targetDurationMinutes }
    }

    // MARK: Date math on YYYY-MM-DD (UTC noon, like the web)

    private static let utc: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }()

    static func date(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return utc.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
    }

    static func string(_ date: Date) -> String {
        let c = utc.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func addDays(_ day: String, _ delta: Int) -> String {
        guard let date = date(day), let moved = utc.date(byAdding: .day, value: delta, to: date) else { return day }
        return string(moved)
    }

    static func weekday(of day: String) -> Int {
        guard let date = date(day) else { return 1 }
        return utc.component(.weekday, from: date)
    }

    /// `getWeekStartDow`: training weeks start the day after the review day (0 = Sunday).
    static func weekStartDow(reviewDayOfWeek: Int) -> Int {
        (((reviewDayOfWeek % 7) + 7) % 7 + 1) % 7
    }

    static func weekStart(for day: String, weekStartDow: Int) -> String {
        let dow = weekday(of: day) - 1
        return addDays(day, -((dow - weekStartDow + 7) % 7))
    }
}

/// Workout helpers from shared/workoutUtils.ts.
nonisolated extension PlannedWorkout {
    static let defaultTimes: [String: String] = [
        "sunday": "08:00", "monday": "07:00", "tuesday": "07:00", "wednesday": "07:00",
        "thursday": "07:00", "friday": "07:00", "saturday": "08:00",
    ]

    var hasSeparateStrength: Bool { workoutType != .strength && normalizedStrengthAddon != nil }

    /// `hasScheduledWorkoutActivity`
    var hasScheduledActivity: Bool { workoutType != .rest || normalizedStrengthAddon != nil }

    /// The `defaultWorkoutTimes` key for this workout's date (`getWeekdayKeyFromDateIso`), or
    /// for the weekday the coach wrote when the date can't be read.
    var weekdayKey: String {
        let day = String(date.prefix(10))
        guard TrainingWeekBuilder.date(day) != nil else { return dayOfWeek.lowercased() }
        let index = TrainingWeekBuilder.weekday(of: day) - 1
        return WeekdayKey.allCases.first { $0.calendarIndex == index }?.rawValue ?? dayOfWeek.lowercased()
    }

    func defaultScheduledTime(defaults: [String: String]?) -> String? {
        defaults?[weekdayKey] ?? Self.defaultTimes[weekdayKey]
    }

    /// `resolveWorkoutScheduledTime`
    func resolvedScheduledTime(defaults: [String: String]?) -> String? {
        guard hasScheduledActivity else { return nil }
        if let time = scheduledTime, time.count == 5 { return time }
        return defaultScheduledTime(defaults: defaults)
    }

    /// `isStrengthCompletionLocked`: Apple Health completed this day's strength, so it can't be unchecked.
    var isStrengthLocked: Bool {
        workoutType == .strength
            ? completionSource == "synced_health"
            : hasSeparateStrength && strengthCompletionSource == "synced_health"
    }

    /// `getSyncedStrength`: the Health workout behind a locked strength completion.
    var syncedStrength: MatchedHealthStrength? {
        isStrengthLocked ? matchedStrength : nil
    }

    /// `isWorkoutScheduleSettled`: what was planned has been recorded, so its scheduled time no longer matters.
    var isScheduleSettled: Bool {
        if matchedRun != nil { return true }
        return (workoutType == .strength || workoutType == .rest) && syncedStrength != nil
    }

    var isCrossedOff: Bool {
        if workoutType == .rest { return completed == true }
        if hasSeparateStrength { return completed == true && strengthCompleted == true }
        return completed == true
    }
}
