import Foundation
import Observation

/// The athlete's saved tracks. They stay on the watch.
@Observable
final class TrackStore {
    static let shared = TrackStore()

    private(set) var tracks: [Track]
    /// The lane last run in.
    var lane: Int {
        didSet { UserDefaults.standard.set(lane, forKey: "lane") }
    }

    private init() {
        tracks = UserDefaults.standard.data(forKey: "tracks")
            .flatMap { try? JSONDecoder().decode([Track].self, from: $0) } ?? []
        lane = max(1, UserDefaults.standard.integer(forKey: "lane"))
    }

    func save(_ track: Track) {
        tracks.removeAll { $0.id == track.id }
        tracks.append(track)
        store()
    }

    func delete(_ track: Track) {
        tracks.removeAll { $0.id == track.id }
        store()
    }

    /// The saved track the runner is at, if any.
    func track(near point: Coordinate) -> Track? {
        tracks.filter { $0.distance(from: point) < 250 }.min { $0.distance(from: point) < $1.distance(from: point) }
    }

    private func store() {
        UserDefaults.standard.set(try? JSONEncoder().encode(tracks), forKey: "tracks")
    }
}
