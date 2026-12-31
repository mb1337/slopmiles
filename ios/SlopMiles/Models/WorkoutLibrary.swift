import Foundation
import Observation
import OSLog
import UIKit

/// Mirrors `SavedWorkout` in shared/types.ts.
nonisolated struct SavedWorkout: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var workout: WorkoutTemplate
    var createdAt: String
    var updatedAt: String
    /// When it was last started.
    var lastUsedAt: String?

    var lastTouched: String { lastUsedAt ?? updatedAt }
}

/// `GET /api/saved-workouts`, and the answer to every change of one.
nonisolated struct SavedWorkoutsResponse: Codable, Sendable {
    var workouts: [SavedWorkout]
}

/// A workout that was started without saving it.
nonisolated struct RecentWorkout: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var workout: WorkoutTemplate
    var usedAt: String
}

/// The athlete's saved and recent workouts, persisted directly in `LocalDatabase` SQLite
/// (`saved_workouts` and `recent_workouts` tables) and synced via `SyncCoordinator` (iCloud or server).
@Observable
final class WorkoutLibrary {
    /// Optional legacy remote bridge (kept for direct tests and server fallback).
    struct Remote {
        var list: () async throws -> [SavedWorkout]
        var put: (SavedWorkout) async throws -> [SavedWorkout]
        var delete: (String) async throws -> [SavedWorkout]
    }

    static let maxRecent = 10
    /// How many go to the watch, and how much of the size it takes at a time they can fill.
    nonisolated static let maxOnWatch = 20
    nonisolated static let maxWatchBytes = 60_000

    /// The most recently used or changed first.
    private(set) var saved: [SavedWorkout] = []
    private(set) var recent: [RecentWorkout] = []
    /// Why the workouts couldn't be read or kept, in words for the athlete.
    var problem: String?

    @ObservationIgnored private let db: LocalDatabase
    @ObservationIgnored private var remote: Remote?
    @ObservationIgnored private var syncing: Task<Void, Never>?
    @ObservationIgnored private var persistTask: Task<Void, Never>?
    @ObservationIgnored private var lastTimestamp = ""
    @ObservationIgnored private var needsSync = false
    /// The watch gets the new list.
    @ObservationIgnored var onChange: (() -> Void)?

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "workouts")

    init(db: LocalDatabase = .shared) {
        self.db = db
        Task { await reloadFromDatabase() }
    }

    func reloadFromDatabase() async {
        do {
            let loadedSaved = try await db.listSavedWorkouts()
            let loadedRecent = try await db.listRecentWorkouts(limit: Self.maxRecent)
            self.saved = loadedSaved.sorted { ($0.lastTouched, $1.id) > ($1.lastTouched, $0.id) }
            self.recent = loadedRecent
            onChange?()
        } catch {
            Self.log.error("Couldn't read saved workouts from local SQLite: \(error.localizedDescription)")
            problem = String(localized: "Your saved workouts couldn't be read.")
        }
    }

    /// Waits for all queued local SQLite persistence writes to complete.
    func flushPersistence() async {
        await persistTask?.value
    }

    private func enqueuePersist(_ work: @escaping @Sendable () async -> Void) {
        let previous = persistTask
        persistTask = Task {
            await previous?.value
            await work()
        }
    }

    private func nextTimestamp() -> String {
        let candidate = LocalDatabase.isoNow()
        if candidate > lastTimestamp {
            lastTimestamp = candidate
            return candidate
        }
        // Guarantee strictly monotonic ordering for rapid sequential mutations within the same millisecond.
        let bumped = LocalDatabase.isoNow(Date.now.addingTimeInterval(0.002))
        let next = bumped > lastTimestamp ? bumped : (lastTimestamp + "1")
        lastTimestamp = next
        return next
    }

    // MARK: Changing it

    func saved(id: String) -> SavedWorkout? { saved.first { $0.id == id } }

    /// Saves a new workout. One that was only started before is no longer among the recent ones.
    @discardableResult
    func save(_ workout: WorkoutTemplate) -> SavedWorkout {
        let now = nextTimestamp()
        let used = recent.first { $0.workout == workout }?.usedAt
        let item = SavedWorkout(id: UUID().uuidString.lowercased(), workout: workout, createdAt: now, updatedAt: now, lastUsedAt: used)
        saved.append(item)
        saved.sort { ($0.lastTouched, $1.id) > ($1.lastTouched, $0.id) }
        let removedRecents = recent.filter { $0.workout == workout }.map(\.id)
        recent.removeAll { $0.workout == workout }
        onChange?()
        enqueuePersist { [db] in
            try? await db.saveSavedWorkout(item, markDirty: true)
            for rid in removedRecents { try? await db.deleteRecentWorkout(id: rid) }
            await MainActor.run { SyncCoordinator.shared.scheduleDebouncedPush() }
        }
        sync()
        return item
    }

    func update(id: String, _ workout: WorkoutTemplate) {
        guard let index = saved.firstIndex(where: { $0.id == id }) else { return }
        saved[index].workout = workout
        saved[index].updatedAt = nextTimestamp()
        let updated = saved[index]
        saved.sort { ($0.lastTouched, $1.id) > ($1.lastTouched, $0.id) }
        onChange?()
        enqueuePersist { [db] in
            try? await db.saveSavedWorkout(updated, markDirty: true)
            await MainActor.run { SyncCoordinator.shared.scheduleDebouncedPush() }
        }
        sync()
    }

    func delete(id: String) {
        saved.removeAll { $0.id == id }
        onChange?()
        let now = nextTimestamp()
        enqueuePersist { [db] in
            try? await db.deleteSavedWorkout(id: id, deletedAt: now, recordTombstone: true)
            await MainActor.run { SyncCoordinator.shared.scheduleDebouncedPush() }
        }
        sync()
    }

    func deleteRecent(id: String) {
        recent.removeAll { $0.id == id }
        onChange?()
        enqueuePersist { [db] in try? await db.deleteRecentWorkout(id: id) }
    }

    /// Remembers that a workout was started: a saved one moves up, and any other joins the recent ones.
    func markStarted(_ workout: WorkoutTemplate, savedID: String?) {
        let now = nextTimestamp()
        if let savedID, let index = saved.firstIndex(where: { $0.id == savedID }) {
            saved[index].lastUsedAt = now
            let updated = saved[index]
            saved.sort { ($0.lastTouched, $1.id) > ($1.lastTouched, $0.id) }
            onChange?()
            enqueuePersist { [db] in
                try? await db.saveSavedWorkout(updated, markDirty: true)
                await MainActor.run { SyncCoordinator.shared.scheduleDebouncedPush() }
            }
            sync()
        } else {
            let removedIDs = recent.filter { $0.workout == workout }.map(\.id)
            recent.removeAll { $0.workout == workout }
            let item = RecentWorkout(id: UUID().uuidString.lowercased(), workout: workout, usedAt: now)
            recent.insert(item, at: 0)
            recent = Array(recent.prefix(Self.maxRecent))
            onChange?()
            enqueuePersist { [db] in
                for rid in removedIDs { try? await db.deleteRecentWorkout(id: rid) }
                try? await db.saveRecentWorkout(item, maxCount: Self.maxRecent)
            }
        }
    }

    /// After the athlete deleted everything.
    func removeAll() {
        let savedIDs = saved.map(\.id)
        let recentIDs = recent.map(\.id)
        saved = []
        recent = []
        onChange?()
        enqueuePersist { [db] in
            for id in savedIDs { try? await db.deleteSavedWorkout(id: id, recordTombstone: false) }
            for id in recentIDs { try? await db.deleteRecentWorkout(id: id) }
        }
    }

    // MARK: Optional Server Bridge

    func connect(to _: URL, _ remote: Remote) {
        self.remote = remote
        sync()
    }

    func disconnect() {
        remote = nil
    }

    func sync() {
        guard remote != nil else { return }
        needsSync = true
        guard syncing == nil else { return }
        syncing = Task {
            while needsSync, let remote {
                needsSync = false
                do {
                    let theirs = try await remote.list()
                    for item in theirs {
                        try? await db.saveSavedWorkout(item, markDirty: false)
                    }
                    await reloadFromDatabase()
                } catch {
                    Self.log.info("Couldn't sync saved workouts directly: \(error.localizedDescription)")
                }
            }
            syncing = nil
        }
    }

    func finishSync() async { await syncing?.value }

    // MARK: The watch

    /// What the watch offers to start: the last used first, or the starters while there's nothing else.
    func watchPlans(courses: [Course] = []) -> [WatchPlan] {
        let own = saved.map { (id: $0.id, workout: $0.workout, used: $0.lastTouched) }
            + recent.map { (id: $0.id, workout: $0.workout, used: $0.usedAt) }
        let shown = own.isEmpty
            ? WorkoutTemplate.starters.enumerated().map { (id: "starter-\($0.offset)", workout: $0.element) }
            : own.sorted { $0.used > $1.used }.prefix(Self.maxOnWatch).map { (id: $0.id, workout: $0.workout) }
        var bytes = 0
        return shown.map { item in
            item.workout.watchPlan(id: item.id, date: "", course: courses.first { $0.id == item.workout.courseId })
        }.prefix { plan in
            bytes += (try? JSONEncoder().encode(plan).count) ?? 0
            return bytes <= Self.maxWatchBytes
        }
    }
}
