import CoreLocation
import Foundation
import HealthKit
import OSLog

/// Reads and writes the journal and the route off the main thread, one at a time and in the order they were
/// asked for: a save can't land after the delete that follows it, and a read sees every write before it.
private nonisolated enum JournalDisk {
    private static let queue = DispatchQueue(label: "app.slopmiles.watch.journal", qos: .userInitiated)

    static func write(_ work: @escaping @Sendable () -> Void) { queue.async(execute: work) }

    static func run<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
        await withCheckedContinuation { continuation in
            queue.async { continuation.resume(returning: work()) }
        }
    }
}

/// Everything needed to carry on with a workout after the app was stopped in the middle of it.
nonisolated struct RunJournal: Codable, Sendable {
    var engine: RunEngine
    /// A strength workout instead of a run.
    var strength: StrengthEngine?
    var clock: RunClock
    var watcher: LineWatcher?
    /// Belt distance written to Health so far.
    var savedBelt = RunMark()
    /// Its steps and route are in Health already, and only the workout itself is left to finish.
    var hasAddedDetails = false
    /// Health wouldn't take the route, so it's kept on the watch once the workout is saved.
    var isRouteMissing: Bool?
    /// The runner hasn't got to the track yet.
    var looksForTrack: Bool?
    var shoe: WatchShoe?

    fileprivate static let file = URL.documentsDirectory.appending(path: "run.json")
    static var exists: Bool { FileManager.default.fileExists(atPath: file.path) }

    static func load() async -> RunJournal? {
        await JournalDisk.run {
            (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(RunJournal.self, from: $0) }
        }
    }

    func save() {
        JournalDisk.write { try? JSONEncoder().encode(self).write(to: Self.file, options: .atomic) }
    }

    static func delete() {
        JournalDisk.write {
            try? FileManager.default.removeItem(at: file)
            try? FileManager.default.removeItem(at: RouteLog.file)
        }
    }
}

/// The route so far, in a file that only grows. It goes to Health in one piece at the end, so a
/// crash can't lose the first half of it.
nonisolated enum RouteLog {
    fileprivate static let file = URL.documentsDirectory.appending(path: "route.bin")
    private static let fields = 10

    static func append(_ locations: [CLLocation]) {
        guard !locations.isEmpty else { return }
        var values: [Double] = []
        values.reserveCapacity(locations.count * fields)
        for loc in locations {
            values.append(loc.timestamp.timeIntervalSince1970)
            values.append(loc.coordinate.latitude)
            values.append(loc.coordinate.longitude)
            values.append(loc.altitude)
            values.append(loc.horizontalAccuracy)
            values.append(loc.verticalAccuracy)
            values.append(loc.course)
            values.append(loc.courseAccuracy)
            values.append(loc.speed)
            values.append(loc.speedAccuracy)
        }
        let data = values.withUnsafeBufferPointer { Data(buffer: $0) }
        JournalDisk.write {
            if let handle = try? FileHandle(forWritingTo: file) {
                defer { try? handle.close() }
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
            } else {
                try? data.write(to: file)
            }
        }
    }

    static func load() async -> [CLLocation] { await load(from: file) }

    fileprivate static func load(from file: URL) async -> [CLLocation] {
        await JournalDisk.run { read(file) }
    }

    private static func read(_ file: URL) -> [CLLocation] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        let strideBytes = MemoryLayout<Double>.size * fields
        let count = data.count / strideBytes
        guard count > 0 else { return [] }
        var locations: [CLLocation] = []
        locations.reserveCapacity(count)
        let doubleSize = MemoryLayout<Double>.size
        data.withUnsafeBytes { raw in
            for i in 0..<count {
                let base = i * strideBytes
                func field(_ offset: Int) -> Double {
                    raw.loadUnaligned(fromByteOffset: base + offset * doubleSize, as: Double.self)
                }
                locations.append(CLLocation(
                    coordinate: CLLocationCoordinate2D(latitude: field(1), longitude: field(2)),
                    altitude: field(3), horizontalAccuracy: field(4), verticalAccuracy: field(5),
                    course: field(6), courseAccuracy: field(7), speed: field(8),
                    speedAccuracy: field(9), timestamp: Date(timeIntervalSince1970: field(0))
                ))
            }
        }
        return locations
    }

    /// Puts the route aside for the workout that began at `start`.
    static func keep(forWorkoutAt start: Date) async {
        await JournalDisk.run {
            do {
                try FileManager.default.createDirectory(at: KeptRoutes.folder, withIntermediateDirectories: true)
                let kept = KeptRoutes.file(forWorkoutAt: start)
                try? FileManager.default.removeItem(at: kept)
                try FileManager.default.moveItem(at: file, to: kept)
            } catch {
                KeptRoutes.log.error("Couldn't keep the route: \(error)")
            }
        }
    }
}

/// Routes Health wouldn't take because it isn't allowed to save them. They wait on the watch, and join
/// their workouts once it is.
enum KeptRoutes {
    fileprivate nonisolated static let folder = URL.documentsDirectory.appending(path: "routes")
    fileprivate nonisolated static let log = Logger(subsystem: "app.slopmiles.watch", category: "routes")
    private static var isAdding = false

    /// Named by when the workout began, since Health doesn't always say which one it saved.
    fileprivate nonisolated static func file(forWorkoutAt start: Date) -> URL {
        folder.appending(path: "\(Int((start.timeIntervalSince1970 * 1000).rounded())).bin")
    }

    static func has(forWorkoutAt start: Date) -> Bool {
        FileManager.default.fileExists(atPath: file(forWorkoutAt: start).path)
    }

    static func addToHealth(_ store: HKHealthStore) async {
        guard !isAdding else { return }
        isAdding = true
        defer { isAdding = false }
        for file in (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? [] {
            guard let milliseconds = Double(file.deletingPathExtension().lastPathComponent) else { continue }
            let start = Date(timeIntervalSince1970: milliseconds / 1000)
            // The watch only holds on to recent workouts, so there's nothing left to add this one to.
            if start < store.earliestPermittedSampleDate() {
                try? FileManager.default.removeItem(at: file)
                continue
            }
            guard store.authorizationStatus(for: HKSeriesType.workoutRoute()) == .sharingAuthorized else { continue }
            do {
                if try await add(file, toWorkoutAt: start, in: store) { try FileManager.default.removeItem(at: file) }
            } catch {
                log.error("Couldn't add a kept route: \(error)")
            }
        }
    }

    /// False when Health doesn't have the workout, which may only be for now.
    private static func add(_ file: URL, toWorkoutAt start: Date, in store: HKHealthStore) async throws -> Bool {
        let isIts = NSCompoundPredicate(andPredicateWithSubpredicates: [
            HKQuery.predicateForSamples(withStart: start.addingTimeInterval(-1), end: start.addingTimeInterval(1), options: .strictStartDate),
            HKQuery.predicateForObjects(from: .default()),
        ])
        let workouts = HKSampleQueryDescriptor(predicates: [.workout(isIts)], sortDescriptors: [], limit: 1)
        guard let workout = try await workouts.result(for: store).first else { return false }
        // Added before, and the app was stopped before it could delete the file.
        let routes = HKSampleQueryDescriptor(
            predicates: [.workoutRoute(HKQuery.predicateForObjects(from: workout))], sortDescriptors: [], limit: 1
        )
        guard try await routes.result(for: store).isEmpty else { return true }
        let route = (await RouteLog.load(from: file)).filter { $0.timestamp <= workout.endDate }
        guard !route.isEmpty else { return true }
        let builder = HKWorkoutRouteBuilder(healthStore: store, device: .local())
        do {
            try await builder.insert(route)
            _ = try await builder.finishRoute(with: workout, metadata: nil)
        } catch {
            builder.discard()
            throw error
        }
        return true
    }
}

extension HKWorkoutRouteBuilder {
    func insert(_ route: [CLLocation]) async throws {
        for start in stride(from: 0, to: route.count, by: 500) {
            try await insertRouteData(Array(route[start..<min(start + 500, route.count)]))
        }
    }
}
