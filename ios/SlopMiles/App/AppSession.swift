import AppIntents
import Foundation
import Observation
import UIKit

/// Everything the signed-in app shows, loaded from one SlopMiles server.
@Observable
final class AppSession {
    let client: APIClient
    @ObservationIgnored private let onAuthLost: () -> Void

    private(set) var settings: AppSettings?
    private(set) var reports: [WeeklyReport] = []
    private(set) var runs: [SyncedRun] = []
    /// Strength workouts started by themselves, which are on no plan.
    private(set) var adHocStrength: [AdHocStrength] = []
    private(set) var races: [RaceEvent] = []
    /// The athlete's tracks and measured courses. Nil until loaded, and from servers without them.
    private(set) var courses: [MeasuredCourse]?
    private(set) var shoes: [Shoe] = [] {
        didSet {
            followPendingCuration()
            // Siri recognizes the shoe names it was last given.
            if shoes.map(\.spokenKey) != oldValue.map(\.spokenKey) { SlopMilesShortcuts.updateAppShortcutParameters() }
            if shoes != oldValue { updateWatch() }
        }
    }
    /// Until then the watch keeps the shoes it has.
    @ObservationIgnored private var hasLoadedShoes = false
    @ObservationIgnored private var curationRefresh: Task<Void, Never>?
    private(set) var roadmaps: [MacrocycleRoadmap] = []
    private(set) var roadmapAssessments: [RoadmapAssessment] = []
    /// What the coach wrote that hasn't been seen, for the dots on Training and Roadmap.
    private(set) var unread = UnreadItems()
    private(set) var lastRunSync: String?
    private(set) var isSyncingRuns = false
    /// Why the last run sync failed, until one succeeds (Apple Health uploads keep their own `lastError`).
    private(set) var lastSyncError: String?
    /// `refreshAll` is running.
    var isRefreshing: Bool { refreshCount > 0 }
    private var refreshCount = 0

    private(set) var hasLoadedReports = false
    private(set) var hasLoadedRuns = false
    private(set) var hasLoadedRoadmaps = false
    private(set) var hasLoadedRaces = false
    /// Plans, runs and races grouped into training weeks, newest first (cached on input changes).
    private(set) var trainingWeeks: [TrainingWeek] = []

    /// A weekly review or plan amendment is being generated on the server.
    private(set) var generationJob: ActiveGenerationJob?
    /// When a scheduled weekly review that hit the coach's usage limit will run again.
    private(set) var usageLimitRetryAt: String?
    /// A review or Initial Assessment request is being sent (before the server reports it as a job).
    private(set) var isStartingReview = false
    /// Why the last review or Initial Assessment the app started failed, shown where it can be run again.
    private(set) var reviewError: String?
    /// Why the coach's last plan update (amendment) failed, until it's dismissed or one succeeds.
    var amendmentError: String?
    /// The last failure to load plans (shown when there's nothing cached to display).
    private(set) var loadError: String?
    /// The last failure to load roadmaps (shown when there's nothing cached to display).
    private(set) var roadmapsLoadError: String?
    /// The last failure to load races, until a load or a saved change brings the current list.
    private(set) var racesLoadError: String?
    /// VDOT history, predicted times and training trends, for the Races tab and the Fitness widget.
    private(set) var fitness: FitnessResponse?
    /// Numbers fitness requests in the order they start, so a slow older one never replaces a newer one.
    @ObservationIgnored private var fitnessRequests = 0
    @ObservationIgnored private var loadedFitnessRequest = 0
    private(set) var fitnessLoadError: String?
    @ObservationIgnored private var remindersUpdate: Task<Void, Never>?
    @ObservationIgnored private var watchBatchDepth = 0
    @ObservationIgnored private var watchUpdatePending = false
    /// Why training on this phone couldn't be read, without a server.
    var localProblem: String?
    /// Set when the server's API version stopped matching this build.
    var compatibilityError: String?

    /// Where the Training tab should jump next, from a tapped notification.
    enum TrainingFocus: Equatable {
        case day(String)
        case latestReview
    }

    var trainingFocus: TrainingFocus?
    /// The assessment the Roadmap tab should show next, from a tapped notification.
    var roadmapFocusAssessmentID: String?
    /// Opens Settings → Notifications, from a tapped test notification.
    var showNotificationSettings = false
    /// Opens Settings → Profile at Shoe Rotation, from the Training tab's Shoes button.
    var showShoeSettings = false

    @ObservationIgnored private var generationWatcher: Task<Void, Never>?

    /// The athlete's own workouts, to start any day.
    let library: WorkoutLibrary
    let localStore: LocalTrainingStore
    let sync: SyncCoordinator
    let coach: CoachStore
    /// Apple Health uploads from this phone.
    let health: HealthSyncController
    /// Upcoming runs in Apple Watch's Workout app.
    let watch: WatchWorkoutController
    /// The SlopMiles app on Apple Watch.
    private let watchLink: WatchLink
    /// Authenticated shoe photo cache.
    let shoeImages = ShoeImageStore()
    /// Push notifications for this server.
    let push: PushStore
    /// The models each AI CLI on the server offers.
    @ObservationIgnored private(set) lazy var providerModels = ProviderModelStore { [weak self] provider in
        guard let self else { throw CancellationError() }
        return try await call { try await $0.providerModels(provider) }
    }

    private var isApplyingWatchSkips = false
    private var isApplyingWatchNotes = false

    init(
        client: APIClient,
        library: WorkoutLibrary? = nil,
        localStore: LocalTrainingStore = .shared,
        sync: SyncCoordinator = .shared,
        health: HealthSyncController? = nil,
        watch: WatchWorkoutController? = nil,
        watchLink: WatchLink = .shared,
        onAuthLost: @escaping () -> Void
    ) {
        self.client = client
        self.localStore = localStore
        self.sync = sync
        self.onAuthLost = onAuthLost
        self.library = library ?? WorkoutLibrary(db: localStore.db)
        self.coach = CoachStore()
        self.health = health ?? HealthSyncController(serverURL: client.baseURL)
        self.watch = watch ?? WatchWorkoutController(serverURL: client.baseURL)
        self.watchLink = watchLink
        self.push = PushStore(serverURL: client.baseURL)
        coach.session = self
        self.health.session = self
        push.session = self
        self.library.onChange = { [weak self] in self?.updateWatch() }
        watchLink.onSkip = { [weak self] in Task { await self?.applyWatchSkips() } }
        watchLink.onNote = { [weak self] in Task { await self?.applyWatchNotes() } }
        self.sync.onDidApplyRemoteChanges = { [weak self] in
            await self?.reloadFromLocalStore()
        }
    }

    /// No server: training is kept in local SQLite and synced via iCloud CloudKit.
    var isLocal: Bool { client.localStore != nil }

    /// Whether an AI coach writes plans and reviews. Servers from before it could be turned off have one.
    var hasCoach: Bool {
        !isLocal && (settings?.coachEnabled ?? UserDefaults.standard.object(forKey: Self.hasCoachKey) as? Bool ?? true)
    }

    /// The plan can be changed by hand, which older servers can't.
    var canEditPlan: Bool { isLocal || settings?.coachEnabled != nil }

    /// Where runs come from on the server ("Apple Health" or "Demo").
    var dataSourceLabel: String { DataSources.label(settings?.dataSource) }

    /// Runs reach the plan by themselves. If not, they're checked off by hand. Mirrors `receivesRuns` in
    /// shared/dataSources.ts.
    var receivesRuns: Bool {
        switch settings?.dataSource {
        case "apple_health": settings?.appleHealth?.hasData == true
        case "garmin": settings?.garmin?.connected == true || settings?.garmin?.hasData == true
        default: true
        }
    }

    /// This phone uploads Apple Health and the server uses it.
    var usesAppleHealth: Bool { health.isEnabled && settings?.dataSource == "apple_health" }

    /// The last sync or plan load failed, or Apple Health couldn't upload: Training shows its sync warning.
    var hasSyncProblem: Bool { loadError != nil || health.lastError != nil || lastSyncError != nil }

    var isSyncing: Bool { isSyncingRuns || health.isSyncing }

    /// When runs last reached the server.
    var lastSyncDate: Date? {
        usesAppleHealth ? health.lastSyncedAt : lastRunSync.flatMap(DateFormatting.parseTimestamp)
    }

    /// The schedule's time zone, which the server plans days in; this phone's until settings load.
    var timeZone: TimeZone {
        settings.flatMap { TimeZone(identifier: $0.schedule.timezone) } ?? .current
    }

    /// Today's `YYYY-MM-DD` in the server's time zone.
    var today: String { DateFormatting.today(in: timeZone) }

    var units: UnitFormatter { UnitFormatter(units: settings?.athlete.units ?? .mi) }
    /// The server's theme color, or the last one seen while settings load.
    var theme: ThemeColorID {
        settings?.themeColor
            ?? UserDefaults.standard.string(forKey: Self.themeColorKey).flatMap(ThemeColorID.init(rawValue:))
            ?? .standard
    }

    static let themeColorKey = "themeColor"
    static let appearanceKey = "appearance"
    /// Which tabs to open with, until settings load.
    private static let hasCoachKey = "serverHasCoach"

    func stop(keepHealthBackgroundDelivery: Bool = false) {
        stopWatchingGeneration()
        remindersUpdate?.cancel()
        remindersUpdate = nil
        watchUpdatePending = false
        health.stop(keepBackgroundDelivery: keepHealthBackgroundDelivery)
        watch.stop()
        WatchStarter.shared.cancel()
        // This server's runs, tracks and shoes shouldn't stay in the watch app either.
        watchLink.send(RunPlanBook(
            units: units.units, plans: [], tracks: [], shoes: [], accent: SlopTheme.widgetColors(theme).accentDark,
            theme: theme
        ))
        library.onChange = nil
        shoeImages.removeAll()
        curationRefresh?.cancel()
        curationRefresh = nil
    }

    private func rebuildTrainingWeeks(syncWatch: Bool = true) {
        trainingWeeks = TrainingWeekBuilder.build(
            reports: reports,
            runs: runs,
            races: races,
            today: today,
            reviewDayOfWeek: settings?.schedule.dayOfWeek ?? 0,
            dataSource: settings?.dataSource,
            timeZone: timeZone,
            strength: adHocStrength,
            // Weeks to plan by hand have to be there before anything is on them.
            showsNextWeek: canEditPlan && !hasCoach
        )
        publishWidgetSnapshot()
        if syncWatch { updateWatch() }
        updateReminders()
    }

    /// Hands the current and next week to the widget once plans, runs and settings have all
    /// loaded, so a half-loaded launch (or an offline one) never blanks out the widget.
    private func publishWidgetSnapshot() {
        guard let settings, hasLoadedReports, hasLoadedRuns, loadError == nil else { return }
        WidgetSync.publish(WidgetSnapshotBuilder.build(
            weeks: trainingWeeks,
            today: today,
            theme: settings.themeColor,
            units: units,
            defaultTimes: settings.defaultWorkoutTimes,
            timeZone: timeZone
        ))
    }

    /// Checks whether local health cache started empty (e.g. after backup restore) before starting HealthKit sync.
    func startHealth() async {
        if let store = client.localStore, (try? await store.db.takeHealthStartedEmpty()) == true {
            health.forgetProgress()
        }
        health.start()
    }

    /// Looks for damage to what's stored on this device, once a day.
    func checkStorage() async {
        let key = "lastStorageCheck"
        let last = UserDefaults.standard.object(forKey: key) as? Date
        guard last.map({ abs($0.timeIntervalSinceNow) > 86_400 }) ?? true else { return }
        // iOS ends an app that's suspended while it reads a database in the shared folder.
        let task = UIApplication.shared.beginBackgroundTask(withName: "Storage check")
        await localStore.db.checkForDamage()
        UserDefaults.standard.set(Date.now, forKey: key)
        UIApplication.shared.endBackgroundTask(task)
    }

    /// Without a server, iOS shows the reminders for the plan as it is now.
    func updateReminders() {
        guard isLocal, hasLoadedReports else { return }
        remindersUpdate?.cancel()
        remindersUpdate = Task { [client] in
            // Loading rebuilds the weeks a few times in a row.
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let reminders = try? await client.upcomingReminders() else { return }
            await LocalReminders.replace(with: reminders)
        }
    }

    /// Waits for settings (the theme and time zone); whichever of the two loads last publishes.
    private func publishFitnessSnapshot() {
        guard let settings, let fitness else { return }
        WidgetSync.publish(FitnessSnapshotBuilder.build(fitness: fitness, theme: settings.themeColor, timeZone: timeZone))
    }

    /// Coalesces multiple watch updates triggered during batch loads (`refreshAll`, `reloadFromLocalStore`,
    /// background syncs) into a single synchronous update when the batch finishes.
    private func batchWatchUpdates(_ work: () async -> Void) async {
        watchBatchDepth += 1
        await work()
        watchBatchDepth -= 1
        if watchBatchDepth == 0 { sendPendingWatchUpdate() }
    }

    /// Sends what's waiting, even while another batch still loads. That one may end with an error, or only
    /// after iOS has suspended the app.
    private func sendPendingWatchUpdate() {
        guard watchUpdatePending else { return }
        watchUpdatePending = false
        performWatchUpdate()
    }

    /// Like the widget, the watch keeps what it has until settings and plans have loaded.
    private func updateWatch() {
        guard settings != nil, hasLoadedReports, loadError == nil else { return }
        if watchBatchDepth > 0 {
            watchUpdatePending = true
            return
        }
        performWatchUpdate()
    }

    private func performWatchUpdate() {
        guard let settings, hasLoadedReports, loadError == nil else { return }
        watch.update(WatchWorkoutBuilder.schedule(
            weeks: trainingWeeks,
            today: today,
            units: settings.athlete.units,
            defaultTimes: settings.defaultWorkoutTimes
        ))
        watchLink.send(WatchLink.book(
            weeks: trainingWeeks,
            today: today,
            units: settings.athlete.units,
            defaultTimes: settings.defaultWorkoutTimes,
            courses: courses,
            shoes: hasLoadedShoes ? WatchLink.shoes(shoes, naming: shoeNaming) : nil,
            accent: SlopTheme.widgetColors(settings.themeColor).accentDark,
            theme: settings.themeColor,
            saved: library.watchPlans(courses: (courses ?? []).filter { !$0.isTrack }.map(\.course), athlete: athleteZones)
        )) { [weak self] shoe in
            try? await self?.call { try await $0.shoeImageData(id: shoe.id, version: self?.shoe(id: shoe.id)?.imageUpdatedAt) }
        }
    }

    /// Runs an API call, returning to pairing if the server says the token is no longer valid.
    func call<T>(_ operation: (APIClient) async throws -> T) async throws -> T {
        do {
            return try await operation(client)
        } catch APIError.authRequired {
            onAuthLost()
            throw APIError.authRequired
        }
    }

    // MARK: Loading

    func refreshAll(includeRunsAndReports: Bool = true) async {
        refreshCount += 1
        defer { refreshCount -= 1 }
        await batchWatchUpdates {
            if isLocal {
                await preparePhone()
                _ = await sync.syncNow()
            } else {
                // Instant offline-first hydration from local App Group SQLite before network calls complete.
                if !hasLoadedReports { await reloadFromLocalStore() }
                _ = await sync.syncNow()
            }
            await library.reloadFromDatabase()
            async let meta: Void = checkCompatibility()
            async let settings: Void = loadSettings()
            async let races: Void = loadRaces()
            async let shoes: Void = loadShoes()
            async let courses: Void = loadCourses()
            async let generation: Void = checkGeneration()
            async let roadmaps: Void = loadRoadmaps()
            async let fitness: Void = loadFitness()
            if includeRunsAndReports {
                async let reports: Void = loadReports()
                async let runs: Void = loadRunsQuietly()
                _ = await (meta, settings, reports, races, shoes, courses, generation, runs, roadmaps, fitness)
            } else {
                _ = await (meta, settings, races, shoes, courses, generation, roadmaps, fitness)
            }
            rebuildTrainingWeeks()
        }
    }

    /// Reloads UI state directly from local SQLite (used on offline startup and after iCloud/Server delta sync).
    func reloadFromLocalStore() async {
        await batchWatchUpdates {
            do {
                // Another device's settings can have another time zone.
                if isLocal { _ = try await localStore.setTimeZone(TimeZone.current.identifier) }
                let localSettings = try await localStore.loadSettings(isServerConnected: !isLocal)
                if settings == nil || isLocal { apply(localSettings) }
                let localReports = try await localStore.loadReports()
                if !localReports.isEmpty || isLocal {
                    reports = localReports
                    hasLoadedReports = true
                }
                let localRuns = try await localStore.loadRuns()
                if !localRuns.runs.isEmpty || isLocal {
                    runs = localRuns.runs
                    adHocStrength = localRuns.adHocStrength ?? []
                    hasLoadedRuns = true
                }
                let localRaces = try await localStore.loadRaces()
                if !localRaces.isEmpty || isLocal {
                    races = localRaces
                    hasLoadedRaces = true
                }
                let localShoes = try await localStore.loadShoes()
                if !localShoes.isEmpty || isLocal {
                    hasLoadedShoes = true
                    shoes = localShoes
                }
                let localCourses = try await localStore.loadCourses()
                if !localCourses.isEmpty || isLocal {
                    courses = localCourses
                }
                let localRoadmaps = try await localStore.loadRoadmapsAndAssessments()
                if !localRoadmaps.roadmaps.isEmpty || !localRoadmaps.assessments.isEmpty {
                    roadmaps = localRoadmaps.roadmaps
                    roadmapAssessments = localRoadmaps.assessments
                    hasLoadedRoadmaps = true
                }
                if let localFitness = try? await localStore.loadFitness() {
                    fitness = localFitness
                    publishFitnessSnapshot()
                }
                await library.reloadFromDatabase()
                rebuildTrainingWeeks()
            } catch {
                // Non-fatal: server refresh or local error handling will surface issues if needed.
            }
        }
        // Without waiting for a server that may not answer.
        sendPendingWatchUpdate()
    }

    /// Without a server, days follow the phone's time zone. What nobody set yet isn't saved, or this device's
    /// defaults would count as newer than what the athlete set on another one.
    private func preparePhone() async {
        do {
            guard let store = client.localStore else { return }
            if try await store.db.takeHealthStartedEmpty() { health.forgetProgress() }
            var current = try await client.settings()
            if current.schedule.timezone != TimeZone.current.identifier {
                current = try await client.setTimeZone(TimeZone.current.identifier)
            }
            if !current.onboardingCompleted {
                current = try await client.updateSettings(SettingsPatch(onboardingCompleted: true)).settings
            }
            apply(current)
            localProblem = await store.db.problem
        } catch {
            localProblem = error.localizedDescription
        }
    }

    private func loadRunsQuietly() async {
        try? await loadRuns()
    }

    func loadRoadmaps() async {
        do {
            let response = try await call { try await $0.roadmaps() }
            roadmaps = response.roadmaps
            roadmapAssessments = response.assessments ?? []
            roadmapsLoadError = nil
        } catch where error.isCancellation {
            return
        } catch {
            roadmapsLoadError = error.localizedDescription
        }
        hasLoadedRoadmaps = true
    }

    func checkCompatibility() async {
        guard !isLocal else { return }
        do {
            try APIClient.validate(try await client.meta())
            compatibilityError = nil
        } catch let error as APIError where !error.isConnectivityIssue {
            compatibilityError = error.localizedDescription
        } catch {}
    }

    func loadSettings() async {
        if let settings = try? await call({ try await $0.settings() }) {
            apply(settings)
        }
    }

    func applySettings(_ settings: AppSettings) {
        apply(settings)
    }

    /// Stores settings and caches the theme so the next launch opens in the right colors. The Home
    /// Screen icon follows the cached color, and iOS announces each change, so one the server hasn't
    /// saved yet (`isSaved` false) isn't cached.
    private func apply(_ settings: AppSettings, isSaved: Bool = true) {
        self.settings = settings
        if !isLocal { UserDefaults.standard.set(settings.coachEnabled ?? true, forKey: Self.hasCoachKey) }
        if isSaved { UserDefaults.standard.set(settings.themeColor.rawValue, forKey: Self.themeColorKey) }
        let mode = AppearancePreference(rawValue: settings.themeMode ?? "") ?? .system
        UserDefaults.standard.set(mode.rawValue, forKey: Self.appearanceKey)
        rebuildTrainingWeeks()
        publishFitnessSnapshot()
    }

    // MARK: Appearance

    /// Switches light/dark mode here and on the server, as Settings → Theme and the web header's toggle do.
    func setAppearance(_ mode: AppearancePreference) async throws {
        if settings == nil { UserDefaults.standard.set(mode.rawValue, forKey: Self.appearanceKey) }
        try await updateAppearance(
            mutate: { $0.themeMode = mode.rawValue },
            patch: .init(themeMode: mode.rawValue)
        )
    }

    func setThemeColor(_ color: ThemeColorID) async throws {
        try await updateAppearance(
            mutate: { $0.themeColor = color },
            patch: .init(themeColor: color)
        )
    }

    private func updateAppearance(mutate: (inout AppSettings) -> Void, patch: APIClient.AppearancePatch) async throws {
        let previous = settings
        if var updated = settings {
            mutate(&updated)
            apply(updated, isSaved: false)
        }
        do {
            apply(try await call { try await $0.updateAppearance(patch) })
        } catch {
            if let previous { apply(previous) }
            throw error
        }
    }

    /// Fails quietly: older servers don't have it.
    private func loadUnread() async {
        if let latest = try? await call({ try await $0.unread() }) { unread = latest }
    }

    /// Gone from the dots right away. If the request fails, the next load brings the dot back.
    func markReviewRead(_ id: String) async {
        unread.reportIds.removeAll { $0 == id }
        if let latest = try? await call({ try await $0.markReportRead(id: id) }) { unread = latest }
        await PushRegistrar.removeDelivered(tag: "slopmiles-review-\(id)")
    }

    func markAssessmentRead(_ id: String) async {
        unread.assessmentIds.removeAll { $0 == id }
        if let latest = try? await call({ try await $0.markAssessmentRead(id: id) }) { unread = latest }
        await PushRegistrar.removeDelivered(tag: "slopmiles-assessment-\(id)")
    }

    /// Also learns what's unread: everything the coach writes comes with a new or changed report.
    func loadReports() async {
        async let unread: Void = loadUnread()
        await fetchReports()
        await applyWatchSkips()
        await applyWatchNotes()
        await unread
    }

    /// Puts what was skipped on the watch in the plan.
    private func applyWatchSkips() async {
        guard !isApplyingWatchSkips, !watchLink.pendingSkips.isEmpty else { return }
        isApplyingWatchSkips = true
        defer { isApplyingWatchSkips = false }
        if !hasLoadedReports { await fetchReports() }
        guard loadError == nil else { return }
        while let skip = watchLink.pendingSkips.first {
            let report = reports.first { $0.analysis.plan.workout(id: skip.workoutID) != nil }
            if let report, let workout = report.analysis.plan.workout(id: skip.workoutID) {
                let part = skip.part == .strength && workout.workoutType == .strength ? .main : skip.part
                do {
                    try await updateWorkout(workout, in: report.id, patch: .init(skip: [part: skip.isSkipped]))
                } catch APIError.server(let status, _) where (400..<500).contains(status) {
                    // It's done meanwhile, or the server is too old to know skipping.
                } catch {
                    return // Tried again with the next load.
                }
            }
            watchLink.pendingSkips.removeFirst()
        }
    }

    /// Puts what was said on the watch with its run, or in the plan when there's no run to put it with.
    private func applyWatchNotes() async {
        guard !isApplyingWatchNotes, !watchLink.pendingNotes.isEmpty else { return }
        isApplyingWatchNotes = true
        defer { isApplyingWatchNotes = false }
        if !hasLoadedRuns { try? await loadRuns() }
        if !hasLoadedReports { await fetchReports() }
        var tried: Set<UUID> = []
        // Also those that come in meanwhile.
        while let note = watchLink.pendingNotes.first(where: { !tried.contains($0.id) }) {
            tried.insert(note.id)
            do {
                // What's there already got through the last time, and only the answer was lost.
                switch note.place(in: runs, dataSource: settings?.dataSource) {
                case .run(let id):
                    if runs.first(where: { $0.id == id })?.notes?.contains(where: { $0.content == note.text }) != true {
                        updateNotes(try await call { try await $0.addRunNote(runID: id, content: note.text) }, forRun: id)
                    }
                case .workout(let id):
                    guard loadError == nil, let report = reports.first(where: { $0.analysis.plan.workout(id: id) != nil }),
                          let workout = report.analysis.plan.workout(id: id) else { continue }
                    let earlier = workout.athleteNotes?.nonEmpty
                    if earlier?.contains(note.text) != true {
                        let notes = [earlier, note.text].compactMap(\.self).joined(separator: "\n")
                        try await updateWorkout(workout, in: report.id, patch: .init(athleteNotes: notes))
                    }
                case .later: continue
                case .nowhere: break
                }
                watchLink.pendingNotes.removeAll { $0.id == note.id }
            } catch {
                // Tried again with the next load.
            }
        }
    }

    private func fetchReports() async {
        do {
            reports = try await call { try await $0.reports() }
            loadError = nil
            hasLoadedReports = true
            rebuildTrainingWeeks()
        } catch where error.isCancellation {
            return
        } catch {
            loadError = error.localizedDescription
            hasLoadedReports = true
        }
    }

    func loadRaces() async {
        do {
            applyRaces(try await call { try await $0.races() })
        } catch where error.isCancellation {
            return
        } catch {
            racesLoadError = error.localizedDescription
        }
        hasLoadedRaces = true
    }

    /// What a zone in a workout is for the athlete now.
    var athleteZones: AthleteZones {
        let health = fitness?.health
        return AthleteZones(
            vdot: settings?.currentVdot?.value, ownMaxHeartRate: settings?.athlete.maxHeartRate,
            estimatedMaxHeartRate: health?.maxHeartRate, zones: health?.zones ?? [], areApples: health?.zonesSource == "apple_health"
        )
    }

    func loadFitness() async {
        fitnessRequests += 1
        let request = fitnessRequests
        do {
            let fitness = try await call { try await $0.fitness() }
            // An older request that finishes late is cancelled by the view that made it.
            try Task.checkCancellation()
            guard request > loadedFitnessRequest else { return }
            loadedFitnessRequest = request
            let zones = athleteZones
            self.fitness = fitness
            fitnessLoadError = nil
            // The coach can set VDOT in the background.
            if settings != nil, settings?.currentVdot != fitness.currentVdot { settings?.currentVdot = fitness.currentVdot }
            // The watch has the saved workouts with what their zones were.
            if athleteZones != zones { updateWatch() }
            publishFitnessSnapshot()
        } catch where error.isCancellation {
            return
        } catch {
            fitnessLoadError = error.localizedDescription
        }
    }

    private func applyRaces(_ races: [RaceEvent]) {
        self.races = races
        racesLoadError = nil
        hasLoadedRaces = true
        rebuildTrainingWeeks()
    }

    func loadShoes() async {
        if let shoes = try? await call({ try await $0.shoes() }) {
            let isFirst = !hasLoadedShoes
            hasLoadedShoes = true
            self.shoes = shoes
            if isFirst { updateWatch() }
        }
    }

    func loadCourses() async {
        guard let courses = try? await call({ try await $0.courses() }) else { return }
        self.courses = courses
        updateWatch()
    }

    /// An edited course also changes the workouts still to be run on it, and what the watch has.
    func saveCourse(_ draft: CourseDraft, id: String?) async throws {
        courses = try await call { client in
            if let id { try await client.updateCourse(id: id, draft) } else { try await client.createCourse(draft) }
        }
        if id != nil, draft.track != true { await loadReports() }
        updateWatch()
    }

    func deleteCourse(_ course: MeasuredCourse) async throws {
        courses = try await call { try await $0.deleteCourse(id: course.id) }
        updateWatch()
    }

    func loadRuns() async throws {
        let response = try await call { try await $0.runs() }
        runs = response.runs.sorted { $0.startDate > $1.startDate }
        adHocStrength = response.adHocStrength ?? []
        lastRunSync = response.liveSync?.fetchedAt
        hasLoadedRuns = true
        rebuildTrainingWeeks()
        // The source was switched elsewhere: without the new settings these runs would be filtered out.
        if let source = settings?.dataSource, source != response.source { await loadSettings() }
        await applyWatchNotes()
    }

    /// Uploads new Apple Health workouts (when this phone is the source) or refreshes the
    /// server's synced runs, then reloads run history and plans (a synced run can complete a
    /// planned workout).
    func syncRuns() async throws {
        isSyncingRuns = true
        defer { isSyncingRuns = false }
        if usesAppleHealth {
            try await health.sync(reason: .manual)
            // It turns itself off when another device took over; then only the server's runs are left to load.
            if health.isEnabled { return }
        }
        let live: LiveRunsResponse
        do {
            live = try await call { try await $0.syncLiveRuns() }
            lastRunSync = live.fetchedAt
            try await loadRuns()
            lastSyncError = nil
        } catch {
            if !error.isCancellation { lastSyncError = error.localizedDescription }
            throw error
        }
        await loadShoes()
        await loadReports()
        await loadFitness()
        if live.autoAmendmentStarted == true { watchGeneration() }
    }

    /// After an Apple Health upload: the server already matched runs to plans.
    func reloadAfterHealthSync(autoAmendmentStarted: Bool, sourceChanged: Bool = false) async {
        lastSyncError = nil
        await batchWatchUpdates {
            try? await loadRuns()
            async let shoes: Void = loadShoes()
            async let reports: Void = loadReports()
            async let fitness: Void = loadFitness()
            if sourceChanged {
                await loadRoadmaps()
            }
            _ = await (shoes, reports, fitness)
        }
        if autoAmendmentStarted { watchGeneration() }
    }

    /// In local mode, background HealthKit delivery must finish updating reminders and the watch
    /// before returning so iOS doesn't suspend the app with stale reminders still armed.
    func finishLocalBackgroundSync() async {
        lastSyncError = nil
        await batchWatchUpdates {
            try? await loadRuns()
            async let shoes: Void = loadShoes()
            async let reports: Void = loadReports()
            async let fitness: Void = loadFitness()
            _ = await (shoes, reports, fitness)
        }
        sendPendingWatchUpdate()
        remindersUpdate?.cancel()
        remindersUpdate = nil
        if let reminders = try? await client.upcomingReminders() {
            await LocalReminders.replace(with: reminders)
        }
        await watchLink.finishPhotos()
        if watch.isEnabled { await watch.finishUpdates() }
    }

    /// Brings the watch up to date while the app stays in the background, such as a plan the coach
    /// wrote overnight.
    func refreshWatchInBackground() async {
        await batchWatchUpdates {
            async let reports: Void = loadReports()
            async let courses: Void = loadCourses()
            async let shoes: Void = loadShoes()
            _ = await (reports, courses, shoes)
            updateWatch()
        }
        sendPendingWatchUpdate()
        await watchLink.finishPhotos()
        if watch.isEnabled { await watch.finishUpdates() }
    }

    /// After the data source changes, runs and roadmaps come from a different place.
    func reloadAfterSourceChange() async {
        lastSyncError = nil
        await batchWatchUpdates {
            try? await loadRuns()
            async let reports: Void = loadReports()
            async let roadmaps: Void = loadRoadmaps()
            async let shoes: Void = loadShoes()
            async let fitness: Void = loadFitness()
            _ = await (reports, roadmaps, shoes, fitness)
        }
    }

    // MARK: Reports & workouts

    func report(id: String?) -> WeeklyReport? {
        guard let id else { return nil }
        return reports.first { $0.id == id }
    }

    func replace(_ report: WeeklyReport, syncWatch: Bool = true) {
        if let index = reports.firstIndex(where: { $0.id == report.id }) {
            reports[index] = report
        } else {
            reports.insert(report, at: 0)
        }
        rebuildTrainingWeeks(syncWatch: syncWatch)
    }

    func updateWorkout(_ workout: PlannedWorkout, in reportID: String, patch: APIClient.WorkoutPatch) async throws {
        // Optimistic update so check-offs feel instant; wait for server confirmation before mutating Apple Watch.
        if var report = report(id: reportID),
           let index = report.analysis.plan.firstIndex(where: { $0.dayWorkouts.contains { $0.id == workout.id } }) {
            let (firstID, firstTime) = (report.analysis.plan[index].id, report.analysis.plan[index].scheduledTime)
            report.analysis.plan[index].update(id: workout.id) { planned in
                // The server ignores check-offs of strength Apple Health completed.
                let locked = planned.isStrengthLocked
                if let completed = patch.completed, !locked { planned.completed = completed }
                if let strength = patch.strengthCompleted, !locked { planned.strengthCompleted = strength }
                if let notes = patch.athleteNotes { planned.athleteNotes = notes }
                if let skip = patch.skip { planned.applySkips(skip) }
                switch patch.scheduledTime {
                case .set(let time): (planned.scheduledTime, planned.scheduledTimeCustomized) = (time, true)
                case .reset:
                    planned.scheduledTime = firstID != workout.id ? PlannedWorkout.secondRunTime(after: firstTime) : nil
                    planned.scheduledTimeCustomized = false
                case nil: break
                }
            }
            replace(report, syncWatch: false)
        }
        do {
            let updated = try await call { try await $0.updateWorkout(reportID: reportID, workoutID: workout.id, patch: patch) }
            if let settings, let refreshed = updated.analysis.plan.workout(id: workout.id) {
                var reopened: Set<UUID> = []
                if patch.completed == false,
                   let primary = WatchWorkoutBuilder.watchWorkout(
                       for: refreshed,
                       units: settings.athlete.units,
                       defaultTimes: settings.defaultWorkoutTimes
                   ) {
                    reopened.insert(primary.planID)
                }
                if patch.strengthCompleted == false,
                   let addon = WatchWorkoutBuilder.strengthAddonWatchWorkout(
                       for: refreshed,
                       defaultTimes: settings.defaultWorkoutTimes
                   ) {
                    reopened.insert(addon.planID)
                }
                watch.allowReschedule(reopened)
            }
            replace(updated)
        } catch {
            if let fresh = try? await call({ try await $0.report(id: reportID) }) { replace(fresh) }
            throw error
        }
    }

    // MARK: Planning by hand

    /// Changes days of the plan, all or none.
    func changePlan(_ days: [PlanDayChange]) async throws {
        // Servers from before workouts had zones only keep the ranges.
        let days = isLocal ? days : days.map { $0.resolved(for: athleteZones) }
        reports = try await call { try await $0.changePlanDays(days) }
        rebuildTrainingWeeks()
    }

    /// Puts a workout on a day. Strength joins the day's run, and a run joins the day's strength.
    func plan(_ workout: WorkoutTemplate, on date: String, savedID: String? = nil, asSecondRun: Bool = false) async throws {
        let planned = day(date)?.workout
        let joins = workout.isStrength && planned?.workoutType.isRun == true
        try await changePlan([
            asSecondRun ? PlanDayChange(date: date, secondRun: .set(workout))
                : joins ? PlanDayChange(date: date, strength: .set(workout)) : PlanDayChange(date: date, workout: workout),
        ])
        library.markStarted(workout, savedID: savedID)
    }

    func day(_ date: String) -> TrainingDay? {
        trainingWeeks.lazy.flatMap(\.days).first { $0.date == date }
    }

    func answerFollowUps(reportID: String, answers: [String: String], updatePlan: Bool) async throws {
        let response = try await call {
            try await $0.answerFollowUps(reportID: reportID, answers: answers, updatePlan: updatePlan)
        }
        replace(response.report)
        if response.amendmentStarted { watchGeneration() }
    }

    // MARK: Background generation

    func checkGeneration() async {
        guard !isLocal else { return }
        guard let status = try? await call({ try await $0.schedulerStatus() }) else { return }
        generationJob = status.isRunningNow ? status.activeJob : nil
        usageLimitRetryAt = status.usageLimitRetryAt
        if status.isRunningNow { watchGeneration(initialJob: status.activeJob) }
    }

    /// Polls the scheduler while the server's AI coach amends or generates a plan, then reloads.
    func watchGeneration(initialJob: ActiveGenerationJob? = nil) {
        guard generationWatcher == nil else { return }
        generationWatcher = Task { [weak self] in
            // Once cancelled, `generationWatcher` is already nil or a newer watcher.
            defer { if !Task.isCancelled { self?.generationWatcher = nil } }
            let started = Date.now
            var watchedJob: ActiveGenerationJob? = initialJob
            var finished: CompletedGenerationJob?
            // Give the job up to a minute to show up, then follow it for at most 20 minutes.
            while !Task.isCancelled, Date.now.timeIntervalSince(started) < 20 * 60 {
                guard let self else { return }
                let status = try? await self.call { try await $0.schedulerStatus() }
                guard !Task.isCancelled else { return }
                if let status {
                    self.generationJob = status.isRunningNow ? status.activeJob : nil
                    self.usageLimitRetryAt = status.usageLimitRetryAt
                    if status.isRunningNow, let job = status.activeJob {
                        if let watched = watchedJob, watched.id != job.id {
                            self.recordOutcome(of: status.lastCompletedJob)
                        }
                        watchedJob = job
                    } else if watchedJob != nil {
                        finished = status.lastCompletedJob
                        break
                    } else if Date.now.timeIntervalSince(started) > 60 {
                        break
                    }
                }
                try? await Task.sleep(for: .seconds(4))
            }
            guard let self, !Task.isCancelled else { return }
            self.generationJob = nil
            self.recordOutcome(of: finished)
            await self.reloadAfterGeneration()
        }
    }

    var isWatchingGeneration: Bool { generationWatcher != nil }

    private func stopWatchingGeneration() {
        generationWatcher?.cancel()
        generationWatcher = nil
        generationJob = nil
    }

    /// Keeps or clears the message for how a review, assessment or amendment ended.
    private func recordOutcome(of job: CompletedGenerationJob?) {
        guard let job else { return }
        let failure = job.failed ? (job.message ?? String(localized: "Your coach couldn't finish.")) : nil
        switch job.kind {
        case "initial_assessment", "assessment", "weekly_review": reviewError = failure
        case "amendment", "auto_amendment": amendmentError = failure
        default: break
        }
    }

    /// A finished job can change the plan, the roadmap, VDOT (in settings) and the runs it synced.
    private func reloadAfterGeneration() async {
        async let settings: Void = loadSettings()
        async let runs: Void = loadRunsQuietly()
        async let reports: Void = loadReports()
        async let roadmaps: Void = loadRoadmaps()
        _ = await (settings, runs, reports, roadmaps)
    }

    /// No plan from the coach in the current history yet: its next run is the Initial Assessment.
    var needsInitialAssessment: Bool {
        hasCoach && hasLoadedReports && loadError == nil
            && !reports.contains { !$0.isHandBuilt && DataSources.sharesHistory($0.dataSource, settings?.dataSource) }
    }

    /// Runs the weekly review now, or the Initial Assessment and first plan when there's no plan
    /// yet (the server decides), as the web app's "Run Now" and "Run Initial Assessment & First
    /// Plan" do. Uploads Apple Health first when this phone is the data source, so the coach sees
    /// the latest runs. The request stays open while the coach works; the scheduler watcher shows
    /// progress and, if the connection drops (the app went to the background), picks up the
    /// result when the server finishes.
    func runReview() async {
        guard !isStartingReview, generationJob == nil else { return }
        isStartingReview = true
        defer { isStartingReview = false }
        reviewError = nil

        do {
            if usesAppleHealth { try await health.sync(reason: .manual) }
        } catch {
            reviewError = String(localized: "Couldn't upload Apple Health: \(error.localizedDescription)")
            return
        }

        watchGeneration()
        do {
            try await call { try await $0.generateReview() }
        } catch let error as APIError where error.isConnectivityIssue {
            // If the server is still reachable it keeps going, and the watcher reloads when it's
            // done; otherwise the request may never have arrived.
            if (try? await call({ try await $0.schedulerStatus() })) == nil {
                reviewError = error.localizedDescription
            }
            return
        } catch {
            stopWatchingGeneration()
            reviewError = error.localizedDescription
            // The server refuses a review while another job runs: follow that one instead.
            await checkGeneration()
            return
        }
        stopWatchingGeneration()
        await reloadAfterGeneration()
        // An auto-amendment that waited for the review may have started.
        await checkGeneration()
    }

    /// A review, assessment or amendment is starting or running on the server.
    var isGenerating: Bool { isStartingReview || generationJob != nil }

    // MARK: Settings

    /// Saves a partial settings update and applies plans whose workout times moved.
    func updateSettings(_ patch: SettingsPatch) async throws {
        let previousMax = settings?.athlete.maxHeartRate
        let response = try await call { try await $0.updateSettings(patch) }
        apply(response.settings)
        if let scheduler = response.scheduler {
            usageLimitRetryAt = scheduler.usageLimitRetryAt
        }
        for report in response.updatedReports ?? [] { replace(report) }
        // Every run's time in zones and training load go by it.
        if response.settings.athlete.maxHeartRate != previousMax {
            try? await loadRuns()
            await loadFitness()
        }
    }

    /// Days planned by hand from today on, which the coach's plan would replace.
    var upcomingHandBuiltCount: Int {
        reports.filter { $0.isHandBuilt && DataSources.sharesHistory($0.dataSource, settings?.dataSource) }
            .flatMap(\.analysis.plan).count { $0.date >= today }
    }

    /// Turns the server's coach on or off. `keepingWorkouts` saves what is planned by hand to the library first.
    func setCoach(enabled: Bool, keepingWorkouts: Bool = false) async throws {
        try await updateSettings(SettingsPatch(coachEnabled: enabled, keepPlannedWorkouts: keepingWorkouts ? true : nil))
        if keepingWorkouts { _ = await sync.syncNow() }
        await checkGeneration()
    }

    func saveVdot(_ update: VdotUpdate) async throws {
        _ = try await call { try await $0.saveVdot(update) }
        await loadSettings()
    }

    func clearVdot() async throws {
        try await call { try await $0.clearVdot() }
        await loadSettings()
    }

    /// Deletes all training data on the server (connections, profile and settings stay) and
    /// clears what the app shows.
    func deleteAllData() async throws {
        try await call { try await $0.deleteAllData() }
        reports = []
        runs = []
        adHocStrength = []
        library.removeAll()
        races = []
        courses = nil
        fitness = nil
        shoes = []
        roadmaps = []
        roadmapAssessments = []
        unread = UnreadItems()
        lastRunSync = nil
        watchLink.pendingNotes = []
        reviewError = nil
        amendmentError = nil
        lastSyncError = nil
        await health.resetLocalSyncState()
        rebuildTrainingWeeks()
        if hasCoach { coach.startNewChat() }
        async let refresh: Void = refreshAll()
        async let healthStatus: Void = health.refreshStatus()
        _ = await (refresh, healthStatus)
        if hasCoach { try? await coach.load() }
    }

    /// Saves a manual distance correction (e.g. treadmill distance) for a synced run.
    func saveRunCorrection(runID: String, distanceMeters: Double, reason: String? = nil) async throws {
        let response = try await call {
            try await $0.saveRunCorrection(runID: runID, distanceMeters: distanceMeters, reason: reason)
        }
        await applyRunCorrectionResponse(response)
    }

    /// Reverts a correction of a synced run to the original data.
    func revertRunCorrection(runID: String) async throws {
        let response = try await call { try await $0.deleteRunCorrection(runID: runID) }
        await applyRunCorrectionResponse(response)
    }

    private func applyRunCorrectionResponse(_ response: RunCorrectionDeleteResponse) async {
        if let serverRuns = response.runs {
            runs = serverRuns.sorted { $0.startDate > $1.startDate }
        } else {
            try? await loadRuns()
        }
        for report in response.updatedReports ?? [] { replace(report) }
        rebuildTrainingWeeks()
        await loadShoes()
        if response.autoAmendmentStarted == true { watchGeneration() }
    }

    // MARK: Races

    var upcomingRaces: [RaceEvent] {
        let today = self.today
        return races.filter { $0.date >= today && $0.finishTime == nil }.sorted { $0.date < $1.date }
    }

    /// Races that are over: in the past, or finished today.
    var pastRaces: [RaceEvent] {
        let today = self.today
        return races.filter { $0.date < today || $0.finishTime != nil }.sorted { $0.date > $1.date }
    }

    func saveRace(_ draft: RaceDraft, id: String?) async throws {
        applyRaces(try await call { client in
            if let id { try await client.updateRace(id: id, draft) } else { try await client.createRace(draft) }
        })
    }

    func deleteRace(_ race: RaceEvent) async throws {
        applyRaces(try await call { try await $0.deleteRace(id: race.id) })
    }

    // MARK: Run notes

    func updateNotes(_ notes: [RunNote], forRun runID: String) {
        guard let index = runs.firstIndex(where: { $0.id == runID }) else { return }
        runs[index].notes = notes
        rebuildTrainingWeeks()
    }

    // MARK: Shoes

    func shoe(id: String?) -> Shoe? {
        guard let id else { return nil }
        return shoes.first { $0.id == id }
    }

    /// The server fills in a shoe's blank details from its photo in the background: reload until it has.
    private func followPendingCuration() {
        guard shoes.contains(where: { $0.curationPending == true }) else {
            curationRefresh?.cancel()
            curationRefresh = nil
            return
        }
        guard curationRefresh == nil else { return }
        curationRefresh = Task { [weak self] in
            defer {
                if !Task.isCancelled { self?.curationRefresh = nil }
            }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(4))
                guard let self, !Task.isCancelled, shoes.contains(where: { $0.curationPending == true }) else { return }
                await loadShoes()
            }
        }
    }

    func setRunShoe(runID: String, shoeID: String?) async throws {
        let previousRuns = runs
        let previousShoes = shoes

        // Optimistic update so single-tap selection and shoe mileage respond immediately.
        if let index = runs.firstIndex(where: { $0.id == runID }) {
            runs[index].shoeId = shoeID
            shoes = ShoeStatsCalculator.recompute(shoes: shoes, runs: runs, timeZone: timeZone)
            rebuildTrainingWeeks()
        }

        do {
            let response = try await call { try await $0.setRunShoe(runID: runID, shoeID: shoeID) }
            shoes = response.shoes
            if let serverRuns = response.runs {
                runs = serverRuns.sorted { $0.startDate > $1.startDate }
                rebuildTrainingWeeks()
            }
        } catch {
            runs = previousRuns
            shoes = previousShoes
            rebuildTrainingWeeks()
            throw error
        }
    }

    func saveShoe(_ draft: ShoeDraft, id: String?) async throws {
        shoes = try await call { client in
            if let id { try await client.updateShoe(id: id, draft) } else { try await client.createShoe(draft) }
        }
    }

    func uploadShoeImage(shoeID: String, jpegData: Data, preview: UIImage? = nil) async throws {
        let response = try await call { try await $0.uploadShoeImage(id: shoeID, imageData: jpegData, contentType: "image/jpeg") }
        if let preview, let updated = response.shoe ?? response.shoes.first(where: { $0.id == shoeID }) {
            shoeImages.prime(preview, for: updated.imageCacheKey)
        }
        shoes = response.shoes
    }

    func deleteShoeImage(shoeID: String) async throws {
        let response = try await call { try await $0.deleteShoeImage(id: shoeID) }
        shoes = response.shoes
    }

    func toggleRetireShoe(_ shoe: Shoe) async throws {
        let draft = ShoeDraft(retired: !shoe.retired)
        shoes = try await call { try await $0.updateShoe(id: shoe.id, draft) }
    }

    /// Saves a new rotation order (every shoe's ID, first to last), showing it right away.
    func reorderShoes(_ orderedIDs: [String]) async throws {
        let previousShoes = shoes
        let position = Dictionary(uniqueKeysWithValues: orderedIDs.enumerated().map { ($1, $0) })
        shoes = ShoeStatsCalculator.sortForDisplay(shoes.map { shoe in
            var copy = shoe
            copy.sortOrder = position[shoe.id] ?? orderedIDs.count + (shoe.sortOrder ?? 0)
            return copy
        })
        do {
            shoes = try await call { try await $0.reorderShoes(orderedIDs) }
        } catch {
            shoes = previousShoes
            throw error
        }
    }

    func deleteShoe(_ shoe: Shoe) async throws {
        let response = try await call { try await $0.deleteShoe(id: shoe.id) }
        shoes = response.shoes
        if let serverRuns = response.runs {
            runs = serverRuns.sorted { $0.startDate > $1.startDate }
            rebuildTrainingWeeks()
        }
    }
}

private extension AppSession? {
    /// The session behind a request that outlived it, as after signing out.
    func connected() throws -> AppSession {
        guard let self else { throw CancellationError() }
        return self
    }
}
