import Foundation
import HealthKit
import Observation
import OSLog
import UIKit

/// Where one workout is on its way to Strava.
nonisolated struct StravaUpload: Codable, Sendable, Equatable {
    enum Stage: String, Codable, Sendable {
        /// Not sent yet.
        case waiting
        /// Strava has the file and is making an activity of it.
        case processing
        case uploaded
        /// Strava won't take it, unless the athlete tries again.
        case failed
    }

    var stage = Stage.waiting
    var foundAt: Date
    /// The athlete asked for it now, so it goes even without its route.
    var isForced = false
    /// Its route or samples haven't reached this iPhone.
    var isIncomplete = false
    var uploadID: String?
    var activityID: String?
    var error: String?

    var activityURL: URL? { activityID.flatMap { URL(string: "https://www.strava.com/activities/\($0)") } }
    fileprivate var isOpen: Bool { stage == .waiting || stage == .processing }
}

/// Uploads the workouts recorded with the SlopMiles watch app from Apple Health to the athlete's Strava.
/// It works the same with and without a server, whatever the runs' data source.
///
/// Only on iPhone: Health can be on an iPad too, and both would send every workout.
@Observable
final class StravaUploader {
    static let shared = StravaUploader()

    private(set) var account: StravaAccount?
    /// The athlete removed SlopMiles on Strava. Workouts wait until they connect it again.
    private(set) var needsSignIn = false
    private(set) var isUploading = false
    /// Why the last try stopped. It goes on by itself later.
    private(set) var problem: String?
    private(set) var uploads: [UUID: StravaUpload] = [:] {
        didSet { if uploads != oldValue { defaults.set(try? JSONEncoder().encode(uploads), forKey: Keys.uploads) } }
    }

    private enum Keys {
        static let uploads = "strava.uploads"
        static let since = "strava.since"
        static let athlete = "strava.athlete"
        static let needsSignIn = "strava.needsSignIn"
    }

    /// How long a workout waits for its route and samples to follow it from the watch.
    static let patience: TimeInterval = 30 * 60

    @ObservationIgnored private let api: StravaAPI?
    @ObservationIgnored private let reader: any WatchWorkoutReading
    @ObservationIgnored private let observer: any HealthChangeObserving
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let loadAccount: () -> StravaAccount?
    @ObservationIgnored private let saveAccount: (StravaAccount?) -> Bool
    @ObservationIgnored private let pollDelays: [Duration]
    @ObservationIgnored private var running: Task<Void, Never>?
    @ObservationIgnored private var wantsAnother = false
    /// Changes with the account, so that what was going on for the last one isn't kept.
    @ObservationIgnored private var generation = 0
    private nonisolated static let log = Logger(subsystem: "app.slopmiles.ios", category: "strava")

    init(
        api: StravaAPI? = StravaUploader.isSupported ? StravaAPI.configuredHost.map { StravaAPI(authHost: $0) } : nil,
        reader: (any WatchWorkoutReading)? = nil,
        observer: (any HealthChangeObserving)? = nil,
        defaults: UserDefaults = .standard,
        loadAccount: @escaping () -> StravaAccount? = { Keychain.stravaAccount },
        saveAccount: @escaping (StravaAccount?) -> Bool = { Keychain.setStravaAccount($0) },
        pollDelays: [Duration] = [.seconds(2), .seconds(3), .seconds(5), .seconds(10)]
    ) {
        self.api = api
        self.defaults = defaults
        self.loadAccount = loadAccount
        self.saveAccount = saveAccount
        self.pollDelays = pollDelays
        let store = HKHealthStore()
        self.reader = reader ?? HealthKitReader(store: store)
        // The route can come after its workout.
        self.observer = observer ?? HealthKitChangeObserver(store: store, types: [
            HKObjectType.workoutType(): .immediate,
            HKSeriesType.workoutRoute(): .immediate,
        ])
    }

    /// This build can upload to Strava at all.
    static var isConfigured: Bool { StravaAPI.configuredHost != nil }
    static var isSupported: Bool { UIDevice.current.userInterfaceIdiom == .phone && HealthKitReader.isAvailable }

    var isConnected: Bool { account != nil }

    /// Workouts from before this are left alone, unless the athlete uploads one.
    private var since: Date? {
        get { defaults.object(forKey: Keys.since) as? Date }
        set { defaults.set(newValue, forKey: Keys.since) }
    }

    // MARK: Lifecycle

    /// At every launch, also when Health wakes the app, and each time the app comes to the front.
    func resume() {
        guard api != nil else { return }
        if account == nil {
            // Both, since the Keychain outlives the app when it's deleted. Neither can be read before the iPhone
            // is first unlocked, so what's missing isn't taken as gone for good.
            guard since != nil, let saved = loadAccount() else { return }
            account = saved
            needsSignIn = defaults.bool(forKey: Keys.needsSignIn)
            uploads = defaults.data(forKey: Keys.uploads).flatMap { try? JSONDecoder().decode([UUID: StravaUpload].self, from: $0) } ?? [:]
        }
        observe()
        Task { await uploadNew() }
    }

    private func observe() {
        guard !observer.isObserving else { return }
        observer.start { [weak self] in await self?.uploadNew() }
    }

    // MARK: Connecting

    func signInURL(state: String) async throws -> URL {
        guard let api else { throw StravaError.unavailable }
        return try await api.signInURL(state: state)
    }

    /// Takes what Strava's sign-in page sent back.
    func connect(callback: URL, state: String) async throws {
        guard let api else { throw StravaError.unavailable }
        let account = try await api.account(code: try StravaAPI.code(from: callback, state: state))
        // First, so that it can't save the last account's tokens over these.
        generation += 1
        running?.cancel()
        await running?.value
        guard saveAccount(account) else {
            throw StravaError.refused(String(localized: "Couldn't save the sign-in to the Keychain."))
        }
        // What was uploaded for someone else says nothing about this account.
        let isSameAthlete = account.athleteID != nil && account.athleteID == defaults.string(forKey: Keys.athlete)
        if !isSameAthlete {
            uploads = [:]
            defaults.removeObject(forKey: Keys.uploads)
        } else if uploads.isEmpty {
            uploads = defaults.data(forKey: Keys.uploads).flatMap { try? JSONDecoder().decode([UUID: StravaUpload].self, from: $0) } ?? [:]
        }
        // Signing in again goes on where it stopped. Only now does Strava start to get anything after a first one.
        if !isSameAthlete || since == nil { since = .now }
        defaults.set(account.athleteID, forKey: Keys.athlete)
        setNeedsSignIn(false)
        problem = nil
        self.account = account
        try await reader.requestWatchWorkoutAccess()
        observe()
        Task { await uploadNew() }
    }

    /// Forgets the account, and takes SlopMiles off the athlete's apps on Strava. What was uploaded stays there.
    /// False when Strava couldn't be told.
    func disconnect() async -> Bool {
        guard let api, let account else { return true }
        generation += 1
        running?.cancel()
        observer.stop()
        self.account = nil
        _ = saveAccount(nil)
        since = nil
        setNeedsSignIn(false)
        problem = nil
        uploads = uploads.filter { !$0.value.isOpen }
        do { try await api.revoke(account) } catch { return false }
        return true
    }

    private func setNeedsSignIn(_ needed: Bool) {
        needsSignIn = needed
        defaults.set(needed, forKey: Keys.needsSignIn)
    }

    // MARK: Uploading

    /// Whether the SlopMiles watch app recorded it. Apple's Workout app and others have their own way to Strava.
    func canUpload(_ id: UUID) async -> Bool {
        guard isConnected else { return false }
        if uploads[id] != nil { return true }
        return await reader.isWatchWorkout(id)
    }

    /// One the athlete picked: from before they connected, one Strava refused, or one that's still waiting.
    func upload(_ id: UUID) async {
        guard isConnected else { return }
        var upload = uploads[id] ?? StravaUpload(foundAt: .now)
        guard upload.stage == .waiting || upload.stage == .failed else { return }
        (upload.stage, upload.isForced, upload.error) = (.waiting, true, nil)
        uploads[id] = upload
        await uploadNew()
    }

    /// Sends what's new, and goes on with what was left. One at a time, so a workout never goes twice.
    func uploadNew() async {
        if let running {
            wantsAnother = true
            return await running.value
        }
        let task = Task {
            repeat {
                wantsAnother = false
                await run()
            } while wantsAnother && !Task.isCancelled
            running = nil
            isUploading = false
        }
        running = task
        await task.value
    }

    private func run() async {
        guard account != nil, !needsSignIn, let since else { return }
        let generation = generation
        do {
            let found = try await reader.watchWorkouts(since: since)
            try check(generation)
            for id in found where uploads[id] == nil { uploads[id] = StravaUpload(foundAt: .now) }
            let open = uploads.filter(\.value.isOpen).sorted { $0.value.foundAt < $1.value.foundAt }.map(\.key)
            for id in open { try await send(id, generation) }
            problem = nil
        } catch where error.isCancellation {
        } catch where (error as? HKError)?.code == .errorDatabaseInaccessible {
            // The iPhone is locked. Health wakes the app again.
        } catch {
            guard generation == self.generation else { return }
            if error as? StravaError == .signedOut { setNeedsSignIn(true) }
            problem = error.localizedDescription
            Self.log.error("Uploads stopped: \(error)")
        }
    }

    private func check(_ generation: Int) throws {
        try Task.checkCancellation()
        guard generation == self.generation else { throw CancellationError() }
    }

    /// Throws only what stops the others too.
    private func send(_ id: UUID, _ generation: Int) async throws {
        guard let api, var upload = uploads[id] else { return }
        do {
            if upload.uploadID == nil {
                let recording = try await reader.recording(of: id)
                try check(generation)
                guard let recording else {
                    // It was deleted from Health before it was sent.
                    uploads[id] = nil
                    return
                }
                upload = uploads[id] ?? upload
                upload.isIncomplete = !recording.isComplete
                uploads[id] = upload
                if upload.isIncomplete, !upload.isForced, Date.now.timeIntervalSince(upload.foundAt) < Self.patience { return }
                isUploading = true
                let progress = try await authorized(generation) { try await api.upload(recording, token: $0) }
                record(progress, for: id)
            }
            // Health gives the app little time in the background. The rest waits until it's woken or opened again.
            let isInBackground = UIApplication.shared.applicationState == .background
            for delay in isInBackground ? pollDelays.prefix(2) : pollDelays[...] {
                guard let uploadID = uploads[id]?.uploadID, uploads[id]?.stage == .processing else { return }
                isUploading = true
                try await Task.sleep(for: delay)
                let progress = try await authorized(generation) { try await api.progress(ofUpload: uploadID, token: $0) }
                if let progress {
                    record(progress, for: id)
                } else {
                    // Strava lost it. If it did make an activity, the next try finds that out.
                    uploads[id]?.stage = .waiting
                    uploads[id]?.uploadID = nil
                }
            }
        } catch StravaError.refused(let reason) {
            try check(generation)
            uploads[id]?.stage = .failed
            uploads[id]?.uploadID = nil
            uploads[id]?.error = reason
        }
    }

    /// Kept right away: when the app is stopped here, it asks about this upload next time and doesn't send it again.
    private func record(_ progress: StravaAPI.Progress, for id: UUID) {
        switch progress {
        case .processing(let uploadID):
            uploads[id]?.stage = .processing
            uploads[id]?.uploadID = uploadID
        case .done(let activityID):
            uploads[id]?.stage = .uploaded
            uploads[id]?.activityID = activityID
        }
    }

    /// Runs `request` with a token that's good, getting a new one when Strava no longer takes it.
    private func authorized<T: Sendable>(_ generation: Int, _ request: (String) async throws -> T) async throws -> T {
        guard let current = account else { throw CancellationError() }
        var token = current.accessToken
        if current.expiresAt < .now.addingTimeInterval(5 * 60) { token = try await refreshToken(generation) }
        let answer: T
        do {
            answer = try await request(token)
        } catch StravaError.signedOut {
            try check(generation)
            answer = try await request(try await refreshToken(generation))
        }
        try check(generation)
        return answer
    }

    private func refreshToken(_ generation: Int) async throws -> String {
        guard let api, let account else { throw CancellationError() }
        let refreshed = try await api.refreshed(account)
        guard generation == self.generation else { throw CancellationError() }
        // The old refresh token stops working as soon as there's a new one.
        self.account = refreshed
        if !saveAccount(refreshed) { Self.log.error("Couldn't keep the new Strava token") }
        return refreshed.accessToken
    }
}
