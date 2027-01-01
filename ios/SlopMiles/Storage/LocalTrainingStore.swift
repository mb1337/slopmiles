import Foundation

/// High-level local-first repository built directly over `LocalDatabase` (zero JavaScriptCore).
///
/// Handles all local Tier 1 reads & writes, HealthKit ingestion, workout-to-run matching, hand
/// planning, fitness/VDOT computation, shoe mileage, reminders, `.ics` export, and cached Tier 3 reads.
/// Every local Tier 1 write marks the row dirty so `SyncCoordinator` pushes it to iCloud or the server.
actor LocalTrainingStore {
    static let shared = LocalTrainingStore()

    let db: LocalDatabase
    /// Callback invoked on MainActor whenever a Tier 1 or Tier 2 mutation completes locally, so `SyncCoordinator` schedules a sync.
    private var onLocalMutation: (@Sendable () -> Void)?

    init(db: LocalDatabase = .shared) {
        self.db = db
    }

    func setMutationHandler(_ handler: (@Sendable () -> Void)?) {
        self.onLocalMutation = handler
    }

    private func notifyMutated() {
        onLocalMutation?()
    }

    // MARK: - Settings

    func loadSettings(isServerConnected: Bool = false) async throws -> AppSettings {
        let synced = try await db.loadSyncedSettings()
        let athlete = synced.athlete?.value ?? .phoneDefault
        let schedule = synced.schedule?.value ?? .phoneDefault
        let defaultTimes = synced.defaultWorkoutTimes?.value ?? Self.defaultWorkoutTimes
        let notifications = synced.notifications?.value ?? .phoneDefault
        let themeColor = synced.themeColor?.value ?? .standard
        let themeMode = synced.themeMode?.value ?? "system"
        let dataSource = try await db.syncMetaString("data_source") ?? "apple_health"
        let onboardingCompleted = (try await db.syncMetaString("onboarding_completed")) == "1"
        let coachFlag = (try await db.syncMetaString("coach_enabled")) == "1"
        let coachEnabled = isServerConnected && coachFlag
        let vdot = try await currentVdot()
        let healthStatus = try await appleHealthStatus()

        return AppSettings(
            dataSource: dataSource,
            demoDataAvailable: false,
            aiProvider: "codex_cli",
            themeColor: themeColor,
            themeMode: themeMode,
            athlete: athlete,
            schedule: schedule,
            currentVdot: vdot,
            defaultWorkoutTimes: defaultTimes,
            appleHealth: healthStatus,
            garmin: nil,
            notifications: notifications,
            onboardingCompleted: onboardingCompleted,
            coachEnabled: coachEnabled
        )
    }

    func updateSettings(_ patch: SettingsPatch, isServerConnected: Bool = false) async throws -> SettingsUpdateResponse {
        let nowIso = LocalDatabase.isoNow()
        var current = try await loadSettings(isServerConnected: isServerConnected)
        if let athlete = patch.athlete {
            try await db.saveSetting("athlete", value: athlete, updatedAt: nowIso, markDirty: true)
            let isNewMax = athlete.maxHeartRate != current.athlete.maxHeartRate
            current.athlete = athlete
            if isNewMax {
                let timeZone = TimeZone(identifier: current.schedule.timezone) ?? .current
                try await updateZones(try await heartRateProfile(timeZone: timeZone), timeZone: timeZone, markDirty: true)
            }
        }
        if let schedule = patch.schedule {
            try await db.saveSetting("schedule", value: schedule, updatedAt: nowIso, markDirty: true)
            current.schedule = schedule
        }
        if let times = patch.defaultWorkoutTimes {
            var merged = current.defaultWorkoutTimes ?? [:]
            for (k, v) in times { merged[k.lowercased()] = v }
            try await db.saveSetting("defaultWorkoutTimes", value: merged, updatedAt: nowIso, markDirty: true)
            try await syncUpcomingDefaultTimes(merged, timeZone: TimeZone(identifier: current.schedule.timezone) ?? .current)
        }
        if let source = patch.dataSource {
            try await db.setSyncMetaString("data_source", source)
        }
        if let completed = patch.onboardingCompleted {
            try await db.setSyncMetaString("onboarding_completed", completed ? "1" : "0")
        }
        if let coach = patch.coachEnabled {
            try await db.setSyncMetaString("coach_enabled", coach ? "1" : "0")
        }
        notifyMutated()
        let updated = try await loadSettings(isServerConnected: isServerConnected)
        let reports = try await loadReports()
        return SettingsUpdateResponse(settings: updated, updatedReports: reports, scheduler: nil)
    }

    func updateAppearance(themeColor: ThemeColorID? = nil, themeMode: String? = nil, isServerConnected: Bool = false) async throws -> AppSettings {
        let nowIso = LocalDatabase.isoNow()
        if let themeColor {
            try await db.saveSetting("themeColor", value: themeColor, updatedAt: nowIso, markDirty: true)
        }
        if let themeMode {
            try await db.saveSetting("themeMode", value: themeMode, updatedAt: nowIso, markDirty: true)
        }
        notifyMutated()
        return try await loadSettings(isServerConnected: isServerConnected)
    }

    /// Without a server, days follow the phone's time zone.
    func setTimeZone(_ identifier: String, isServerConnected: Bool = false) async throws -> AppSettings {
        try await db.setScheduleTimeZone(identifier)
        return try await loadSettings(isServerConnected: isServerConnected)
    }

    func updatePushConfig(_ patch: PushConfigPatch, isServerConnected: Bool = false) async throws -> AppSettings {
        var cfg = try await loadSettings(isServerConnected: isServerConnected).notifications ?? .phoneDefault
        if let v = patch.workoutsEnabled { cfg.workoutsEnabled = v }
        if let v = patch.workoutLeadMinutes { cfg.workoutLeadMinutes = max(0, min(1440, v)) }
        if let v = patch.weeklyReviewsEnabled { cfg.weeklyReviewsEnabled = v }
        if let v = patch.assessmentsEnabled { cfg.assessmentsEnabled = v }
        if let v = patch.chatRepliesEnabled { cfg.chatRepliesEnabled = v }
        try await db.saveSetting("notifications", value: cfg, updatedAt: LocalDatabase.isoNow(), markDirty: true)
        notifyMutated()
        return try await loadSettings(isServerConnected: isServerConnected)
    }

    // MARK: - Reports & First-Class Planned Workouts

    /// Hydrates `WeeklyReport` projections from first-class `planned_workouts` + `weekly_reviews` + `workout_matches`.
    func loadReports() async throws -> [WeeklyReport] {
        let settings = try await loadSettings()
        let dataSource = settings.dataSource
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        let today = DateFormatting.today(in: tz)
        let weekStartDow = TrainingWeekBuilder.weekStartDow(reviewDayOfWeek: settings.schedule.dayOfWeek)

        let plannedItems = try await db.listPlannedWorkouts(dataSource: dataSource)
        let reviews = try await db.listWeeklyReviews(dataSource: dataSource)
        let matches = try await db.loadWorkoutMatches()

        func hydrate(_ item: SyncPlannedWorkout) -> PlannedWorkout {
            var day = withResults(item.workout)
            day.second = day.second.map(withResults)
            return day
        }

        func withResults(_ workout: PlannedWorkout) -> PlannedWorkout {
            var w = workout
            if let matchedRuns = matches.runs[w.id], !matchedRuns.isEmpty {
                w.matchedRuns = matchedRuns
                w.matchedRun = matchedRuns.max { $0.distanceMeters < $1.distanceMeters }
                w.completed = true
                w.completionSource = "synced_run"
            } else if w.completionSource == "synced_run" {
                w.matchedRuns = nil
                w.matchedRun = nil
                w.completed = nil
                w.completionSource = nil
            }
            if let matchedStrength = matches.strength[w.id] {
                w.matchedStrength = matchedStrength
                if w.workoutType == .strength {
                    w.completed = true
                    w.completionSource = "synced_health"
                } else if w.normalizedStrengthAddon != nil {
                    w.strengthCompleted = true
                    w.strengthCompletionSource = "synced_health"
                }
            }
            if w.workoutType == .rest && w.date < today {
                w.completed = true
            }
            return w
        }

        var reports: [WeeklyReport] = []
        var groupedByReport: [String: [PlannedWorkout]] = [:]
        /// By the ID of the week the server keeps them in. Weeks it doesn't have go by their first day.
        var plannedByHand: [String: [SyncPlannedWorkout]] = [:]
        let reviewIDs = Set(reviews.map(\.id))

        for item in plannedItems {
            if let rid = item.reportId, reviewIDs.contains(rid) {
                groupedByReport[rid, default: []].append(hydrate(item))
            } else {
                let weekStart = TrainingWeekBuilder.weekStart(for: item.date, weekStartDow: weekStartDow)
                plannedByHand[item.reportId ?? "manual-\(weekStart)", default: []].append(item)
            }
        }

        // Coach weekly reviews with their linked planned workouts
        for rev in reviews {
            let plan = (groupedByReport[rev.id] ?? []).sorted { $0.date < $1.date }
            reports.append(WeeklyReport(
                id: rev.id,
                createdAt: rev.createdAt,
                amendedAt: rev.amendedAt,
                weekStartDate: rev.weekStartDate,
                weekEndDate: rev.weekEndDate,
                planStartDate: rev.planStartDate,
                planEndDate: rev.planEndDate,
                dataSource: rev.dataSource,
                generatorMode: rev.generatorMode,
                modelUsed: rev.modelUsed,
                triggerType: rev.triggerType,
                runsCount: rev.runsCount,
                totalDistanceKm: rev.totalDistanceKm,
                totalMovingSeconds: rev.totalMovingSeconds,
                totalElevationMeters: rev.totalElevationMeters,
                avgHeartrate: rev.avgHeartrate,
                analysis: WeeklyReviewAnalysis(
                    reviewMarkdown: rev.reviewMarkdown,
                    nextWeekTargetMinutes: rev.nextWeekTargetMinutes,
                    nextWeekTargetDistanceKm: rev.nextWeekTargetDistanceKm,
                    plan: plan,
                    followUpQuestions: rev.followUpQuestions
                ),
                planVdot: rev.planVdot
            ))
        }

        // Standalone manual planned workouts grouped into virtual weekly containers for the UI
        for (id, items) in plannedByHand {
            let plan = items.map(hydrate).sorted { $0.date < $1.date }
            guard let first = plan.first, let last = plan.last else { continue }
            let weekStart = TrainingWeekBuilder.weekStart(for: first.date, weekStartDow: weekStartDow)
            let createdAt = items.map(\.createdAt).min() ?? LocalDatabase.isoNow()
            let weekEnd = TrainingWeekBuilder.addDays(weekStart, 6)
            reports.append(WeeklyReport(
                id: id,
                createdAt: createdAt,
                amendedAt: nil,
                weekStartDate: TrainingWeekBuilder.addDays(weekStart, -7),
                weekEndDate: TrainingWeekBuilder.addDays(weekStart, -1),
                planStartDate: weekStart,
                planEndDate: max(weekEnd, last.date),
                dataSource: dataSource,
                generatorMode: "manual",
                modelUsed: "",
                triggerType: "manual",
                runsCount: 0,
                totalDistanceKm: 0,
                totalMovingSeconds: 0,
                totalElevationMeters: 0,
                avgHeartrate: nil,
                analysis: WeeklyReviewAnalysis(reviewMarkdown: "", nextWeekTargetMinutes: nil, nextWeekTargetDistanceKm: nil, plan: plan, followUpQuestions: nil),
                planVdot: try await currentVdot()
            ))
        }

        return reports.sorted { $0.createdAt > $1.createdAt }
    }

    /// All days change together, from what was planned before, so two days can trade places. Mirrors
    /// `applyPlanDayChanges` in shared/planEditing.ts and `changePlanDays` in server/services/planEdits.ts.
    func changePlanDays(_ changes: [PlanDayChange]) async throws -> [WeeklyReport] {
        let settings = try await loadSettings()
        let today = DateFormatting.today(in: TimeZone(identifier: settings.schedule.timezone) ?? .current)
        guard changes.allSatisfy({ $0.date >= today }) else {
            throw APIError.server(status: 400, message: String(localized: "Past days can't be changed."))
        }
        let weekStartDow = TrainingWeekBuilder.weekStartDow(reviewDayOfWeek: settings.schedule.dayOfWeek)
        let items = try await db.listPlannedWorkouts(dataSource: settings.dataSource)
        let itemByID = Dictionary(items.map { ($0.id, $0) }) { first, _ in first }
        let reports = try await loadReports()
        // The newest plan for a day is the one the app shows.
        var planned: [String: PlannedWorkout] = [:]
        for workout in reports.flatMap(\.analysis.plan) where planned[workout.date] == nil { planned[workout.date] = workout }
        let result = try PlanDayEditor(
            changes: changes, planned: planned, courses: try await db.listCourses(), defaultTimes: settings.defaultWorkoutTimes ?? [:],
            athlete: try await athleteZones(settings)
        ).result()

        let now = LocalDatabase.isoNow()
        let kept = Set(result.values.compactMap { $0?.id })
        let saved = result.compactMap { date, workout -> SyncPlannedWorkout? in
            guard let workout else { return nil }
            let before = itemByID[workout.id]
            let weekStart = TrainingWeekBuilder.weekStart(for: date, weekStartDow: weekStartDow)
            let week = reports.first { report in planned[date].map { day in report.analysis.plan.contains { $0.id == day.id } } ?? false }
                ?? reports.first { $0.planStartDate <= date && $0.planEndDate >= date }
            return SyncPlannedWorkout(
                id: workout.id, date: date,
                // A week that only this device knows has an ID made of its first day.
                reportId: week.flatMap { $0.id == "manual-\(weekStart)" ? nil : $0.id },
                dataSource: settings.dataSource, origin: before?.origin ?? "manual", workout: workout,
                createdAt: before?.createdAt ?? now, updatedAt: now
            )
        }
        // Out of every plan, or an older one would show through.
        let deleted = items.filter { result.keys.contains($0.date) && !kept.contains($0.id) }.map(\.id)
        try await db.changePlannedWorkouts(deleting: deleted, saving: saved, at: now)
        // The coach's totals no longer hold; without them the app adds up the days.
        let changedReports = reports.filter { report in
            saved.contains { $0.reportId == report.id }
                || report.analysis.plan.contains { result.keys.contains($0.date) || kept.contains($0.id) }
        }
        try await db.clearWeeklyTargets(reviewIDs: Set(changedReports.map(\.id)))

        try await recomputeWorkoutMatches()
        notifyMutated()
        return try await loadReports()
    }

    // MARK: - Workout Comparison

    /// What was run for each step of a planned workout.
    func workoutComparison(workoutID: String) async throws -> WorkoutComparison? {
        guard let workout = try await loadReports().flatMap(\.analysis.plan).workout(id: workoutID) else { return nil }
        return try await compare(workout)
    }

    /// The same for a workout started by itself.
    func workoutComparison(runID: String) async throws -> WorkoutComparison? {
        guard let run = try await loadRuns(limit: 0).runs.first(where: { $0.id == runID }),
              let workout = PlannedWorkout(adHoc: run, date: run.localDay(in: .current)) else { return nil }
        return try await compare(workout)
    }

    private func compare(_ workout: PlannedWorkout) async throws -> WorkoutComparison? {
        guard let structure = workout.structure, !workout.sessionRuns.isEmpty else { return nil }
        let all = try await loadRuns(limit: 0).runs
        let runs = workout.sessionRuns.compactMap { matched in all.first { $0.id == matched.runId } }
        // Part of a session says little about the whole.
        guard runs.count == workout.sessionRuns.count else { return nil }
        var recordings: [String: HealthWorkoutUpload] = [:]
        for run in runs { recordings[run.id] = try await db.loadRecording(id: run.id) }
        return LocalWorkoutComparison.compare(
            structure, runs: runs, recordings: recordings, treadmill: runs.contains { $0.isTreadmillRun(workout: workout) }
        )
    }

    func updateWorkout(reportID: String, workoutID: String, patch: APIClient.WorkoutPatch) async throws -> WeeklyReport {
        var found = try await db.plannedWorkout(id: workoutID)
        // A second run is kept in its day's workout.
        if found == nil { found = try await db.listPlannedWorkouts().first { $0.workout.second?.id == workoutID } }
        guard var item = found, var w = [item.workout].workout(id: workoutID) else {
            throw APIError.server(status: 404, message: String(localized: "Workout not found."))
        }
        let strengthLocked = (w.workoutType == .strength && w.completionSource == "synced_health")
            || w.strengthCompletionSource == "synced_health"

        if let completed = patch.completed, !strengthLocked {
            w.completed = completed
            w.completionSource = completed ? "manual" : nil
        }
        if let sc = patch.strengthCompleted, !strengthLocked {
            if w.workoutType == .strength {
                w.completed = sc
                w.completionSource = sc ? "manual" : nil
            } else {
                w.strengthCompleted = sc
                w.strengthCompletionSource = sc ? "manual" : nil
            }
        }
        if w.completed == true { w.applySkips([.main: false]) }
        if w.strengthCompleted == true { w.applySkips([.strength: false]) }
        if let skip = patch.skip {
            // The runs that complete a workout are kept apart from it.
            let shown = try await loadReports().flatMap(\.analysis.plan).workout(id: workoutID) ?? w
            guard skip.allSatisfy({ !$0.value || shown.isSkipped($0.key) || shown.canSkip($0.key) }) else {
                throw APIError.server(status: 400, message: String(localized: "A workout that's already done can't be skipped."))
            }
            var changed = shown
            changed.applySkips(skip)
            w.skipped = changed.skipped
            if w.isSkipped(.main) == false, changed.isSkipped(.main) { (w.completed, w.completionSource) = (nil, nil) }
        }
        if let notes = patch.athleteNotes {
            let trimmed = notes.trimmingCharacters(in: .whitespacesAndNewlines)
            w.athleteNotes = trimmed.isEmpty ? nil : trimmed
        }
        if let timeChange = patch.scheduledTime {
            switch timeChange {
            case .set(let time):
                w.scheduledTime = time
                w.scheduledTimeCustomized = true
            case .reset:
                let defaults = try await loadSettings().defaultWorkoutTimes ?? [:]
                w.scheduledTime = w.id == item.workout.id
                    ? defaults[Self.weekdayName(for: w.date).lowercased()] : PlannedWorkout.secondRunTime(after: item.workout.scheduledTime)
                w.scheduledTimeCustomized = nil
            }
        }
        item.workout.update(id: workoutID) { $0 = w }
        item.updatedAt = LocalDatabase.isoNow()
        try await db.savePlannedWorkout(item, markDirty: true)
        if patch.skip != nil { try await recomputeWorkoutMatches() }
        notifyMutated()
        let reports = try await loadReports()
        if let found = reports.first(where: { $0.id == reportID || $0.analysis.plan.workout(id: workoutID) != nil }) {
            return found
        }
        throw APIError.server(status: 404, message: String(localized: "Report not found."))
    }

    func deleteReport(id: String) async throws {
        guard let report = try await loadReports().first(where: { $0.id == id }) else { return }
        try await db.changePlannedWorkouts(deleting: report.analysis.plan.map(\.id), saving: [], at: LocalDatabase.isoNow())
        try await db.deleteWeeklyReview(id: id)
        notifyMutated()
    }

    private func syncUpcomingDefaultTimes(_ defaults: [String: String], timeZone: TimeZone) async throws {
        let today = DateFormatting.today(in: timeZone)
        let nowIso = LocalDatabase.isoNow()
        for var item in try await db.listPlannedWorkouts() {
            guard item.date >= today, item.workout.completed != true, item.workout.scheduledTimeCustomized != true else { continue }
            guard item.workout.workoutType != .rest || item.workout.normalizedStrengthAddon != nil else { continue }
            let expected = defaults[Self.weekdayName(for: item.date).lowercased()]
            guard item.workout.scheduledTime != expected else { continue }
            item.workout.scheduledTime = expected
            item.updatedAt = nowIso
            try await db.savePlannedWorkout(item, markDirty: true)
        }
    }

    // MARK: - Runs, Overlays & Apple Health Ingestion

    func loadRuns(limit: Int = 2000) async throws -> RunsResponse {
        let settings = try await loadSettings()
        let source = settings.dataSource
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        let rawRuns = try await db.listRawActivityRuns(source: source, limit: limit)
        let corrections = Dictionary(uniqueKeysWithValues: try await db.listRunCorrections().map { ($0.runId, $0) })
        let notesByRun = Dictionary(grouping: try await db.listRunNotes(), by: \.runId)
        let shoeByRun = Dictionary(uniqueKeysWithValues: try await db.listRunShoes().map { ($0.runId, $0.shoeId) })

        let runs = rawRuns.map { run -> SyncedRun in
            var r = run
            if let corr = corrections[r.id] {
                if let dist = corr.overrides.distanceMeters {
                    r.distanceMeters = dist
                    if r.movingTimeSeconds > 0 { r.averageSpeedMps = dist / r.movingTimeSeconds }
                }
                if let moving = corr.overrides.movingTimeSeconds {
                    r.movingTimeSeconds = moving
                    if moving > 0 { r.averageSpeedMps = r.distanceMeters / moving }
                }
                r.correction = RunCorrectionInfo(
                    reason: corr.reason,
                    correctedAt: corr.updatedAt,
                    source: corr.source,
                    overrides: corr.overrides,
                    original: corr.originalSnapshot
                )
            }
            r.notes = notesByRun[r.id]
            r.shoeId = shoeByRun[r.id]
            return r
        }

        let others = try await db.listOtherActivitySummaries(source: source)
        let adHocStrength: [AdHocStrength] = others.compactMap { w in
            guard let adHoc = w.adHocWorkout, LocalHealthAnalytics.isStrengthActivity(w.activityType) else { return nil }
            let day = DateFormatting.dayString(
                from: DateFormatting.parseTimestamp(w.startDate) ?? .now,
                in: w.timeZone.flatMap(TimeZone.init(identifier:)) ?? tz
            )
            return AdHocStrength(
                date: day,
                title: adHoc.title,
                strength: MatchedHealthStrength(
                    workoutId: w.id,
                    activityType: w.activityType,
                    startDate: w.startDate,
                    endDate: w.endDate,
                    timeZone: w.timeZone,
                    durationSeconds: w.durationSeconds,
                    activeEnergyKcal: w.activeEnergyKcal,
                    averageHeartrate: w.stats?.heartRate?.avg,
                    maxHeartrate: w.stats?.heartRate?.max,
                    effortScore: w.effortScore ?? w.estimatedEffortScore
                )
            )
        }

        let lastSync = try await db.syncMetaString("health_last_sync_at")
        let liveSync = lastSync.map { LiveSyncState(source: source, lookbackDays: 365, fetchedAt: $0, fromCache: true) }
        return RunsResponse(source: source, runs: runs, totalCount: runs.count, liveSync: liveSync, adHocStrength: adHocStrength.isEmpty ? nil : adHocStrength)
    }

    /// Directly ingests HealthKit batches into local `health_cache.db` (lightweight summaries + separate series),
    /// tags watch-chosen shoes on first arrival, and recomputes `workout_matches`.
    func ingestAppleHealth(_ request: AppleHealthSyncRequest, markTelemetryDirty: Bool = true) async throws -> AppleHealthSyncResponse {
        let settings = try await loadSettings()
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        if request.enable == true {
            try await db.setSyncMetaString("data_source", "apple_health")
        }
        if var chars = request.characteristics {
            if let starts = chars.heartRateZoneStarts { try await saveHeartRateZones(starts) }
            chars.heartRateZoneStarts = nil
            let data = try JSONEncoder().encode(chars)
            try await db.setSyncMetaString("health_characteristics_json", String(decoding: data, as: UTF8.self))
        }
        if let dev = request.device {
            let label = [dev.name, dev.model].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " · ")
            if !label.isEmpty { try await db.setSyncMetaString("health_device_label", label) }
        }

        var deletedCount = 0
        if let deleted = request.deletedWorkoutIds, !deleted.isEmpty {
            try await db.deleteActivities(ids: deleted, source: "apple_health", recordTombstones: true)
            deletedCount = deleted.count
        }

        var daysUpserted = 0
        if let days = request.dailyMetrics, !days.isEmpty {
            try await db.upsertDailyMetrics(days, source: "apple_health", markDirty: markTelemetryDirty)
            daysUpserted = days.count
        }

        for upload in request.workouts ?? [] {
            if let series = upload.series { try await db.saveActivitySeries(activityId: upload.id, series: series) }
        }
        let yearAgo = TrainingWeekBuilder.addDays(DateFormatting.today(in: tz), -365)
        let observedMax = ((request.workouts ?? []).filter { $0.startDate >= yearAgo }.compactMap {
            LocalHealthAnalytics.sustainedMaxHeartRate($0.series?.heartRate) ?? $0.stats?.heartRate?.max
        }.filter { (100...225).contains($0) } + [try await db.observedMaxHeartRate(since: yearAgo)].compactMap(\.self)).max()
        try await db.setSyncMetaString("observed_max_hr", observedMax.map { String($0) })
        let hrProfile = try await heartRateProfile(timeZone: tz)

        let existingShoeAssignments = Set(try await db.listRunShoes().map(\.runId))
        let knownShoes = Set(try await db.listShoeRecords().map(\.id))

        var workoutsUpserted = 0
        var runsUpserted = 0
        for upload in request.workouts ?? [] {
            let workoutTZ = upload.timeZone.flatMap(TimeZone.init(identifier:)) ?? tz
            let localDate = DateFormatting.dayString(
                from: DateFormatting.parseTimestamp(upload.startDate) ?? .now,
                in: workoutTZ
            )
            if LocalHealthAnalytics.isRunActivity(upload.activityType) {
                // Tag watch-selected shoe only the first time a run arrives.
                if let shoeId = upload.shoeId, knownShoes.contains(shoeId), !existingShoeAssignments.contains(upload.id) {
                    try await db.setRunShoe(runId: upload.id, shoeId: shoeId, markDirty: true)
                }
                let run = LocalHealthAnalytics.projectRun(from: upload, source: "apple_health", hrProfile: hrProfile, fallbackTimeZone: tz)
                try await db.upsertActivityRun(run, summary: upload, localDate: localDate, markDirty: markTelemetryDirty)
                runsUpserted += 1
            } else {
                try await db.upsertOtherActivity(upload, source: "apple_health", localDate: localDate, markDirty: markTelemetryDirty)
            }
            workoutsUpserted += 1
        }

        try await db.setSyncMetaString("health_last_sync_at", LocalDatabase.isoNow())
        if request.final {
            try await updateZones(hrProfile, timeZone: tz, markDirty: markTelemetryDirty)
            try await recomputeWorkoutMatches()
            notifyMutated()
        }

        let status = try await appleHealthStatus()
        let nextSettings = try await loadSettings()
        return AppleHealthSyncResponse(
            status: status,
            settings: nextSettings,
            upserted: .init(workouts: workoutsUpserted, runs: runsUpserted, days: daysUpserted),
            deleted: deletedCount,
            autoAmendmentStarted: false
        )
    }

    private func healthCharacteristics() async throws -> HealthCharacteristicsUpload? {
        let stored = try await db.syncMetaString("health_characteristics_json").flatMap {
            try? JSONDecoder().decode(HealthCharacteristicsUpload.self, from: Data($0.utf8))
        }
        guard let starts = try await db.loadSyncedSettings().heartRateZones?.value, !starts.isEmpty else { return stored }
        var characteristics = stored ?? HealthCharacteristicsUpload()
        characteristics.heartRateZoneStarts = starts
        return characteristics
    }

    /// A synced setting, since only the iPhone reads Apple Health and the iPad shows the same zones.
    private func saveHeartRateZones(_ starts: [Int]) async throws {
        guard starts != (try await db.loadSyncedSettings().heartRateZones?.value ?? []) else { return }
        try await db.saveSetting("heartRateZones", value: starts, updatedAt: LocalDatabase.isoNow(), markDirty: true)
    }

    private func athleteZones(_ settings: AppSettings) async throws -> AthleteZones {
        let profile = try await heartRateProfile(timeZone: TimeZone(identifier: settings.schedule.timezone) ?? .current)
        return AthleteZones(
            vdot: settings.currentVdot?.value, ownMaxHeartRate: settings.athlete.maxHeartRate,
            estimatedMaxHeartRate: profile.knowsMaxHR ? Int(profile.maxHR) : nil,
            zones: profile.zones, areApples: profile.appleZoneStarts != nil
        )
    }

    private func heartRateProfile(timeZone: TimeZone) async throws -> LocalHealthAnalytics.HRProfile {
        LocalHealthAnalytics.HRProfile.build(
            runs: try await db.listRawActivityRuns(source: "apple_health"),
            dailyMetrics: try await db.listDailyMetrics(source: "apple_health"),
            characteristics: try await healthCharacteristics(),
            athleteMax: try await db.loadSyncedSettings().athlete?.value.maxHeartRate,
            observedMax: try await db.syncMetaString("observed_max_hr").flatMap(Double.init),
            todayIso: DateFormatting.today(in: timeZone)
        )
    }

    /// Works out every run again after the maximum heart rate or the zones changed: runs that came before have the old
    /// ones. The number goes up when runs are worked out differently.
    private func updateZones(_ profile: LocalHealthAnalytics.HRProfile, timeZone: TimeZone, markDirty: Bool) async throws {
        let zones = profile.appleZoneStarts.map { "/" + $0.map(String.init).joined(separator: "-") } ?? ""
        let version = "2:\(Int(profile.maxHR))/\(Int(profile.restingHR))/\(profile.isFemale ? "f" : "m")\(zones)"
        guard try await db.syncMetaString("hr_zones_version") != version else { return }
        for id in try await db.recordedRunIDs() {
            guard let recording = try await db.loadRecording(id: id) else { continue }
            let run = LocalHealthAnalytics.projectRun(from: recording, source: "apple_health", hrProfile: profile, fallbackTimeZone: timeZone)
            try await db.upsertActivityRun(run, summary: recording, localDate: run.localDay(in: timeZone), markDirty: markDirty)
        }
        try await db.setSyncMetaString("hr_zones_version", version)
    }

    func appleHealthStatus() async throws -> AppleHealthStatus {
        let counts = try await db.healthCounts(source: "apple_health")
        let dataSource = try await db.syncMetaString("data_source") ?? "apple_health"
        let lastSyncAt = try await db.syncMetaString("health_last_sync_at")
        let deviceLabel = try await db.syncMetaString("health_device_label")
        return AppleHealthStatus(
            enabled: dataSource == "apple_health",
            hasData: counts.workouts > 0 || counts.days > 0,
            lastSyncAt: lastSyncAt,
            deviceLabel: deviceLabel,
            uploader: nil,
            workoutsCount: counts.workouts,
            runsCount: counts.runs,
            dailyMetricsCount: counts.days,
            earliestWorkoutDate: counts.earliest,
            latestWorkoutDate: counts.latestWorkout,
            latestDailyDate: counts.latestDay
        )
    }

    func deleteAppleHealthData() async throws -> AppleHealthStateResponse {
        try await db.deleteHealthData(source: "apple_health")
        try await db.setSyncMetaString("health_last_sync_at", nil)
        try await saveHeartRateZones([])
        try await recomputeWorkoutMatches()
        notifyMutated()
        return AppleHealthStateResponse(status: try await appleHealthStatus(), settings: try await loadSettings())
    }

    /// Deterministically matches runs and eligible strength workouts (>= 180s) to `planned_workouts`
    /// and writes the derived `health.workout_matches` cache table without mutating `planned_workouts`.
    func recomputeWorkoutMatches() async throws {
        let settings = try await loadSettings()
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        let planned = try await db.listPlannedWorkouts(dataSource: settings.dataSource)
        let runsResp = try await loadRuns(limit: 5000)
        let others = try await db.listOtherActivitySummaries(source: settings.dataSource)

        // Group eligible non-ad-hoc runs by local date
        let eligibleRuns = runsResp.runs.filter { $0.adHocWorkout == nil && ($0.distanceMeters >= 400 || $0.movingTimeSeconds >= 180) }
        let runsByDay = Dictionary(grouping: eligibleRuns) { $0.localDay(in: tz) }

        // Group eligible strength workouts (>= 180s, non-ad-hoc) by local date
        let eligibleStrength = others.filter {
            $0.adHocWorkout == nil && LocalHealthAnalytics.isStrengthActivity($0.activityType) && $0.durationSeconds >= 180
        }
        let strengthByDay = Dictionary(grouping: eligibleStrength) { w -> String in
            DateFormatting.dayString(
                from: DateFormatting.parseTimestamp(w.startDate) ?? .now,
                in: w.timeZone.flatMap(TimeZone.init(identifier:)) ?? tz
            )
        }

        let encoder = JSONEncoder()
        var rows: [(plannedId: String, activityId: String, kind: String, matchedJSON: String)] = []
        // Two of the coach's plans can cover the same day. Each gets its runs, like on the server, so the one that the
        // app shows is done too.
        var usedRunIDs: [String?: Set<String>] = [:]

        for item in planned {
            let w = item.workout
            // Match runs on running workout days
            let planned = w.dayWorkouts.filter { $0.workoutType.isRun && !$0.isSkipped(.main) }
            let dayRuns = planned.isEmpty ? [] : (runsByDay[w.date] ?? [])
                .filter { usedRunIDs[item.reportId]?.contains($0.id) != true }.sorted { $0.startDate < $1.startDate }
            for (workout, runs) in zip(planned, DayRunSharing.split(dayRuns, between: planned)) {
                for run in runs {
                    usedRunIDs[item.reportId, default: []].insert(run.id)
                    let matched = MatchedSyncedRun(
                        runId: run.id,
                        name: run.name,
                        sportType: run.sportType,
                        startDate: run.startDate,
                        distanceMeters: run.distanceMeters,
                        movingTimeSeconds: run.movingTimeSeconds,
                        averageSpeedMps: run.averageSpeedMps,
                        averageHeartrate: run.averageHeartrate
                    )
                    if let data = try? encoder.encode(matched) {
                        rows.append((workout.id, run.id, "run", String(decoding: data, as: UTF8.self)))
                    }
                }
            }
            // Match longest eligible strength workout on standalone strength or strengthAddon days
            if w.workoutType == .strength ? !w.isSkipped(.main) : w.normalizedStrengthAddon != nil && !w.isSkipped(.strength) {
                if let best = (strengthByDay[w.date] ?? []).max(by: { $0.durationSeconds < $1.durationSeconds }) {
                    let matched = MatchedHealthStrength(
                        workoutId: best.id,
                        activityType: best.activityType,
                        startDate: best.startDate,
                        endDate: best.endDate,
                        timeZone: best.timeZone,
                        durationSeconds: best.durationSeconds,
                        activeEnergyKcal: best.activeEnergyKcal,
                        averageHeartrate: best.stats?.heartRate?.avg,
                        maxHeartrate: best.stats?.heartRate?.max,
                        effortScore: best.effortScore ?? best.estimatedEffortScore
                    )
                    if let data = try? encoder.encode(matched) {
                        rows.append((w.id, best.id, "strength", String(decoding: data, as: UTF8.self)))
                    }
                }
            }
        }

        try await db.replaceWorkoutMatches(rows)
    }

    // MARK: - Shoes & Content-Addressed Photos

    func loadShoes() async throws -> [Shoe] {
        let records = try await db.listShoeRecords()
        let runs = try await loadRuns(limit: 5000).runs
        let tz = TimeZone(identifier: try await loadSettings().schedule.timezone) ?? .current
        return ShoeStatsCalculator.recompute(shoes: records.map { $0.toShoe() }, runs: runs, timeZone: tz)
    }

    func createShoe(_ draft: ShoeDraft) async throws -> [Shoe] {
        let nowIso = LocalDatabase.isoNow()
        let id = UUID().uuidString.lowercased()
        let existing = try await db.listShoeRecords()
        let frontSort = (existing.filter { !$0.retired }.map(\.sortOrder).min() ?? 0) - 1

        var imageHash: String?
        var imageUpdatedAt: String?
        if let dataURL = draft.imageDataUrl, let jpeg = Self.decodeDataURL(dataURL) {
            imageHash = try await db.saveBlob(jpeg)
            imageUpdatedAt = nowIso
        }

        let record = SyncShoeRecord(
            id: id,
            name: (draft.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
            brand: draft.brand?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            initialDistanceMeters: max(0, draft.initialDistanceMeters ?? 0),
            maxDistanceMeters: draft.maxDistanceMeters,
            isDefault: false,
            retired: draft.retired ?? false,
            retiredAt: draft.retired == true ? nowIso : nil,
            hasImage: imageHash != nil,
            imageUpdatedAt: imageUpdatedAt,
            imageHash: imageHash,
            notes: draft.notes?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            accentColor: draft.accentColor?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            curationPending: nil,
            sortOrder: frontSort,
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveShoeRecord(record, markDirty: true)
        notifyMutated()
        return try await loadShoes()
    }

    func updateShoe(id: String, _ draft: ShoeDraft) async throws -> [Shoe] {
        guard var record = try await db.shoeRecord(id: id) else {
            throw APIError.server(status: 404, message: String(localized: "Shoe not found."))
        }
        let nowIso = LocalDatabase.isoNow()
        if let name = draft.name { record.name = name.trimmingCharacters(in: .whitespacesAndNewlines) }
        if draft.clearBrand { record.brand = nil } else if let b = draft.brand { record.brand = b.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty }
        if let initDist = draft.initialDistanceMeters { record.initialDistanceMeters = max(0, initDist) }
        if draft.clearMaxDistance { record.maxDistanceMeters = nil } else if let maxD = draft.maxDistanceMeters { record.maxDistanceMeters = maxD }
        if let retired = draft.retired {
            if retired && !record.retired {
                record.retiredAt = nowIso
            } else if !retired && record.retired {
                record.retiredAt = nil
                let front = (try await db.listShoeRecords().filter { !$0.retired && $0.id != id }.map(\.sortOrder).min() ?? 0) - 1
                record.sortOrder = front
            }
            record.retired = retired
        }
        if draft.clearNotes { record.notes = nil } else if let n = draft.notes { record.notes = n.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty }
        if draft.clearAccentColor { record.accentColor = nil } else if let c = draft.accentColor { record.accentColor = c.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty }
        if draft.removeImage == true {
            record.removePhoto(at: nowIso)
        } else if let dataURL = draft.imageDataUrl, let jpeg = Self.decodeDataURL(dataURL) {
            record.imageHash = try await db.saveBlob(jpeg)
            record.hasImage = true
            record.imageUpdatedAt = nowIso
        }
        record.updatedAt = nowIso
        try await db.saveShoeRecord(record, markDirty: true)
        notifyMutated()
        return try await loadShoes()
    }

    func uploadShoeImage(id: String, imageData: Data) async throws -> [Shoe] {
        guard var record = try await db.shoeRecord(id: id) else {
            throw APIError.server(status: 404, message: String(localized: "Shoe not found."))
        }
        let nowIso = LocalDatabase.isoNow()
        record.imageHash = try await db.saveBlob(imageData)
        record.hasImage = true
        record.imageUpdatedAt = nowIso
        record.updatedAt = nowIso
        try await db.saveShoeRecord(record, markDirty: true)
        notifyMutated()
        return try await loadShoes()
    }

    func deleteShoeImage(id: String) async throws -> [Shoe] {
        guard var record = try await db.shoeRecord(id: id) else {
            throw APIError.server(status: 404, message: String(localized: "Shoe not found."))
        }
        let nowIso = LocalDatabase.isoNow()
        record.removePhoto(at: nowIso)
        record.updatedAt = nowIso
        try await db.saveShoeRecord(record, markDirty: true)
        notifyMutated()
        return try await loadShoes()
    }

    func shoeImageData(id: String) async throws -> Data? {
        guard let record = try await db.shoeRecord(id: id), let hash = record.imageHash else { return nil }
        return await db.readBlob(hash: hash)
    }

    func reorderShoes(_ shoeIDs: [String]) async throws -> [Shoe] {
        let records = try await db.listShoeRecords()
        let byID = Dictionary(uniqueKeysWithValues: records.map { ($0.id, $0) })
        var ordered: [String] = []
        var seen = Set<String>()
        for id in shoeIDs where byID[id] != nil && !seen.contains(id) {
            seen.insert(id)
            ordered.append(id)
        }
        for rec in records where !seen.contains(rec.id) {
            ordered.append(rec.id)
        }
        let nowIso = LocalDatabase.isoNow()
        for (idx, id) in ordered.enumerated() {
            guard var rec = byID[id], rec.sortOrder != idx else { continue }
            rec.sortOrder = idx
            rec.updatedAt = nowIso
            try await db.saveShoeRecord(rec, markDirty: true)
        }
        notifyMutated()
        return try await loadShoes()
    }

    func deleteShoe(id: String) async throws -> RunShoeResponse {
        try await db.deleteShoe(id: id, recordTombstone: true)
        notifyMutated()
        return RunShoeResponse(ok: true, shoes: try await loadShoes(), runs: try await loadRuns().runs)
    }

    func setRunShoe(runID: String, shoeID: String?) async throws -> RunShoeResponse {
        try await db.setRunShoe(runId: runID, shoeId: shoeID, markDirty: true)
        notifyMutated()
        return RunShoeResponse(ok: true, shoes: try await loadShoes(), runs: try await loadRuns().runs)
    }

    // MARK: - Run Notes & Run Corrections

    func addRunNote(runID: String, content: String) async throws -> [RunNote] {
        let nowIso = LocalDatabase.isoNow()
        let note = RunNote(
            id: UUID().uuidString.lowercased(),
            runId: runID,
            content: content.trimmingCharacters(in: .whitespacesAndNewlines),
            source: "manual",
            sessionId: nil,
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveRunNote(note, markDirty: true)
        notifyMutated()
        return try await db.listRunNotes(runId: runID)
    }

    func updateRunNote(id: String, content: String) async throws -> [RunNote] {
        guard var note = try await db.runNote(id: id) else {
            throw APIError.server(status: 404, message: String(localized: "Note not found."))
        }
        note.content = content.trimmingCharacters(in: .whitespacesAndNewlines)
        note.updatedAt = LocalDatabase.isoNow()
        try await db.saveRunNote(note, markDirty: true)
        notifyMutated()
        return try await db.listRunNotes(runId: note.runId)
    }

    func deleteRunNote(id: String) async throws -> [RunNote] {
        let runID = try await db.runNote(id: id)?.runId
        try await db.deleteRunNote(id: id, recordTombstone: true)
        notifyMutated()
        return try await db.listRunNotes(runId: runID)
    }

    func saveRunCorrection(runID: String, distanceMeters: Double, reason: String?) async throws -> (runs: [SyncedRun], reports: [WeeklyReport]) {
        let nowIso = LocalDatabase.isoNow()
        let rawRun = try await db.rawActivityRun(id: runID)
        let original = rawRun.map {
            RunCorrectionOriginal(
                name: $0.name, sportType: $0.sportType, distanceMeters: $0.distanceMeters,
                movingTimeSeconds: $0.movingTimeSeconds, elapsedTimeSeconds: $0.elapsedTimeSeconds,
                totalElevationGainMeters: $0.totalElevationGainMeters, averageSpeedMps: $0.averageSpeedMps,
                averageHeartrate: $0.averageHeartrate, maxHeartrate: $0.maxHeartrate,
                perceivedExertion: $0.perceivedExertion, description: $0.description
            )
        }
        let corr = SyncRunCorrection(
            runId: runID,
            reason: reason?.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? String(localized: "Distance corrected"),
            overrides: RunCorrectionOverrides(distanceMeters: distanceMeters),
            originalSnapshot: original,
            source: "manual",
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveRunCorrection(corr, markDirty: true)
        try await recomputeWorkoutMatches()
        notifyMutated()
        return (try await loadRuns().runs, try await loadReports())
    }

    func deleteRunCorrection(runID: String) async throws -> (runs: [SyncedRun], reports: [WeeklyReport]) {
        try await db.deleteRunCorrection(runId: runID, recordTombstone: true)
        try await recomputeWorkoutMatches()
        notifyMutated()
        return (try await loadRuns().runs, try await loadReports())
    }

    // MARK: - Courses & Races

    func loadCourses() async throws -> [MeasuredCourse] {
        try await db.listCourses()
    }

    func createCourse(_ entered: CourseDraft) async throws -> [MeasuredCourse] {
        let draft = try TrainingInputChecks.course(entered)
        let nowIso = LocalDatabase.isoNow()
        let course = MeasuredCourse(
            id: UUID().uuidString.lowercased(),
            name: draft.name,
            track: draft.track,
            distanceMeters: draft.distanceMeters,
            start: draft.start,
            end: draft.end,
            splits: draft.splits,
            notes: draft.notes.nonEmpty,
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveCourse(course, markDirty: true)
        notifyMutated()
        return try await db.listCourses()
    }

    func updateCourse(id: String, _ entered: CourseDraft) async throws -> [MeasuredCourse] {
        guard let existing = (try await db.listCourses()).first(where: { $0.id == id }) else {
            throw APIError.server(status: 404, message: String(localized: "Course not found."))
        }
        // A course doesn't turn into a track, or a track into a course.
        var draft = entered
        draft.track = existing.track
        draft = try TrainingInputChecks.course(draft)
        let nowIso = LocalDatabase.isoNow()
        let updated = MeasuredCourse(
            id: id,
            name: draft.name,
            track: existing.track,
            distanceMeters: draft.distanceMeters,
            start: draft.start,
            end: draft.end,
            splits: draft.splits,
            notes: draft.notes.nonEmpty,
            createdAt: existing.createdAt,
            updatedAt: nowIso
        )
        try await db.saveCourse(updated, markDirty: true)
        if !updated.isTrack {
            let today = DateFormatting.today(in: TimeZone(identifier: try await loadSettings().schedule.timezone) ?? .current)
            for var item in try await db.listPlannedWorkouts() where item.date >= today && item.workout.completed != true && item.workout.course?.id == id {
                item.workout.course = updated.course
                item.updatedAt = nowIso
                try await db.savePlannedWorkout(item, markDirty: true)
            }
        }
        notifyMutated()
        return try await db.listCourses()
    }

    func deleteCourse(id: String) async throws -> [MeasuredCourse] {
        try await db.deleteCourse(id: id, recordTombstone: true)
        notifyMutated()
        return try await db.listCourses()
    }

    func loadRaces() async throws -> [RaceEvent] {
        try await db.listRaces()
    }

    private func checked(_ race: RaceDraft) async throws -> RaceDraft {
        let zone = TimeZone(identifier: try await loadSettings().schedule.timezone) ?? .current
        return try TrainingInputChecks.race(race, today: DateFormatting.today(in: zone))
    }

    func createRace(_ entered: RaceDraft) async throws -> [RaceEvent] {
        let draft = try await checked(entered)
        let nowIso = LocalDatabase.isoNow()
        let race = RaceEvent(
            id: UUID().uuidString.lowercased(),
            name: draft.name,
            date: draft.date,
            distance: draft.distance,
            goalTime: draft.goalTime.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            finishTime: draft.finishTime.nonEmpty,
            finishRunId: draft.finishRunId,
            notes: draft.notes.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveRace(race, markDirty: true)
        notifyMutated()
        return try await db.listRaces()
    }

    func updateRace(id: String, _ entered: RaceDraft) async throws -> [RaceEvent] {
        guard let existing = (try await db.listRaces()).first(where: { $0.id == id }) else {
            throw APIError.server(status: 404, message: String(localized: "Race not found."))
        }
        let draft = try await checked(entered)
        let nowIso = LocalDatabase.isoNow()
        let updated = RaceEvent(
            id: id,
            name: draft.name,
            date: draft.date,
            distance: draft.distance,
            goalTime: draft.goalTime.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            finishTime: draft.finishTime.nonEmpty,
            finishRunId: draft.finishRunId,
            notes: draft.notes.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            createdAt: existing.createdAt,
            updatedAt: nowIso
        )
        try await db.saveRace(updated, markDirty: true)
        notifyMutated()
        return try await db.listRaces()
    }

    func deleteRace(id: String) async throws -> [RaceEvent] {
        try await db.deleteRace(id: id, recordTombstone: true)
        notifyMutated()
        return try await db.listRaces()
    }

    // MARK: - VDOT & Fitness

    func currentVdot() async throws -> VdotRecord? {
        guard let latest = try await db.listVdotEntries(limit: 1).first, let value = latest.value else { return nil }
        return VdotRecord(
            value: value,
            source: latest.source ?? "manual",
            detail: latest.detail ?? "",
            effortDate: latest.effortDate ?? String(latest.recordedAt.prefix(10)),
            runId: latest.runId,
            setBy: latest.setBy,
            updatedAt: latest.recordedAt
        )
    }

    func saveVdot(_ update: VdotUpdate) async throws -> VdotRecord? {
        let nowIso = LocalDatabase.isoNow()
        let entry = VdotHistoryEntry(
            id: UUID().uuidString.lowercased(),
            recordedAt: nowIso,
            setBy: "athlete",
            value: update.value,
            source: update.source ?? "manual",
            detail: update.detail ?? "",
            effortDate: update.effortDate ?? String(nowIso.prefix(10)),
            runId: update.runId
        )
        try await db.saveVdotEntry(entry, markDirty: true)
        notifyMutated()
        return try await currentVdot()
    }

    func clearVdot() async throws {
        guard try await currentVdot() != nil else { return }
        let entry = VdotHistoryEntry(
            id: UUID().uuidString.lowercased(),
            recordedAt: LocalDatabase.isoNow(),
            setBy: "athlete",
            value: nil,
            source: nil,
            detail: nil,
            effortDate: nil,
            runId: nil
        )
        try await db.saveVdotEntry(entry, markDirty: true)
        notifyMutated()
    }

    func loadFitness() async throws -> FitnessResponse {
        let settings = try await loadSettings()
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        let today = DateFormatting.today(in: tz)
        let history = try await db.listVdotEntries(limit: 100)
        let races = try await db.listRaces()
        let runs = try await loadRuns(limit: 5000).runs
        let daily = try await db.listDailyMetrics(source: settings.dataSource)
        return LocalHealthAnalytics.buildFitness(
            todayIso: today,
            vdotHistory: history,
            races: races,
            runs: runs,
            dailyMetrics: daily,
            characteristics: try await healthCharacteristics(),
            athleteMaxHR: settings.athlete.maxHeartRate,
            observedMaxHR: try await db.syncMetaString("observed_max_hr").flatMap(Double.init),
            dataSource: settings.dataSource,
            reviewDayOfWeek: settings.schedule.dayOfWeek,
            timeZone: tz
        )
    }

    // MARK: - Reminders, ICS, Tier 3 Offline Reads

    func upcomingReminders() async throws -> [UpcomingReminder] {
        let settings = try await loadSettings()
        guard settings.notifications?.workoutsEnabled != false else { return [] }
        let lead = settings.notifications?.workoutLeadMinutes ?? 30
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        let today = DateFormatting.today(in: tz)
        let end = TrainingWeekBuilder.addDays(today, 14)
        let defaults = settings.defaultWorkoutTimes ?? [:]
        let reports = try await loadReports()

        var seenDates = Set<String>()
        var reminders: [UpcomingReminder] = []
        for report in reports {
            for w in report.analysis.plan where w.date >= today && w.date <= end && !seenDates.contains(w.date) {
                seenDates.insert(w.date)
                reminders += w.dayWorkouts.compactMap { reminder(for: $0) }
            }
        }
        return reminders

        func reminder(for w: PlannedWorkout) -> UpcomingReminder? {
            let isRestWithAddon = w.workoutType == .rest && w.normalizedStrengthAddon != nil
            if w.workoutType == .rest && !isRestWithAddon { return nil }
            if isRestWithAddon && w.strengthCompleted == true { return nil }
            if !isRestWithAddon && w.completed == true { return nil }
            if w.isSettled { return nil }
            guard let hhmm = w.scheduledTime ?? defaults[Self.weekdayName(for: w.date).lowercased()],
                  let mins = Self.parseHHMM(hhmm) else { return nil }
            var fireMins = mins - lead
            var fireDate = w.date
            if fireMins < 0 {
                fireMins += 1440
                fireDate = TrainingWeekBuilder.addDays(w.date, -1)
            }
            let time = DateFormatting.clockTime(hhmm)
            var body = w.details?.nonEmpty ?? String(localized: "Scheduled at \(time)")
            if fireDate < w.date {
                // Shown the day before, when the workout would otherwise seem to be that day's.
                body = [String(localized: "Tomorrow at \(time)"), w.details?.nonEmpty].compactMap(\.self).joined(separator: " · ")
            }
            return UpcomingReminder(
                date: fireDate,
                minuteOfDay: fireMins,
                notification: .init(
                    title: w.title,
                    body: body,
                    url: "/?date=\(w.date)",
                    tag: "workout-\(w.id)",
                    category: "workout"
                )
            )
        }
    }

    func buildICS(reportID: String) async throws -> Data {
        let settings = try await loadSettings()
        let defaults = settings.defaultWorkoutTimes ?? [:]
        guard let report = (try await loadReports()).first(where: { $0.id == reportID }) else {
            throw APIError.server(status: 404, message: String(localized: "Report not found."))
        }
        var lines = [
            "BEGIN:VCALENDAR",
            "VERSION:2.0",
            "PRODID:-//SlopMiles//Training Plan//EN",
        ]
        for w in report.analysis.plan.withSecondRuns where w.workoutType != .rest || w.normalizedStrengthAddon != nil {
            let ymd = w.date.replacingOccurrences(of: "-", with: "")
            let time = (w.scheduledTime ?? defaults[Self.weekdayName(for: w.date).lowercased()] ?? "07:00").replacingOccurrences(of: ":", with: "")
            let durMin = max(15, Int(w.targetDurationMinutes.rounded()))
            lines.append("BEGIN:VEVENT")
            lines.append("UID:\(w.id)@slopmiles")
            lines.append("DTSTART:\(ymd)T\(time)00")
            lines.append("DURATION:PT\(durMin)M")
            lines.append("SUMMARY:\(w.title.replacingOccurrences(of: "\n", with: " "))")
            if let details = w.details?.nonEmpty {
                lines.append("DESCRIPTION:\(details.replacingOccurrences(of: "\n", with: "\\n"))")
            }
            lines.append("END:VEVENT")
        }
        lines.append("END:VCALENDAR")
        return Data((lines.joined(separator: "\r\n") + "\r\n").utf8)
    }

    func loadRoadmapsAndAssessments() async throws -> (roadmaps: [MacrocycleRoadmap], assessments: [RoadmapAssessment]) {
        let roadmaps = try await db.listRoadmaps()
        let assessments = try await db.listAssessments().map(\.roadmapAssessment)
        return (roadmaps, assessments)
    }

    func loadUnread() async throws -> UnreadItems {
        let reports = try await db.listWeeklyReviews().filter(\.unread).map(\.id)
        let assessments = try await db.listAssessments().filter { $0.unread == true }.map(\.id)
        return UnreadItems(reportIds: reports, assessmentIds: assessments)
    }

    /// A review or assessment that the coach on a server wrote. Older ones count as read too, like there.
    func markReportRead(id: String) async throws -> UnreadItems {
        let reviews = try await db.listWeeklyReviews()
        guard let read = reviews.first(where: { $0.id == id }) else { throw Self.notFound }
        for var review in reviews where review.unread && review.createdAt <= read.createdAt {
            review.unread = false
            try await db.saveWeeklyReview(review)
        }
        return try await loadUnread()
    }

    func markAssessmentRead(id: String) async throws -> UnreadItems {
        let assessments = try await db.listAssessments()
        guard let read = assessments.first(where: { $0.id == id }) else { throw Self.notFound }
        for var assessment in assessments where assessment.unread == true && assessment.createdAt <= read.createdAt {
            assessment.unread = false
            try await db.saveAssessment(assessment)
        }
        return try await loadUnread()
    }

    private static var notFound: APIError { .server(status: 404, message: String(localized: "Report not found.")) }

    func loadCachedCoachSessions() async throws -> [CoachChatSession] {
        try await db.listCoachChatSessions()
    }

    func loadCachedCoachMessages(sessionID: String) async throws -> [CoachChatMessage] {
        try await db.listCoachChatMessages(sessionId: sessionID)
    }

    func deleteAllData() async throws {
        try await db.eraseAllData(preserveSettings: true)
        notifyMutated()
    }

    // MARK: - Helpers

    static let defaultWorkoutTimes = [
        "monday": "07:00", "tuesday": "07:00", "wednesday": "07:00",
        "thursday": "07:00", "friday": "07:00", "saturday": "08:00", "sunday": "08:00",
    ]

    static func weekdayName(for isoDate: String) -> String {
        guard let date = DateFormatting.parseDay(isoDate) else { return "Monday" }
        let cal = Calendar(identifier: .gregorian)
        let dow = cal.component(.weekday, from: date)
        let names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
        return names[max(0, min(6, dow - 1))]
    }

    private static func parseHHMM(_ text: String) -> Int? {
        let parts = text.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2, (0..<24).contains(parts[0]), (0..<60).contains(parts[1]) else { return nil }
        return parts[0] * 60 + parts[1]
    }

    private static func decodeDataURL(_ dataURL: String) -> Data? {
        guard let comma = dataURL.firstIndex(of: ",") else { return nil }
        return Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...]), options: .ignoreUnknownCharacters)
    }
}

// MARK: - Settings nobody changed yet

/// They aren't stored, so they never count as newer than what the athlete set on another device or the server.
nonisolated extension AthleteProfile {
    static var phoneDefault: AthleteProfile {
        AthleteProfile(
            name: "", goalEvent: "", runDaysPerWeek: nil, preferredLongRunDay: "",
            units: Locale.current.measurementSystem == .metric ? .km : .mi, location: "", injuriesOrConstraints: "",
            coachingPhilosophy: "", strengthDaysPerWeek: 0, strengthEquipment: "", strengthNotes: ""
        )
    }
}

nonisolated extension ScheduleConfig {
    static var phoneDefault: ScheduleConfig {
        ScheduleConfig(
            enabled: false, dayOfWeek: 0, hour: 19, minute: 0, timezone: TimeZone.current.identifier,
            lookbackDays: 7, assessmentLookbackDays: 84
        )
    }
}

nonisolated extension PushNotificationConfig {
    static var phoneDefault: PushNotificationConfig {
        PushNotificationConfig(
            workoutsEnabled: true, workoutLeadMinutes: 30, weeklyReviewsEnabled: true, assessmentsEnabled: true, chatRepliesEnabled: true
        )
    }
}
