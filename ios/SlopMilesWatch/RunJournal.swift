import CoreLocation
import Foundation
import HealthKit
import OSLog

/// Everything needed to carry on with a workout after the app was stopped in the middle of it.
struct RunJournal: Codable {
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

    private static let file = URL.documentsDirectory.appending(path: "run.json")
    static var exists: Bool { FileManager.default.fileExists(atPath: file.path) }

    static func load() -> RunJournal? {
        (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(RunJournal.self, from: $0) }
    }

    func save() { try? JSONEncoder().encode(self).write(to: Self.file, options: .atomic) }

    static func delete() {
        try? FileManager.default.removeItem(at: file)
        RouteLog.delete()
    }
}

/// The route so far, in a file that only grows. It goes to Health in one piece at the end, so a
/// crash can't lose the first half of it.
enum RouteLog {
    private static let file = URL.documentsDirectory.appending(path: "route.bin")
    private static let fields = 10

    static func append(_ locations: [CLLocation]) {
        guard !locations.isEmpty else { return }
        let values = locations.flatMap {
            [$0.timestamp.timeIntervalSince1970, $0.coordinate.latitude, $0.coordinate.longitude, $0.altitude,
             $0.horizontalAccuracy, $0.verticalAccuracy, $0.course, $0.courseAccuracy, $0.speed, $0.speedAccuracy]
        }
        let data = values.withUnsafeBufferPointer { Data(buffer: $0) }
        if let handle = try? FileHandle(forWritingTo: file) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: data)
        } else {
            try? data.write(to: file)
        }
    }

    static func load() -> [CLLocation] { load(from: file) }

    fileprivate static func load(from file: URL) -> [CLLocation] {
        guard let data = try? Data(contentsOf: file) else { return [] }
        let size = MemoryLayout<Double>.size
        let values = (0..<data.count / size).map { index in
            data.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: index * size, as: Double.self) }
        }
        return stride(from: 0, to: values.count - values.count % fields, by: fields).map { at in
            CLLocation(
                coordinate: CLLocationCoordinate2D(latitude: values[at + 1], longitude: values[at + 2]),
                altitude: values[at + 3], horizontalAccuracy: values[at + 4], verticalAccuracy: values[at + 5],
                course: values[at + 6], courseAccuracy: values[at + 7], speed: values[at + 8],
                speedAccuracy: values[at + 9], timestamp: Date(timeIntervalSince1970: values[at])
            )
        }
    }

    static func delete() { try? FileManager.default.removeItem(at: file) }

    /// Puts the route aside for the workout that began at `start`.
    static func keep(forWorkoutAt start: Date) {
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

/// Routes Health wouldn't take because it isn't allowed to save them. They wait on the watch, and join
/// their workouts once it is.
enum KeptRoutes {
    fileprivate static let folder = URL.documentsDirectory.appending(path: "routes")
    fileprivate static let log = Logger(subsystem: "app.slopmiles.watch", category: "routes")
    private static var isAdding = false

    /// Named by when the workout began, since Health doesn't always say which one it saved.
    fileprivate static func file(forWorkoutAt start: Date) -> URL {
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
        let route = RouteLog.load(from: file).filter { $0.timestamp <= workout.endDate }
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
