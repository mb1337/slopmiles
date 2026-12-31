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
        let defaultUnits: UnitPreference = Locale.current.measurementSystem == .metric ? .km : .mi
        let athlete = synced.athlete?.value ?? AthleteProfile(
            name: "",
            goalEvent: "",
            runDaysPerWeek: nil,
            preferredLongRunDay: "",
            units: defaultUnits,
            location: "",
            injuriesOrConstraints: "",
            coachingPhilosophy: "",
            strengthDaysPerWeek: 0,
            strengthEquipment: "",
            strengthNotes: ""
        )
        let schedule = synced.schedule?.value ?? ScheduleConfig(
            enabled: false,
            dayOfWeek: 0,
            hour: 19,
            minute: 0,
            timezone: TimeZone.current.identifier,
            lookbackDays: 7,
            assessmentLookbackDays: 84
        )
        let defaultTimes = synced.defaultWorkoutTimes?.value ?? [
            "monday": "07:00", "tuesday": "07:00", "wednesday": "07:00",
            "thursday": "07:00", "friday": "07:00", "saturday": "08:00", "sunday": "08:00",
        ]
        let notifications = synced.notifications?.value ?? PushNotificationConfig(
            workoutsEnabled: true,
            workoutLeadMinutes: 30,
            weeklyReviewsEnabled: true,
            assessmentsEnabled: true,
            chatRepliesEnabled: true
        )
        let themeColor = synced.themeColor?.value ?? .tangerine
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
            current.athlete = athlete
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

    func setTimeZone(_ identifier: String, isServerConnected: Bool = false) async throws -> AppSettings {
        var current = try await loadSettings(isServerConnected: isServerConnected)
        if current.schedule.timezone != identifier {
            current.schedule.timezone = identifier
            try await db.saveSetting("schedule", value: current.schedule, updatedAt: LocalDatabase.isoNow(), markDirty: true)
            notifyMutated()
        }
        return try await loadSettings(isServerConnected: isServerConnected)
    }

    func updatePushConfig(_ patch: PushConfigPatch, isServerConnected: Bool = false) async throws -> AppSettings {
        var cfg = try await loadSettings(isServerConnected: isServerConnected).notifications ?? PushNotificationConfig(
            workoutsEnabled: true, workoutLeadMinutes: 30, weeklyReviewsEnabled: true, assessmentsEnabled: true, chatRepliesEnabled: true
        )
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
            var w = item.workout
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
        var standaloneByWeek: [String: [SyncPlannedWorkout]] = [:]
        let reviewIDs = Set(reviews.map(\.id))

        for item in plannedItems {
            if let rid = item.reportId, reviewIDs.contains(rid) {
                groupedByReport[rid, default: []].append(hydrate(item))
            } else {
                let ws = TrainingWeekBuilder.weekStart(for: item.date, weekStartDow: weekStartDow)
                standaloneByWeek[ws, default: []].append(item)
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
        for (weekStart, items) in standaloneByWeek {
            let plan = items.map(hydrate).sorted { $0.date < $1.date }
            guard !plan.isEmpty else { continue }
            let createdAt = items.map(\.createdAt).min() ?? LocalDatabase.isoNow()
            let weekEnd = TrainingWeekBuilder.addDays(weekStart, 6)
            reports.append(WeeklyReport(
                id: "manual-\(weekStart)",
                createdAt: createdAt,
                amendedAt: nil,
                weekStartDate: TrainingWeekBuilder.addDays(weekStart, -7),
                weekEndDate: TrainingWeekBuilder.addDays(weekStart, -1),
                planStartDate: min(weekStart, plan.first!.date),
                planEndDate: max(weekEnd, plan.last!.date),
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

    /// Hand-planning edits directly mutate first-class `planned_workouts` rows.
    func changePlanDays(_ changes: [PlanDayChange]) async throws -> [WeeklyReport] {
        let settings = try await loadSettings()
        let dataSource = settings.dataSource
        let tz = TimeZone(identifier: settings.schedule.timezone) ?? .current
        let today = DateFormatting.today(in: tz)
        let defaultTimes = settings.defaultWorkoutTimes ?? [:]
        let courses = try await db.listCourses()
        let courseByID = Dictionary(uniqueKeysWithValues: courses.map { ($0.id, $0) })

        let existingItems = try await db.listPlannedWorkouts(dataSource: dataSource)
        var byDate: [String: SyncPlannedWorkout] = [:]
        for item in existingItems {
            byDate[item.date] = item
        }

        let changedDates = Set(changes.map(\.date))
        let nowIso = LocalDatabase.isoNow()

        for change in changes {
            let date = change.date
            guard date >= today else {
                throw APIError.server(status: 400, message: String(localized: "Past days can't be changed."))
            }

            if change.clears {
                if let existing = byDate[date] {
                    try await db.deletePlannedWorkout(id: existing.id, deletedAt: nowIso, recordTombstone: true)
                    byDate.removeValue(forKey: date)
                }
                continue
            }

            if let sourceDate = change.from {
                guard let sourceItem = existingItems.first(where: { $0.date == sourceDate }) else {
                    if let existing = byDate[date] {
                        try await db.deletePlannedWorkout(id: existing.id, deletedAt: nowIso, recordTombstone: true)
                        byDate.removeValue(forKey: date)
                    }
                    continue
                }
                let isMove = changedDates.contains(sourceDate)
                var movedWorkout = sourceItem.workout
                movedWorkout.date = date
                movedWorkout.dayOfWeek = Self.weekdayName(for: date)
                if !isMove {
                    // Copy gets a brand-new ID and strips completion & notes.
                    movedWorkout.id = UUID().uuidString.lowercased()
                    movedWorkout.completed = nil
                    movedWorkout.completionSource = nil
                    movedWorkout.matchedRun = nil
                    movedWorkout.matchedRuns = nil
                    movedWorkout.strengthCompleted = nil
                    movedWorkout.strengthCompletionSource = nil
                    movedWorkout.matchedStrength = nil
                    movedWorkout.athleteNotes = nil
                }
                if let existing = byDate[date], existing.id != movedWorkout.id {
                    try await db.deletePlannedWorkout(id: existing.id, deletedAt: nowIso, recordTombstone: true)
                }
                let nextItem = SyncPlannedWorkout(
                    id: movedWorkout.id,
                    date: date,
                    reportId: isMove ? sourceItem.reportId : nil,
                    dataSource: dataSource,
                    origin: isMove ? sourceItem.origin : "manual",
                    workout: movedWorkout,
                    createdAt: isMove ? sourceItem.createdAt : nowIso,
                    updatedAt: nowIso
                )
                try await db.savePlannedWorkout(nextItem, markDirty: true)
                byDate[date] = nextItem
                continue
            }

            // Adding / replacing workout and/or strength on `date`
            var baseItem = byDate[date]
            var currentWorkout = baseItem?.workout

            switch change.workout {
            case .keep:
                break
            case .remove:
                if let cur = currentWorkout, let addon = cur.normalizedStrengthAddon {
                    // Keep standalone strength if only the run was removed.
                    currentWorkout = PlannedWorkout(
                        id: cur.id, dayOfWeek: Self.weekdayName(for: date), date: date,
                        scheduledTime: cur.scheduledTime, scheduledTimeCustomized: cur.scheduledTimeCustomized,
                        title: addon, workoutType: .strength, targetDistanceKm: 0, targetDurationMinutes: 30,
                        strengthStructure: cur.strengthStructure, athleteNotes: cur.athleteNotes
                    )
                } else {
                    currentWorkout = nil
                }
            case .set(let template):
                let keepExisting = (change.editing != nil && currentWorkout?.id == change.editing)
                let newID = keepExisting ? currentWorkout!.id : UUID().uuidString.lowercased()
                let course = template.courseId.flatMap { courseByID[$0]?.course }
                let weekdayKey = Self.weekdayName(for: date).lowercased()
                let scheduled = keepExisting ? currentWorkout?.scheduledTime : defaultTimes[weekdayKey]
                let workout = PlannedWorkout(
                    id: newID,
                    dayOfWeek: Self.weekdayName(for: date),
                    date: date,
                    scheduledTime: scheduled,
                    scheduledTimeCustomized: keepExisting ? currentWorkout?.scheduledTimeCustomized : nil,
                    title: template.title,
                    workoutType: template.workoutType,
                    targetDistanceKm: template.targetDistanceKm ?? 0,
                    targetDurationMinutes: template.targetDurationMinutes ?? 0,
                    targetPaceDescription: template.targetPaceDescription,
                    targetHrZone: template.targetHrZone,
                    details: nil,
                    structure: template.structure,
                    treadmill: template.treadmill,
                    track: template.track,
                    course: course,
                    strengthAddon: template.workoutType == .strength ? nil : currentWorkout?.normalizedStrengthAddon,
                    strengthStructure: template.workoutType == .strength ? template.strengthStructure : currentWorkout?.strengthStructure,
                    rationale: nil,
                    completed: keepExisting ? currentWorkout?.completed : nil,
                    completionSource: keepExisting ? currentWorkout?.completionSource : nil,
                    matchedRun: keepExisting ? currentWorkout?.matchedRun : nil,
                    matchedRuns: keepExisting ? currentWorkout?.matchedRuns : nil,
                    strengthCompleted: keepExisting ? currentWorkout?.strengthCompleted : nil,
                    strengthCompletionSource: keepExisting ? currentWorkout?.strengthCompletionSource : nil,
                    matchedStrength: keepExisting ? currentWorkout?.matchedStrength : nil,
                    athleteNotes: keepExisting ? currentWorkout?.athleteNotes : nil
                )
                currentWorkout = workout
            }

            switch change.strength {
            case .keep:
                break
            case .remove:
                if var cur = currentWorkout {
                    if cur.workoutType == .strength {
                        currentWorkout = nil
                    } else {
                        cur.strengthAddon = nil
                        cur.strengthStructure = nil
                        cur.strengthCompleted = nil
                        cur.strengthCompletionSource = nil
                        cur.matchedStrength = nil
                        currentWorkout = cur
                    }
                }
            case .set(let template):
                if var cur = currentWorkout, cur.workoutType != .strength {
                    cur.strengthAddon = template.title
                    cur.strengthStructure = template.strengthStructure
                    currentWorkout = cur
                } else {
                    let weekdayKey = Self.weekdayName(for: date).lowercased()
                    currentWorkout = PlannedWorkout(
                        id: currentWorkout?.id ?? UUID().uuidString.lowercased(),
                        dayOfWeek: Self.weekdayName(for: date),
                        date: date,
                        scheduledTime: currentWorkout?.scheduledTime ?? defaultTimes[weekdayKey],
                        scheduledTimeCustomized: currentWorkout?.scheduledTimeCustomized,
                        title: template.title,
                        workoutType: .strength,
                        targetDistanceKm: 0,
                        targetDurationMinutes: template.targetDurationMinutes ?? 30,
                        details: nil,
                        strengthStructure: template.strengthStructure,
                        athleteNotes: currentWorkout?.athleteNotes
                    )
                }
            }

            if let finalWorkout = currentWorkout {
                if let prev = baseItem, prev.id != finalWorkout.id {
                    try await db.deletePlannedWorkout(id: prev.id, deletedAt: nowIso, recordTombstone: true)
                }
                let saved = SyncPlannedWorkout(
                    id: finalWorkout.id,
                    date: date,
                    reportId: baseItem?.reportId,
                    dataSource: dataSource,
                    origin: baseItem?.origin ?? "manual",
                    workout: finalWorkout,
                    createdAt: baseItem?.createdAt ?? nowIso,
                    updatedAt: nowIso
                )
                try await db.savePlannedWorkout(saved, markDirty: true)
                byDate[date] = saved
            } else if let prev = baseItem {
                try await db.deletePlannedWorkout(id: prev.id, deletedAt: nowIso, recordTombstone: true)
                byDate.removeValue(forKey: date)
            }
        }

        try await recomputeWorkoutMatches()
        notifyMutated()
        return try await loadReports()
    }

    func updateWorkout(reportID: String, workoutID: String, patch: APIClient.WorkoutPatch) async throws -> WeeklyReport {
        guard var item = try await db.plannedWorkout(id: workoutID) else {
            throw APIError.server(status: 404, message: String(localized: "Workout not found."))
        }
        var w = item.workout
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
                w.scheduledTime = defaults[Self.weekdayName(for: w.date).lowercased()]
                w.scheduledTimeCustomized = nil
            }
        }
        item.workout = w
        item.updatedAt = LocalDatabase.isoNow()
        try await db.savePlannedWorkout(item, markDirty: true)
        notifyMutated()
        let reports = try await loadReports()
        if let found = reports.first(where: { $0.id == reportID || $0.analysis.plan.contains(where: { $0.id == workoutID }) }) {
            return found
        }
        throw APIError.server(status: 404, message: String(localized: "Report not found."))
    }

    func deleteReport(id: String) async throws {
        let nowIso = LocalDatabase.isoNow()
        let items = try await db.listPlannedWorkouts()
        if id.hasPrefix("manual-") {
            let weekStart = String(id.dropFirst("manual-".count))
            let weekEnd = TrainingWeekBuilder.addDays(weekStart, 6)
            for item in items where item.reportId == nil && item.date >= weekStart && item.date <= weekEnd {
                try await db.deletePlannedWorkout(id: item.id, deletedAt: nowIso, recordTombstone: true)
            }
        } else {
            for item in items where item.reportId == id {
                try await db.deletePlannedWorkout(id: item.id, deletedAt: nowIso, recordTombstone: true)
            }
            try await db.deleteWeeklyReview(id: id)
        }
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
        if let chars = request.characteristics, let data = try? JSONEncoder().encode(chars) {
            try await db.setSyncMetaString("health_characteristics_json", String(decoding: data, as: UTF8.self))
        }
        if let dev = request.device {
            let label = [dev.name, dev.model].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.joined(separator: " · ")
            if !label.isEmpty { try await db.setSyncMetaString("health_device_label", label) }
        }

        var deletedCount = 0
        if let deleted = request.deletedWorkoutIds, !deleted.isEmpty {
            try await db.deleteActivities(ids: deleted, source: "apple_health")
            deletedCount = deleted.count
        }

        var daysUpserted = 0
        if let days = request.dailyMetrics, !days.isEmpty {
            try await db.upsertDailyMetrics(days, source: "apple_health", markDirty: markTelemetryDirty)
            daysUpserted = days.count
        }

        let existingRuns = try await db.listRawActivityRuns(source: "apple_health")
        let allDaily = try await db.listDailyMetrics(source: "apple_health")
        let chars: HealthCharacteristicsUpload? = (try await db.syncMetaString("health_characteristics_json"))?
            .data(using: .utf8)
            .flatMap { try? JSONDecoder().decode(HealthCharacteristicsUpload.self, from: $0) }
        let hrProfile = LocalHealthAnalytics.HRProfile.build(runs: existingRuns, dailyMetrics: allDaily, characteristics: chars)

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
            if let series = upload.series {
                try await db.saveActivitySeries(activityId: upload.id, series: series)
            }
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
        var runsByDay = Dictionary(grouping: eligibleRuns) { $0.localDay(in: tz) }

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
        var usedRunIDs = Set<String>()

        for item in planned {
            let w = item.workout
            // Match runs on running workout days
            if w.workoutType.isRun {
                let dayRuns = (runsByDay[w.date] ?? []).filter { !usedRunIDs.contains($0.id) }.sorted { $0.startDate < $1.startDate }
                for run in dayRuns {
                    usedRunIDs.insert(run.id)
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
                        rows.append((w.id, run.id, "run", String(decoding: data, as: UTF8.self)))
                    }
                }
            }
            // Match longest eligible strength workout on standalone strength or strengthAddon days
            if w.workoutType == .strength || w.normalizedStrengthAddon != nil {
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
            record.hasImage = false
            record.imageHash = nil
            record.imageUpdatedAt = nil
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
        record.hasImage = false
        record.imageHash = nil
        record.imageUpdatedAt = nil
        record.updatedAt = LocalDatabase.isoNow()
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
        guard var note = (try await db.listRunNotes()).first(where: { $0.id == id }) else {
            throw APIError.server(status: 404, message: String(localized: "Note not found."))
        }
        note.content = content.trimmingCharacters(in: .whitespacesAndNewlines)
        note.updatedAt = LocalDatabase.isoNow()
        try await db.saveRunNote(note, markDirty: true)
        notifyMutated()
        return try await db.listRunNotes(runId: note.runId)
    }

    func deleteRunNote(id: String) async throws -> [RunNote] {
        let runID = (try await db.listRunNotes()).first(where: { $0.id == id })?.runId
        try await db.deleteRunNote(id: id, recordTombstone: true)
        notifyMutated()
        return try await db.listRunNotes(runId: runID)
    }

    func saveRunCorrection(runID: String, distanceMeters: Double, reason: String?) async throws -> (runs: [SyncedRun], reports: [WeeklyReport]) {
        let nowIso = LocalDatabase.isoNow()
        let rawRun = try await db.listRawActivityRuns().first(where: { $0.id == runID })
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

    func createCourse(_ draft: CourseDraft) async throws -> [MeasuredCourse] {
        let nowIso = LocalDatabase.isoNow()
        let course = MeasuredCourse(
            id: UUID().uuidString.lowercased(),
            name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
            track: draft.track == true ? true : nil,
            distanceMeters: draft.track == true ? 400 : draft.distanceMeters,
            start: draft.start,
            end: draft.track == true ? draft.start : draft.end,
            splits: draft.splits,
            notes: draft.notes.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveCourse(course, markDirty: true)
        notifyMutated()
        return try await db.listCourses()
    }

    func updateCourse(id: String, _ draft: CourseDraft) async throws -> [MeasuredCourse] {
        guard let existing = (try await db.listCourses()).first(where: { $0.id == id }) else {
            throw APIError.server(status: 404, message: String(localized: "Course not found."))
        }
        let nowIso = LocalDatabase.isoNow()
        let updated = MeasuredCourse(
            id: id,
            name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
            track: existing.track,
            distanceMeters: existing.isTrack ? 400 : draft.distanceMeters,
            start: draft.start,
            end: existing.isTrack ? draft.start : draft.end,
            splits: draft.splits,
            notes: draft.notes.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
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

    func createRace(_ draft: RaceDraft) async throws -> [RaceEvent] {
        let nowIso = LocalDatabase.isoNow()
        let finish = draft.finishTime.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let race = RaceEvent(
            id: UUID().uuidString.lowercased(),
            name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
            date: draft.date,
            distance: draft.distance.trimmingCharacters(in: .whitespacesAndNewlines),
            goalTime: draft.goalTime.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            finishTime: finish,
            finishRunId: finish != nil ? draft.finishRunId : nil,
            notes: draft.notes.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            createdAt: nowIso,
            updatedAt: nowIso
        )
        try await db.saveRace(race, markDirty: true)
        notifyMutated()
        return try await db.listRaces()
    }

    func updateRace(id: String, _ draft: RaceDraft) async throws -> [RaceEvent] {
        guard let existing = (try await db.listRaces()).first(where: { $0.id == id }) else {
            throw APIError.server(status: 404, message: String(localized: "Race not found."))
        }
        let nowIso = LocalDatabase.isoNow()
        let finish = draft.finishTime.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
        let updated = RaceEvent(
            id: id,
            name: draft.name.trimmingCharacters(in: .whitespacesAndNewlines),
            date: draft.date,
            distance: draft.distance.trimmingCharacters(in: .whitespacesAndNewlines),
            goalTime: draft.goalTime.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty,
            finishTime: finish,
            finishRunId: finish != nil ? draft.finishRunId : nil,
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
        let chars: HealthCharacteristicsUpload? = (try await db.syncMetaString("health_characteristics_json"))?
            .data(using: .utf8)
            .flatMap { try? JSONDecoder().decode(HealthCharacteristicsUpload.self, from: $0) }
        return LocalHealthAnalytics.buildFitness(
            todayIso: today,
            vdotHistory: history,
            races: races,
            runs: runs,
            dailyMetrics: daily,
            characteristics: chars,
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
                let isRestWithAddon = w.workoutType == .rest && w.normalizedStrengthAddon != nil
                if w.workoutType == .rest && !isRestWithAddon { continue }
                if isRestWithAddon && w.strengthCompleted == true { continue }
                if !isRestWithAddon && w.completed == true { continue }
                guard let hhmm = w.scheduledTime ?? defaults[Self.weekdayName(for: w.date).lowercased()],
                      let mins = Self.parseHHMM(hhmm) else { continue }
                var fireMins = mins - lead
                var fireDate = w.date
                if fireMins < 0 {
                    fireMins += 1440
                    fireDate = TrainingWeekBuilder.addDays(w.date, -1)
                }
                reminders.append(UpcomingReminder(
                    date: fireDate,
                    minuteOfDay: fireMins,
                    notification: .init(
                        title: w.title,
                        body: w.details?.nonEmpty ?? String(localized: "Scheduled at \(DateFormatting.clockTime(hhmm))"),
                        url: "slopmiles://training?date=\(w.date)",
                        tag: "workout-\(w.id)",
                        category: "workout"
                    )
                ))
            }
        }
        return reminders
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
        for w in report.analysis.plan where w.workoutType != .rest || w.normalizedStrengthAddon != nil {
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

    private static func weekdayName(for isoDate: String) -> String {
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
