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

/// The athlete's own workouts. They're kept in a file on the phone, so they work without a server and
/// offline. With a server, the saved ones are also kept there: changes go up, and its list comes back.
@Observable
final class WorkoutLibrary {
    /// What the server does with saved workouts. Each gives back the whole list.
    struct Remote {
        var list: () async throws -> [SavedWorkout]
        var put: (SavedWorkout) async throws -> [SavedWorkout]
        var delete: (String) async throws -> [SavedWorkout]
    }

    static let maxRecent = 10
    /// How many go to the watch, and how much of the size it takes at a time they can fill.
    nonisolated static let maxOnWatch = 20
    nonisolated static let maxWatchBytes = 60_000

    private nonisolated struct Contents: Codable {
        static let currentVersion = 1

        var version = Self.currentVersion
        var saved: [SavedWorkout] = []
        var recent: [RecentWorkout] = []
        /// The server the saved ones were last sent to.
        var server: String?
        /// Saved ones the server doesn't have as they are here.
        var unsent: Set<String> = []
        /// Deleted here, and maybe not yet there.
        var deleted: Set<String> = []
    }

    /// The most recently used or changed first.
    var saved: [SavedWorkout] { contents.saved }
    var recent: [RecentWorkout] { contents.recent }
    /// Why the workouts couldn't be read or kept, in words for the athlete.
    var problem: String?

    private var contents: Contents
    @ObservationIgnored private let file: URL
    @ObservationIgnored private var remote: Remote?
    @ObservationIgnored private var syncing: Task<Void, Never>?
    @ObservationIgnored private var needsSync = false
    /// The watch gets the new list.
    @ObservationIgnored var onChange: (() -> Void)?

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "workouts")

    init(file: URL = .applicationSupportDirectory.appending(path: "workouts.json")) {
        self.file = file
        do {
            contents = try JSONDecoder().decode(Contents.self, from: Data(contentsOf: file))
            // Written by a newer app: what this one doesn't know would be lost with the next change.
            if contents.version > Contents.currentVersion { setAside(copying: true) }
            contents.version = Contents.currentVersion
        } catch CocoaError.fileReadNoSuchFile {
            contents = Contents()
        } catch {
            Self.log.error("Couldn't read the workouts: \(error)")
            contents = Contents()
            setAside(copying: false)
            problem = String(localized: "Your saved workouts couldn't be read. The file was kept, so nothing is overwritten.")
        }
    }

    private func setAside(copying: Bool) {
        let kept = file.deletingLastPathComponent().appending(path: "workouts-\(Int(Date.now.timeIntervalSince1970)).json")
        do {
            if copying { try FileManager.default.copyItem(at: file, to: kept) } else { try FileManager.default.moveItem(at: file, to: kept) }
        } catch {
            Self.log.error("Couldn't set the workouts file aside: \(error)")
        }
    }

    private func change(_ edit: (inout Contents) -> Void) {
        edit(&contents)
        contents.saved.sort { ($0.lastTouched, $1.id) > ($1.lastTouched, $0.id) }
        do {
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(contents).write(to: file, options: .atomic)
        } catch {
            Self.log.error("Couldn't write the workouts: \(error)")
            problem = String(localized: "Your workouts couldn't be saved on this \(UIDevice.current.model): \(error.localizedDescription)")
        }
        onChange?()
    }

    /// As the server writes them, so they sort together.
    private static func timestamp(_ date: Date = .now) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    // MARK: Changing it

    func saved(id: String) -> SavedWorkout? { contents.saved.first { $0.id == id } }

    /// Saves a new workout. One that was only started before is no longer among the recent ones.
    @discardableResult
    func save(_ workout: WorkoutTemplate) -> SavedWorkout {
        let now = Self.timestamp()
        let used = contents.recent.first { $0.workout == workout }?.usedAt
        let saved = SavedWorkout(id: UUID().uuidString, workout: workout, createdAt: now, updatedAt: now, lastUsedAt: used)
        change {
            $0.saved.append(saved)
            $0.recent.removeAll { $0.workout == workout }
            $0.unsent.insert(saved.id)
        }
        sync()
        return saved
    }

    func update(id: String, _ workout: WorkoutTemplate) {
        guard let index = contents.saved.firstIndex(where: { $0.id == id }) else { return }
        change {
            $0.saved[index].workout = workout
            $0.saved[index].updatedAt = Self.timestamp()
            $0.unsent.insert(id)
        }
        sync()
    }

    func delete(id: String) {
        change {
            $0.saved.removeAll { $0.id == id }
            $0.unsent.remove(id)
            if $0.server != nil { $0.deleted.insert(id) }
        }
        sync()
    }

    func deleteRecent(id: String) { change { $0.recent.removeAll { $0.id == id } } }

    /// Remembers that a workout was started: a saved one moves up, and any other joins the recent ones.
    func markStarted(_ workout: WorkoutTemplate, savedID: String?) {
        let now = Self.timestamp()
        if let savedID, let index = contents.saved.firstIndex(where: { $0.id == savedID }) {
            change {
                $0.saved[index].lastUsedAt = now
                $0.unsent.insert(savedID)
            }
            sync()
        } else {
            change {
                $0.recent.removeAll { $0.workout == workout }
                $0.recent.insert(RecentWorkout(id: UUID().uuidString, workout: workout, usedAt: now), at: 0)
                $0.recent = Array($0.recent.prefix(Self.maxRecent))
            }
        }
    }

    /// After the athlete deleted everything on the server.
    func removeAll() {
        change { $0 = Contents(server: $0.server) }
    }

    // MARK: The server

    /// Keeps the saved workouts on this server from now on. What another one had, or what was made
    /// without a server, goes to this one.
    func connect(to server: URL, _ remote: Remote) {
        self.remote = remote
        if contents.server != server.absoluteString {
            change {
                $0.server = server.absoluteString
                $0.unsent = Set($0.saved.map(\.id))
                $0.deleted = []
            }
        }
        sync()
    }

    /// The workouts stay on the phone.
    func disconnect() { remote = nil }

    /// In the background. What doesn't get through is tried again with the next change or refresh.
    func sync() {
        needsSync = true
        guard syncing == nil else { return }
        syncing = Task {
            while needsSync, let remote {
                needsSync = false
                do { try await exchange(with: remote) } catch {
                    // Also a server from before saved workouts, which answers 404.
                    Self.log.info("Couldn't sync the workouts: \(error)")
                }
            }
            syncing = nil
        }
    }

    func finishSync() async { await syncing?.value }

    private func exchange(with remote: Remote) async throws {
        let server = contents.server
        /// The answer may come after the athlete paired with another server.
        func isCurrent() -> Bool { self.remote != nil && contents.server == server }

        for id in contents.deleted {
            _ = try await remote.delete(id)
            guard isCurrent() else { return }
            change { $0.deleted.remove(id) }
        }
        for id in contents.unsent {
            guard let sent = saved(id: id) else { continue }
            do {
                _ = try await remote.put(sent)
            } catch APIError.server(status: 400, let message) {
                // It stays on the phone, and doesn't keep the others from going.
                Self.log.error("The server refused a workout: \(message)")
                continue
            }
            guard isCurrent() else { return }
            // Unless it was changed in the meantime.
            if saved(id: id) == sent { change { $0.unsent.remove(id) } }
        }
        let theirs = try await remote.list()
        guard isCurrent() else { return }
        let mine = contents.saved.filter { contents.unsent.contains($0.id) }
        let merged = mine + theirs.filter { theirs in
            !contents.deleted.contains(theirs.id) && !mine.contains { $0.id == theirs.id }
        }
        if Set(merged) != Set(contents.saved) { change { $0.saved = merged } }
    }

    // MARK: The watch

    /// What the watch offers to start: the last used first, or the starters while there's nothing else.
    func watchPlans(courses: [Course] = []) -> [WatchPlan] {
        let own = contents.saved.map { (id: $0.id, workout: $0.workout, used: $0.lastTouched) }
            + contents.recent.map { (id: $0.id, workout: $0.workout, used: $0.usedAt) }
        let shown = own.isEmpty
            ? WorkoutTemplate.starters.enumerated().map { (id: "starter-\($0.offset)", workout: $0.element) }
            : own.sorted { $0.used > $1.used }.prefix(Self.maxOnWatch).map { (id: $0.id, workout: $0.workout) }
        var bytes = 0
        return shown.map { item in
            item.workout.watchPlan(id: item.id, date: "", course: courses.first { $0.id == item.workout.courseId })
        }.prefix { plan in
            // What's too large never arrives, and would take the week's plan with it.
            bytes += (try? JSONEncoder().encode(plan).count) ?? 0
            return bytes <= Self.maxWatchBytes
        }
    }
}
