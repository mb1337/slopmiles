import Foundation
import HealthKit
import Observation
import UIKit

protocol HealthChangeObserving: AnyObject {
    var isObserving: Bool { get }
    func start(onUpdate: @escaping @MainActor @Sendable () async -> Void)
    func stop()
}

private final class HealthKitChangeObserver: HealthChangeObserving {
    private let store: HKHealthStore
    private var observerQueries: [HKObserverQuery] = []

    var isObserving: Bool { !observerQueries.isEmpty }

    init(store: HKHealthStore) {
        self.store = store
    }

    func start(onUpdate: @escaping @MainActor @Sendable () async -> Void) {
        guard observerQueries.isEmpty, HealthKitReader.isAvailable else { return }
        let types: [(HKSampleType, HKUpdateFrequency)] = [
            (HKObjectType.workoutType(), .immediate),
            (HKCategoryType(.sleepAnalysis), .hourly),
        ]
        for (type, frequency) in types {
            let query = HKObserverQuery(sampleType: type, predicate: nil) { _, completion, error in
                guard error == nil else {
                    completion()
                    return
                }
                // HealthKit allows calling the completion handler from any thread.
                let done = ObserverCompletion(call: completion)
                Task { @MainActor in
                    await onUpdate()
                    done.call()
                }
            }
            store.execute(query)
            observerQueries.append(query)
            store.enableBackgroundDelivery(for: type, frequency: frequency) { _, _ in }
        }
    }

    func stop() {
        for query in observerQueries { store.stop(query) }
        observerQueries.removeAll()
        store.disableAllBackgroundDelivery { _, _ in }
    }
}

/// Uploads Apple Health workouts and daily metrics to the paired server, where they are the
/// athlete's runs and recovery data (`POST /api/apple-health/sync`, MOBILE_API.md).
///
/// Workouts are read with an anchored query, so after the first upload only new, changed and
/// deleted workouts are sent. Daily metrics are re-sent for the last week on every sync, since
/// sleep, HRV and VO2max often arrive late. New workouts and sleep wake the app in the
/// background (HealthKit background delivery).
@Observable
final class HealthSyncController {
    enum SyncReason: Sendable {
        case enable, manual, foreground, background
    }

    private struct ActiveSync {
        let id: UUID
        let task: Task<Void, any Error>
    }

    /// Workouts per upload request (each carries its time series).
    static let workoutBatchSize = 8
    /// Days of metrics per upload request.
    static let dailyBatchSize = 120
    /// Days of metrics re-sent on every sync.
    static let dailyResyncDays = 7

    private(set) var isEnabled: Bool
    private(set) var isEnabling = false
    private(set) var isSyncing = false
    private(set) var progress: String?
    private(set) var lastError: String?
    private(set) var lastSyncedAt: Date?
    private(set) var status: AppleHealthStatus?

    @ObservationIgnored weak var session: AppSession?
    @ObservationIgnored private let reader: any HealthDataReading
    @ObservationIgnored private let observer: any HealthChangeObserving
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let keyPrefix: String
    @ObservationIgnored private let isAppInBackground: () -> Bool
    @ObservationIgnored private var currentSync: ActiveSync?
    @ObservationIgnored private var isStopping = false
    @ObservationIgnored private var isStopped = false
    /// Routes of the runs opened since launch, so reopening a day shows its map right away.
    @ObservationIgnored private var routes: [UUID: RunRoute] = [:]

    init(
        serverURL: URL,
        defaults: UserDefaults = .standard,
        reader: (any HealthDataReading)? = nil,
        observer: (any HealthChangeObserving)? = nil,
        isAppInBackground: @escaping () -> Bool = { UIApplication.shared.applicationState == .background }
    ) {
        self.defaults = defaults
        self.isAppInBackground = isAppInBackground
        let store = reader == nil || observer == nil ? HKHealthStore() : nil
        self.reader = reader ?? HealthKitReader(store: store!)
        self.observer = observer ?? HealthKitChangeObserver(store: store!)
        keyPrefix = "appleHealth.\(serverURL.absoluteString)."
        isEnabled = defaults.bool(forKey: keyPrefix + "enabled")
        lastSyncedAt = defaults.object(forKey: keyPrefix + "lastSyncedAt") as? Date
    }

    var isAvailable: Bool { reader.isAvailable }

    private var anchorData: Data? {
        get { defaults.data(forKey: keyPrefix + "workoutAnchor") }
        set { defaults.set(newValue, forKey: keyPrefix + "workoutAnchor") }
    }

    /// Last day whose daily metrics were uploaded.
    private var dailySyncedThrough: Date? {
        get { defaults.object(forKey: keyPrefix + "dailySyncedThrough") as? Date }
        set { defaults.set(newValue, forKey: keyPrefix + "dailySyncedThrough") }
    }

    private func setEnabled(_ enabled: Bool) {
        isEnabled = enabled
        defaults.set(enabled, forKey: keyPrefix + "enabled")
    }

    // MARK: Lifecycle

    /// Called when the signed-in session starts: resumes background delivery and catches up.
    func start() {
        guard isEnabled, isAvailable else { return }
        startObserving()
        Task { try? await sync(reason: .foreground) }
    }

    /// Called on sign-out.
    func stop() {
        isStopped = true
        currentSync?.task.cancel()
        stopObserving()
    }

    func refreshStatus() async {
        guard let session else { return }
        if let response = try? await session.call({ try await $0.appleHealthStatus() }) {
            status = response.status
        }
    }

    // MARK: Turning it on and off

    /// Asks for HealthKit access, uploads history, and makes Apple Health the server's data source.
    func enable() async throws {
        guard isAvailable else {
            throw APIError.server(status: 0, message: String(localized: "Health data isn't available on this device."))
        }
        guard !isStopping, !isStopped else { throw CancellationError() }
        isEnabling = true
        defer { isEnabling = false }
        try await reader.requestAuthorization()
        try await sync(reason: .enable)
        setEnabled(true)
        startObserving()
    }

    /// Makes an already-syncing phone's data the active source again (after switching on the web).
    func activate() async throws {
        try await sync(reason: .enable)
    }

    /// Stops uploading from this phone; the server switches to demo data where it has some.
    func disable() async throws {
        try await stopUploading(deleteData: false)
    }

    /// Deletes everything uploaded from Apple Health on the server and stops syncing.
    func deleteUploadedData() async throws {
        try await stopUploading(deleteData: true)
    }

    /// Clears local sync bookmarks and timestamps after server-side Health data is wiped.
    func resetLocalSyncState() async {
        currentSync?.task.cancel()
        _ = await currentSync?.task.result
        clearLocalSyncState(clearStatus: true)
    }

    private func clearLocalSyncState(clearStatus: Bool) {
        anchorData = nil
        dailySyncedThrough = nil
        lastSyncedAt = nil
        defaults.removeObject(forKey: keyPrefix + "lastSyncedAt")
        lastError = nil
        if clearStatus { status = nil }
    }

    private func stopUploading(deleteData: Bool) async throws {
        guard let session else { return }
        guard !isStopping else { throw CancellationError() }
        let wasEnabled = isEnabled
        // Block new syncs and cancel any in-flight upload before mutating the server, but only
        // persist disabled once the server confirms so an error leaves local sync intact.
        isStopping = true
        stopObserving()
        currentSync?.task.cancel()
        _ = await currentSync?.task.result
        do {
            let response = try await session.call { client in
                if deleteData { return try await client.deleteAppleHealthData() }
                return try await client.disableAppleHealth()
            }
            setEnabled(false)
            isStopping = false
            if deleteData {
                clearLocalSyncState(clearStatus: false)
            } else {
                lastError = nil
            }
            status = response.status
            session.applySettings(response.settings)
            await session.reloadAfterSourceChange()
        } catch {
            isStopping = false
            if wasEnabled, !isStopped { startObserving() }
            throw error
        }
    }

    // MARK: Sync

    /// Skips when a sync finished recently, unless the user asked for one.
    func syncIfStale() async {
        guard isEnabled else { return }
        if let lastSyncedAt, Date.now.timeIntervalSince(lastSyncedAt) < 10 * 60 { return }
        try? await sync(reason: .foreground)
    }

    func sync(reason: SyncReason) async throws {
        while let existing = currentSync {
            if reason == .manual || reason == .enable {
                // Wait for the in-flight sync, but do not fail a user-triggered sync on an earlier background error.
                _ = await existing.task.result
            } else {
                // Join the sync in flight rather than reading HealthKit twice.
                try await existing.task.value
                return
            }
        }
        try Task.checkCancellation()
        guard !isStopping, !isStopped else { throw CancellationError() }
        let syncID = UUID()
        let task = Task {
            defer {
                if currentSync?.id == syncID {
                    currentSync = nil
                }
            }
            try await performSync(reason: reason)
        }
        currentSync = ActiveSync(id: syncID, task: task)
        try await task.value
    }

    private func performSync(reason: SyncReason) async throws {
        try Task.checkCancellation()
        guard !isStopping, !isStopped else { throw CancellationError() }
        guard let session, isEnabled || reason == .enable else { return }
        isSyncing = true
        lastError = nil
        progress = String(localized: "Reading Apple Health…")
        defer {
            isSyncing = false
            progress = nil
        }

        do {
            // If the server lost its Apple Health data (e.g. "Delete all data"), upload everything again.
            let serverStatus = try await session.call { try await $0.appleHealthStatus() }.status
            status = serverStatus
            if serverStatus.workoutsCount == 0, serverStatus.dailyMetricsCount == 0 {
                anchorData = nil
                dailySyncedThrough = nil
            }

            let changes = try await reader.syncWorkouts(
                since: anchorData,
                batchSize: Self.workoutBatchSize,
                progress: { done, total in
                    await MainActor.run { [weak self] in
                        guard total > 3 else { return }
                        self?.progress = String(localized: "Uploading workouts \(done)/\(total)…")
                    }
                },
                send: { [weak self] batch in try await self?.upload(batch) }
            )

            let calendar = Calendar.current
            let today = calendar.startOfDay(for: .now)
            let dailyStart: Date = if let through = dailySyncedThrough {
                calendar.date(byAdding: .day, value: -Self.dailyResyncDays, to: min(through, today)) ?? today
            } else {
                calendar.date(byAdding: .day, value: -HealthKitReader.initialDailyHistoryDays, to: today) ?? today
            }
            progress = String(localized: "Reading sleep and recovery…")
            let daily = await reader.dailyMetrics(from: dailyStart, to: today)
            try Task.checkCancellation()
            if reason == .enable, !serverStatus.hasData, changes.uploadedCount == 0, daily.isEmpty {
                throw APIError.server(status: 400, message: String(localized: "No Apple Health data found. Check Health access and sync again."))
            }
            let dailyBatches = daily.chunked(into: Self.dailyBatchSize)
            for batch in dailyBatches.dropLast() {
                try Task.checkCancellation()
                _ = try await session.call {
                    try await $0.appleHealthSync(AppleHealthSyncRequest(dailyMetrics: batch, final: false))
                }
            }

            progress = String(localized: "Updating your plan…")
            let device = UIDevice.current
            let request = AppleHealthSyncRequest(
                enable: reason == .enable ? true : nil,
                device: .init(
                    name: device.name,
                    model: device.model,
                    systemVersion: device.systemVersion,
                    appVersion: Bundle.main.appVersion
                ),
                characteristics: await reader.characteristics(),
                deletedWorkoutIds: changes.deletedIDs.isEmpty ? nil : changes.deletedIDs,
                dailyMetrics: dailyBatches.last,
                final: true
            )
            try Task.checkCancellation()
            let response = try await session.call { try await $0.appleHealthSync(request) }
            try Task.checkCancellation()
            guard !isStopping, !isStopped else { throw CancellationError() }

            if let anchor = changes.anchorData { anchorData = anchor }
            dailySyncedThrough = today
            lastSyncedAt = .now
            defaults.set(lastSyncedAt, forKey: keyPrefix + "lastSyncedAt")
            status = response.status
            let sourceChanged = session.settings?.dataSource != response.settings.dataSource
            session.applySettings(response.settings)
            // HealthKit also reports new workouts while the app is open, so show them right away.
            // In the background the reload waits until the app is opened again; only the Fitness
            // widget and the watch are brought up to date.
            if reason != .background || sourceChanged || !isAppInBackground() {
                await session.reloadAfterHealthSync(
                    autoAmendmentStarted: response.autoAmendmentStarted == true,
                    sourceChanged: sourceChanged
                )
            } else {
                await session.loadFitness()
                await session.refreshWatchInBackground()
            }
        } catch where error.isCancellation {
            throw CancellationError()
        } catch {
            lastError = error.localizedDescription
            throw error
        }
    }

    private func upload(_ workouts: [HealthWorkoutUpload]) async throws {
        guard let session else { throw CancellationError() }
        _ = try await session.call {
            try await $0.appleHealthSync(AppleHealthSyncRequest(workouts: workouts, final: false))
        }
    }

    // MARK: Routes

    /// The route of a run this phone has in Apple Health. It is read on demand and never uploaded.
    func route(for run: SyncedRun) async -> RunRoute? {
        guard isEnabled, isAvailable, run.source == "apple_health", let id = UUID(uuidString: run.id) else { return nil }
        if let cached = routes[id] { return cached }
        let route = await reader.route(forWorkout: id)
        // A missing route isn't remembered: Health can save it a little after the workout.
        if let route { routes[id] = route }
        return route
    }

    // MARK: Background delivery

    private func startObserving() {
        guard isAvailable, !isStopped else { return }
        observer.start { [weak self] in
            try? await self?.sync(reason: .background)
        }
    }

    private func stopObserving() {
        observer.stop()
    }
}

/// HealthKit's observer completion handler, which may be called from any thread.
private nonisolated struct ObserverCompletion: @unchecked Sendable {
    let call: () -> Void
}

extension Array {
    nonisolated func chunked(into size: Int) -> [[Element]] {
        guard size > 0, !isEmpty else { return isEmpty ? [] : [self] }
        return stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}
