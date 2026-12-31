import CoreLocation
import Foundation
import Observation

/// GPS fixes, for the route and the track's lines.
@Observable
final class LocationFeed: NSObject {
    static let shared = LocationFeed()

    /// Good enough to start a run with. Observed by pre-run UI instead of raw 1 Hz fixes.
    private(set) var isReady = false
    /// Coarse recent position for track auto-detection; updates only when nil↔present or moved ≥ 25 m.
    private(set) var recentPoint: Coordinate?
    private(set) var isDenied = false
    /// Called with every new batch while a run records.
    @ObservationIgnored var onFixes: (([CLLocation]) -> Void)?
    @ObservationIgnored private var last: CLLocation?
    @ObservationIgnored private let manager = CLLocationManager()
    @ObservationIgnored private var isOn = false
    @ObservationIgnored private var readyExpiry: Task<Void, Never>?
    @ObservationIgnored private var recentExpiry: Task<Void, Never>?

    /// The latest valid fix if it's still fresh, so yesterday's track isn't picked up after waking.
    var recent: CLLocation? {
        guard let last, last.horizontalAccuracy >= 0, last.timestamp.timeIntervalSinceNow > -60 else { return nil }
        return last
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
        readyExpiry?.cancel()
        readyExpiry = nil
        if isReady { isReady = false }
        manager.stopUpdatingLocation()
        manager.allowsBackgroundLocationUpdates = false
    }

    private func record(_ latest: CLLocation) {
        last = latest
        let age = -latest.timestamp.timeIntervalSinceNow
        let valid = latest.horizontalAccuracy >= 0
        if valid, age < 60 {
            let point = latest.point
            if recentPoint.map({ $0.distance(to: point) >= 25 }) ?? true {
                recentPoint = point
            }
            scheduleRecentExpiry(after: max(1, 60 - age))
        } else if recentPoint != nil {
            recentPoint = nil
        }

        let readyNow = valid && latest.horizontalAccuracy > 0 && latest.horizontalAccuracy <= 15 && age < 10
        if isReady != readyNow { isReady = readyNow }
        if readyNow {
            scheduleReadyExpiry(after: max(0.5, 10 - age))
        } else {
            readyExpiry?.cancel()
            readyExpiry = nil
        }
    }

    private func scheduleReadyExpiry(after seconds: Double) {
        readyExpiry?.cancel()
        readyExpiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self else { return }
            if let last = self.last,
               last.horizontalAccuracy > 0, last.horizontalAccuracy <= 15,
               last.timestamp.timeIntervalSinceNow > -10 {
                return
            }
            if self.isReady { self.isReady = false }
        }
    }

    private func scheduleRecentExpiry(after seconds: Double) {
        recentExpiry?.cancel()
        recentExpiry = Task { [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            guard !Task.isCancelled, let self else { return }
            if self.recent == nil, self.recentPoint != nil { self.recentPoint = nil }
        }
    }
}

extension LocationFeed: CLLocationManagerDelegate {
    // Core Location calls these on the thread the manager was made on, which is the main one.
    nonisolated func locationManager(_: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated {
            if let latest = locations.last { record(latest) }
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
