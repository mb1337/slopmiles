import CoreLocation
import Foundation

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

    static func load() -> [CLLocation] {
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
}
