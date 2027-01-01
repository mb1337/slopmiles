import CoreLocation
import Foundation

/// A workout the SlopMiles watch app recorded, as Apple Health has it, ready to become a file for Strava.
nonisolated struct WatchRecording: Sendable {
    /// Seconds since the start, and how long the sample covers.
    typealias Sample = (t: Double, span: Double, v: Double)

    var id: UUID
    var title: String?
    /// The steps that were done, a line each (`DoneSteps`). Nil without any, or from an older watch app.
    var doneSteps: String?
    var isRun: Bool
    var isIndoor: Bool
    var start: Date
    var duration: TimeInterval
    /// In seconds since the start, in time order.
    var pauses: [ClosedRange<TimeInterval>] = []
    /// When each step of the workout began, in seconds since the start.
    var stepStarts: [TimeInterval] = []
    /// Meters covered in each sample.
    var distance: [Sample] = []
    var heartRate: [Sample] = []
    /// Steps taken in each sample.
    var steps: [Sample] = []
    var kilocalories: Double = 0
    var locations: [CLLocation] = []
    /// What Health says the whole workout came to, to tell when its samples aren't all there.
    var totalMeters: Double = 0
    var hasHeartRate = false

    /// The workout can get to the iPhone before its samples and route do. Strava keeps the first file it gets,
    /// so one sent too early would stay without its map.
    var isComplete: Bool {
        if hasHeartRate, heartRate.isEmpty { return false }
        guard isRun else { return true }
        if distance.reduce(0, { $0 + $1.v }) < totalMeters * 0.95 { return false }
        return isIndoor || !locations.isEmpty
    }

    /// `external_id` on Strava.
    var fileName: String { "slopmiles-\(id.uuidString.lowercased()).tcx" }
}

// MARK: The file

nonisolated extension WatchRecording {
    private struct Point {
        var t: TimeInterval
        var location: CLLocation?
    }

    /// Without a route, a point this often (seconds).
    private static let spacing: TimeInterval = 5
    /// A reading further away than this (seconds) says nothing about the moment.
    private static let maxAge: TimeInterval = 20

    /// The workout as TCX, with a lap for each of its steps. What was recorded while it was paused is left out.
    func tcx() -> Data {
        let running = RunningTotal(distance)
        let beats = Readings(heartRate.map { ($0.t, $0.v) })
        // TCX counts one foot.
        let cadence = Readings(steps.compactMap { $0.span >= 1 ? ($0.t + $0.span / 2, $0.v / $0.span * 60 / 2) : nil })
        let points = points
        let begins = lapStarts
        let moving = max(1, movingTime(from: 0, to: duration))

        var xml = """
        <?xml version="1.0" encoding="UTF-8"?>
        <TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
        <Activities><Activity Sport="\(isRun ? "Running" : "Other")"><Id>\(time(0))</Id>

        """
        var next = points.startIndex
        for (index, from) in begins.enumerated() {
            let isLast = index == begins.count - 1
            let to = isLast ? duration : begins[index + 1]
            let seconds = movingTime(from: from, to: to)
            xml += """
            <Lap StartTime="\(time(from))"><TotalTimeSeconds>\(number(seconds, 1))</TotalTimeSeconds>\
            <DistanceMeters>\(number(running.meters(at: to) - running.meters(at: from), 1))</DistanceMeters>\
            <Calories>\(Int((kilocalories * seconds / moving).rounded()))</Calories>\
            <Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod>

            """
            var track = ""
            var last: TimeInterval?
            while next < points.endIndex, isLast || points[next].t < to {
                let point = points[next]
                // A new track after each pause, so the gap isn't taken for very slow running.
                if let last, pauses.contains(where: { $0.lowerBound >= last && $0.upperBound <= point.t }) {
                    track += "</Track><Track>\n"
                }
                track += trackpoint(point, running: running, beats: beats, cadence: cadence)
                last = point.t
                next += 1
            }
            if !track.isEmpty { xml += "<Track>\n\(track)</Track>" }
            xml += "</Lap>\n"
        }
        // "with barometer" has Strava use the watch's elevation in place of its own map's.
        xml += """
        <Creator xsi:type="Device_t"><Name>SlopMiles Apple Watch with barometer</Name><UnitId>0</UnitId><ProductID>0</ProductID>\
        <Version><VersionMajor>1</VersionMajor><VersionMinor>0</VersionMinor></Version></Creator>
        </Activity></Activities></TrainingCenterDatabase>
        """
        return Data(xml.utf8)
    }

    /// In time order, one for each moment, and none from a pause.
    private var points: [Point] {
        let fixes = locations.filter {
            $0.horizontalAccuracy >= 0 && $0.horizontalAccuracy <= RunRoute.maxHorizontalAccuracy
                && CLLocationCoordinate2DIsValid($0.coordinate)
        }
        let all = fixes.isEmpty
            ? (Array(stride(from: 0, to: duration, by: Self.spacing)) + lapStarts + pauses.flatMap { [$0.lowerBound, $0.upperBound] } + [duration])
                .map { Point(t: $0) }
            : fixes.map { Point(t: $0.timestamp.timeIntervalSince(start), location: $0) }
        var kept: [Point] = []
        for point in all.sorted(by: { $0.t < $1.t }) where point.t >= 0 && point.t <= duration {
            guard !pauses.contains(where: { $0.lowerBound < point.t && point.t < $0.upperBound }) else { continue }
            if let last = kept.last, point.t - last.t < 0.5 { continue }
            kept.append(point)
        }
        return kept
    }

    private var lapStarts: [TimeInterval] {
        var starts: [TimeInterval] = [0]
        for step in stepStarts.sorted() where step - starts[starts.count - 1] >= 1 && duration - step >= 1 { starts.append(step) }
        return starts
    }

    private func movingTime(from: TimeInterval, to: TimeInterval) -> TimeInterval {
        pauses.reduce(to - from) { $0 - max(0, min($1.upperBound, to) - max($1.lowerBound, from)) }
    }

    private func trackpoint(_ point: Point, running: RunningTotal, beats: Readings, cadence: Readings) -> String {
        var xml = "<Trackpoint><Time>\(time(point.t))</Time>"
        if let location = point.location {
            xml += "<Position><LatitudeDegrees>\(number(location.coordinate.latitude, 7))</LatitudeDegrees>"
                + "<LongitudeDegrees>\(number(location.coordinate.longitude, 7))</LongitudeDegrees></Position>"
            if location.verticalAccuracy >= 0 { xml += "<AltitudeMeters>\(number(location.altitude, 1))</AltitudeMeters>" }
        }
        if !running.isEmpty { xml += "<DistanceMeters>\(number(running.meters(at: point.t), 1))</DistanceMeters>" }
        if let beats = beats.value(at: point.t, within: Self.maxAge) {
            xml += "<HeartRateBpm><Value>\(Int(beats.rounded()))</Value></HeartRateBpm>"
        }
        if isRun, let cadence = cadence.value(at: point.t, within: Self.maxAge) {
            xml += "<Extensions><TPX xmlns=\"http://www.garmin.com/xmlschemas/ActivityExtension/v2\">"
                + "<RunCadence>\(Int(cadence.rounded()))</RunCadence></TPX></Extensions>"
        }
        return xml + "</Trackpoint>\n"
    }

    private func time(_ t: TimeInterval) -> String {
        start.addingTimeInterval(t).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }

    /// With a decimal point whatever the language.
    private func number(_ value: Double, _ digits: Int) -> String { String(format: "%.\(digits)f", value) }
}

/// Meters so far, spread evenly over the time of each sample.
private nonisolated struct RunningTotal {
    private var times: [Double] = []
    private var totals: [Double] = []

    var isEmpty: Bool { times.isEmpty }

    init(_ samples: [WatchRecording.Sample]) {
        var total = 0.0
        for sample in samples.sorted(by: { $0.t < $1.t }) {
            let from = max(sample.t, times.last ?? 0)
            times.append(from)
            totals.append(total)
            total += sample.v
            times.append(max(from, sample.t + sample.span))
            totals.append(total)
        }
    }

    func meters(at t: Double) -> Double {
        guard let first = times.first, t > first else { return 0 }
        let next = times.partitioningIndex { $0 >= t }
        guard next < times.count else { return totals[totals.count - 1] }
        let (a, b) = (times[next - 1], times[next])
        return b > a ? totals[next - 1] + (totals[next] - totals[next - 1]) * (t - a) / (b - a) : totals[next]
    }
}

private nonisolated struct Readings {
    private let times: [Double]
    private let values: [Double]

    init(_ readings: [(Double, Double)]) {
        let sorted = readings.sorted { $0.0 < $1.0 }
        times = sorted.map(\.0)
        values = sorted.map(\.1)
    }

    /// The nearest reading.
    func value(at t: Double, within age: Double) -> Double? {
        let next = times.partitioningIndex { $0 >= t }
        let nearest = [next - 1, next].filter(times.indices.contains).min { abs(times[$0] - t) < abs(times[$1] - t) }
        return nearest.flatMap { abs(times[$0] - t) <= age ? values[$0] : nil }
    }
}

private nonisolated extension [Double] {
    /// The first index whose value matches, in an array where all that match are at the end.
    func partitioningIndex(where matches: (Double) -> Bool) -> Int {
        var (low, high) = (0, count)
        while low < high {
            let middle = low + (high - low) / 2
            if matches(self[middle]) { high = middle } else { low = middle + 1 }
        }
        return low
    }
}
