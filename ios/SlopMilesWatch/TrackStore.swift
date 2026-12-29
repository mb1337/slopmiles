import Foundation
import Observation

/// The athlete's saved tracks, which the iPhone sends.
@Observable
final class TrackStore {
    static let shared = TrackStore()

    var tracks: [Track] { PhoneLink.shared.book?.tracks ?? [] }
    /// The lane last run in.
    var lane: Int {
        didSet { UserDefaults.standard.set(lane, forKey: "lane") }
    }

    private init() {
        lane = max(1, UserDefaults.standard.integer(forKey: "lane"))
    }

    /// The saved track the runner is at, if any.
    func track(near point: Coordinate, within meters: Double = 250) -> Track? {
        tracks.filter { $0.distance(from: point) < meters }.min { $0.distance(from: point) < $1.distance(from: point) }
    }

    /// The track to run a plan on. A warm-up often starts at home, so for one that's planned on a
    /// track the only one saved will do.
    func track(for plan: RunPlan?, near point: Coordinate?) -> Track? {
        if let near = point.flatMap({ track(near: $0) }) { return near }
        return plan?.isTrack == true && tracks.count == 1 ? tracks.first : nil
    }
}
