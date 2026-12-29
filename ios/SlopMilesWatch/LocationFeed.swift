import CoreLocation
import Foundation
import Observation

/// GPS fixes, for the route and the track's lines.
@Observable
final class LocationFeed: NSObject {
    static let shared = LocationFeed()

    private(set) var last: CLLocation?
    private(set) var isDenied = false
    /// Called with every new batch while a run records.
    @ObservationIgnored var onFixes: (([CLLocation]) -> Void)?
    /// True while measuring a track line, so lowering the wrist doesn't cut off GPS.
    @ObservationIgnored var isMeasuring = false
    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var isOn = false

    /// The latest valid fix if it's still fresh, so yesterday's track isn't picked up after waking.
    var recent: CLLocation? {
        guard let last, last.horizontalAccuracy >= 0, last.timestamp.timeIntervalSinceNow > -60 else { return nil }
        return last
    }

    /// Good enough to start a run or save a line with.
    var isReady: Bool {
        guard let last else { return false }
        return last.horizontalAccuracy > 0 && last.horizontalAccuracy <= 15 && last.timestamp.timeIntervalSinceNow > -10
    }

    override init() {
        super.init()
        manager.delegate = self
        manager.activityType = .fitness
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
    }

    func start(inBackground: Bool = false) {
        if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
        manager.allowsBackgroundLocationUpdates = inBackground
        guard !isOn else { return }
        isOn = true
        manager.startUpdatingLocation()
    }

    func stop() {
        isOn = false
        onFixes = nil
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
    }
}

extension LocationFeed: CLLocationManagerDelegate {
    // Core Location calls these on the thread the manager was made on, which is the main one.
    nonisolated func locationManager(_: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            last = locations.last
            onFixes?(locations)
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let status = manager.authorizationStatus
        MainActor.assumeIsolated { isDenied = status == .denied || status == .restricted }
    }

    nonisolated func locationManager(_: CLLocationManager, didFailWithError _: any Error) {}
}

extension CLLocation {
    var point: Coordinate { Coordinate(latitude: coordinate.latitude, longitude: coordinate.longitude) }
}
