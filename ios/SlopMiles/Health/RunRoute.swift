import CoreLocation
import MapKit

/// Where a run went, read from Apple Health to draw its map. It stays on this phone: route
/// coordinates never go to the server, so this is deliberately not `Codable`. (Only Strava gets them, straight from
/// Health, for workouts from the watch app once the athlete connects it: `WatchRecording`.)
nonisolated struct RunRoute: Sendable {
    struct Point: Sendable {
        /// Seconds since the workout started, pauses included.
        var offset: TimeInterval
        /// Meters along the route, leaving out the gaps between segments.
        var distance: CLLocationDistance
        var coordinate: CLLocationCoordinate2D
        var altitude: CLLocationDistance?
    }

    /// A point of the elevation graph, in meters.
    struct ElevationSample: Sendable, Hashable {
        var distance: CLLocationDistance
        var altitude: CLLocationDistance
    }

    /// How the run was going at one place, for coloring the line.
    struct EffortSample: Sendable, Hashable {
        var distance: CLLocationDistance
        /// Meters per second.
        var speed: Double?
        var heartRate: Double?
        var altitude: CLLocationDistance?
    }

    /// Unbroken stretches of the run, in time order. The line isn't drawn across the gaps between them.
    let segments: [[Point]]
    /// When the watch was paused, in seconds since the workout started, in time order.
    let pauses: [ClosedRange<TimeInterval>]
    /// Smoothed elevation along each segment, for the graph. Empty when the watch recorded none.
    let elevation: [[ElevationSample]]
    /// Evenly spaced along each of `segments`, both ends included.
    private(set) var efforts: [[EffortSample]] = []
    /// `[secondsSinceStart, bpm]` pairs, in time order.
    let heartRate: HealthSeriesPoints
    /// The watch's running total of meters by seconds of running, so a pause takes no time.
    private let distanceByMovingTime: [(seconds: TimeInterval, meters: Double)]
    /// Precomputed immutable geometry so replay frames never rescan every GPS point.
    let startToFinish: CLLocationDistance
    let extent: CLLocationDistance
    let mapRect: MKMapRect

    /// Fixes less certain than this (meters) are left out.
    static let maxHorizontalAccuracy: CLLocationAccuracy = 50
    /// Fixes closer than this (meters) to the last one add nothing visible to the line.
    static let minSpacing: CLLocationDistance = 3
    /// A gap this long (seconds) and this far (meters) starts a new segment, such as a paused
    /// watch carried across town. Shorter ones (a tunnel, a stop at a crossing) stay joined.
    static let gapSeconds: TimeInterval = 60
    static let gapMeters: CLLocationDistance = 200

    /// `heartRate` and `distance` (a running total) are `[secondsSinceStart, value]` pairs in time
    /// order. Nil when there aren't enough good fixes to draw a line.
    init?(
        locations: [CLLocation],
        workoutStart: Date,
        pauses: [ClosedRange<TimeInterval>] = [],
        heartRate: HealthSeriesPoints = [],
        distance watchDistance: HealthSeriesPoints = []
    ) {
        let fixes = locations
            .filter {
                $0.horizontalAccuracy >= 0 && $0.horizontalAccuracy <= Self.maxHorizontalAccuracy
                    && CLLocationCoordinate2DIsValid($0.coordinate)
            }
            .sorted { $0.timestamp < $1.timestamp }

        var distance = 0.0
        var segmentStartDistance = 0.0
        func point(_ fix: CLLocation) -> Point {
            Point(
                offset: fix.timestamp.timeIntervalSince(workoutStart),
                distance: distance,
                coordinate: fix.coordinate,
                altitude: fix.verticalAccuracy >= 0 ? fix.altitude : nil
            )
        }
        var segments: [[Point]] = []
        var current: [Point] = []
        var lastKept: CLLocation?
        var previous: CLLocation?
        /// Ends the segment on its last fix, even one too close to the last kept to be added before.
        func finishSegment() {
            if let previous, let lastKept, previous !== lastKept {
                distance += previous.distance(from: lastKept)
                current.append(point(previous))
            }
            if current.count > 1, distance > segmentStartDistance { segments.append(current) }
            current = []
            lastKept = nil
            segmentStartDistance = distance
        }
        for fix in fixes {
            if let previous,
               fix.timestamp.timeIntervalSince(previous.timestamp) > Self.gapSeconds,
               fix.distance(from: previous) > Self.gapMeters {
                finishSegment()
            }
            let moved = lastKept.map { fix.distance(from: $0) }
            if moved.map({ $0 >= Self.minSpacing }) ?? true {
                distance += moved ?? 0
                current.append(point(fix))
                lastKept = fix
            }
            previous = fix
        }
        finishSegment()
        guard !segments.isEmpty else { return nil }
        self.segments = segments
        self.pauses = pauses
        elevation = Self.elevationProfile(of: segments)
        self.heartRate = heartRate
        distanceByMovingTime = watchDistance.map { (Self.movingTime(at: $0[0], pauses: pauses), $0[1]) }

        let startCoord = segments[0][0].coordinate
        let finishCoord = segments[segments.count - 1].last?.coordinate ?? startCoord
        startToFinish = MKMapPoint(startCoord).distance(to: MKMapPoint(finishCoord))
        var rect = MKMapRect.null
        for segment in segments {
            for pt in segment {
                rect = rect.union(MKMapRect(origin: MKMapPoint(pt.coordinate), size: MKMapSize(width: 0, height: 0)))
            }
        }
        extent = MKMapPoint(x: rect.minX, y: rect.minY).distance(to: MKMapPoint(x: rect.maxX, y: rect.maxY))
        // At least 300 m across, so laps of a track or a short run don't fill the map with one block.
        let minimum = 300 * MKMapPointsPerMeterAtLatitude(startCoord.latitude)
        let padding = max(rect.width, rect.height) * 0.15
        mapRect = rect.insetBy(
            dx: -max(padding, (minimum - rect.width) / 2),
            dy: -max(padding, (minimum - rect.height) / 2)
        )

        efforts = effortProfile()
    }

    var start: CLLocationCoordinate2D { segments[0][0].coordinate }
    var finish: CLLocationCoordinate2D { segments[segments.count - 1].last?.coordinate ?? start }

    // MARK: Parts of the run

    /// When a segment, lap or split ran, in seconds since the workout started. Their durations
    /// leave out pauses, as the server computes them, so the pauses are added back here.
    func window(of row: BreakdownRow) -> ClosedRange<TimeInterval> {
        let from = switch row.start {
        case .elapsed(let seconds): seconds
        case .moving(let seconds): offset(afterMoving: seconds, from: 0)
        }
        return from...max(from, offset(afterMoving: row.seconds, from: from))
    }

    /// The offset reached after `seconds` of moving time from `start`, skipping pauses.
    private func offset(afterMoving seconds: TimeInterval, from start: TimeInterval) -> TimeInterval {
        var end = start + seconds
        for pause in pauses where pause.upperBound > start {
            guard pause.lowerBound < end else { break }
            end += pause.upperBound - max(pause.lowerBound, start)
        }
        return end
    }

    /// Whether any of the route was recorded during `window`.
    func covers(_ window: ClosedRange<TimeInterval>) -> Bool {
        guard window.upperBound > window.lowerBound else { return false }
        return segments.contains { $0[0].offset < window.upperBound && $0[$0.count - 1].offset > window.lowerBound }
    }

    /// The part of the route run during `window`, cut to its exact ends.
    func part(in window: ClosedRange<TimeInterval>) -> [[Point]] {
        guard window.upperBound > window.lowerBound else { return [] }
        return segments.compactMap { segment in
            var part: [Point] = []
            for (a, b) in zip(segment, segment.dropFirst()) where b.offset > window.lowerBound && a.offset < window.upperBound {
                if part.isEmpty { part.append(Self.point(at: max(a.offset, window.lowerBound), from: a, to: b)) }
                part.append(Self.point(at: min(b.offset, window.upperBound), from: a, to: b))
            }
            return part.count > 1 ? part : nil
        }
    }

    /// Where the runner was between two neighboring fixes. They are close enough for a straight line.
    private static func point(at offset: TimeInterval, from a: Point, to b: Point) -> Point {
        guard offset > a.offset else { return a }
        guard offset < b.offset else { return b }
        return point(between: a, and: b, fraction: (offset - a.offset) / (b.offset - a.offset))
    }

    private static func point(between a: Point, and b: Point, fraction: Double) -> Point {
        func between(_ a: Double, _ b: Double) -> Double { a + (b - a) * fraction }
        return Point(
            offset: between(a.offset, b.offset),
            distance: between(a.distance, b.distance),
            coordinate: CLLocationCoordinate2D(
                latitude: between(a.coordinate.latitude, b.coordinate.latitude),
                longitude: between(a.coordinate.longitude, b.coordinate.longitude)
            )
        )
    }

    // MARK: One moment of the run

    /// Pace is averaged over this many seconds of running, since single readings jump around.
    private static let paceWindow = 30.0
    /// A heart rate reading further away than this (seconds) says nothing about the moment.
    private static let maxHeartRateAge = 30.0

    /// Lowest index in a sorted array where `predicate` is true, or `array.count` if none.
    private static func lowerBound<T>(_ array: [T], where predicate: (T) -> Bool) -> Int {
        var lo = 0, hi = array.count
        while lo < hi {
            let mid = lo + (hi - lo) / 2
            if predicate(array[mid]) { hi = mid } else { lo = mid + 1 }
        }
        return lo
    }

    /// Where the runner was after `distance` meters of the route.
    func point(atDistance distance: CLLocationDistance) -> Point? {
        guard let segment = segments.first(where: { $0[$0.count - 1].distance >= distance }) ?? segments.last else {
            return segments.last?.last
        }
        let next = Self.lowerBound(segment) { $0.distance >= distance }
        guard next < segment.count else { return segment.last }
        guard next > 0, segment[next].distance > segment[next - 1].distance else { return segment[next] }
        let (a, b) = (segment[next - 1], segment[next])
        return Self.point(between: a, and: b, fraction: (distance - a.distance) / (b.distance - a.distance))
    }

    /// How the run was going after `distance` meters of the route, between its samples.
    func moment(atDistance distance: CLLocationDistance) -> EffortSample? {
        guard let line = efforts.first(where: { $0[$0.count - 1].distance >= distance }) ?? efforts.last else {
            return efforts.last?.last
        }
        let next = Self.lowerBound(line) { $0.distance >= distance }
        guard next < line.count else { return line.last }
        guard next > 0, line[next].distance > line[next - 1].distance else { return line[next] }
        let (a, b) = (line[next - 1], line[next])
        let fraction = (distance - a.distance) / (b.distance - a.distance)
        func between(_ a: Double?, _ b: Double?) -> Double? {
            if let a, let b { a + (b - a) * fraction } else { a ?? b }
        }
        return EffortSample(
            distance: distance, speed: between(a.speed, b.speed),
            heartRate: between(a.heartRate, b.heartRate), altitude: between(a.altitude, b.altitude)
        )
    }

    /// Beats per minute at `offset`.
    func heartRate(at offset: TimeInterval) -> Double? {
        guard !heartRate.isEmpty else { return nil }
        let idx = Self.lowerBound(heartRate) { $0[0] >= offset }
        let candidate: [Double]
        if idx == 0 {
            candidate = heartRate[0]
        } else if idx >= heartRate.count {
            candidate = heartRate[heartRate.count - 1]
        } else {
            let before = heartRate[idx - 1], after = heartRate[idx]
            candidate = abs(before[0] - offset) <= abs(after[0] - offset) ? before : after
        }
        guard abs(candidate[0] - offset) <= Self.maxHeartRateAge else { return nil }
        return candidate[1]
    }

    /// Meters per second around `offset`, from the watch's distance as in the splits. Pauses don't slow it down.
    func speed(at offset: TimeInterval) -> Double? {
        guard let end = distanceByMovingTime.last?.seconds else { return nil }
        let moment = min(Self.movingTime(at: offset, pauses: pauses), end)
        let from = max(0, moment - Self.paceWindow / 2)
        let to = min(end, moment + Self.paceWindow / 2)
        // Too little to go on.
        guard to - from >= Self.paceWindow / 3 else { return nil }
        let speed = (distance(afterMoving: to) - distance(afterMoving: from)) / (to - from)
        return speed > 0 ? speed : nil
    }

    private func distance(afterMoving seconds: TimeInterval) -> Double {
        let next = Self.lowerBound(distanceByMovingTime) { $0.seconds >= seconds }
        guard next < distanceByMovingTime.count else {
            return distanceByMovingTime.last?.meters ?? 0
        }
        let b = distanceByMovingTime[next]
        let a = next > 0 ? distanceByMovingTime[next - 1] : (seconds: 0, meters: 0)
        guard b.seconds > a.seconds else { return b.meters }
        return a.meters + (b.meters - a.meters) * (seconds - a.seconds) / (b.seconds - a.seconds)
    }

    /// Seconds of running up to `offset`.
    private static func movingTime(at offset: TimeInterval, pauses: [ClosedRange<TimeInterval>]) -> TimeInterval {
        pauses.reduce(offset) { $0 - max(0, min($1.upperBound, offset) - $1.lowerBound) }
    }

    /// Pace, heart rate and elevation at evenly spaced distances along each segment.
    private func effortProfile() -> [[EffortSample]] {
        let step = max((segments.last?.last?.distance ?? 0) / Self.elevationSampleCount, Self.minElevationSpacing)
        return segments.map { segment in
            let from = segment[0].distance, to = segment[segment.count - 1].distance
            let climb = elevation.first { $0[0].distance < to && $0[$0.count - 1].distance > from }
            var next = 1
            return (Array(stride(from: from, to: to, by: step)) + [to]).map { distance in
                while next < segment.count - 1, segment[next].distance < distance { next += 1 }
                let (a, b) = (segment[next - 1], segment[next])
                let fraction = b.distance > a.distance ? min(1, max(0, (distance - a.distance) / (b.distance - a.distance))) : 0
                let offset = Self.point(between: a, and: b, fraction: fraction).offset
                return EffortSample(
                    distance: distance, speed: speed(at: offset), heartRate: heartRate(at: offset),
                    altitude: climb.map { Self.elevation(at: distance, in: $0).altitude }
                )
            }
        }
    }

    // MARK: Elevation

    /// About this many samples across the run: smooth enough to read, still showing each hill.
    private static let elevationSampleCount = 200.0
    /// Samples are at least this far apart (meters), so short runs don't show GPS noise.
    private static let minElevationSpacing = 10.0

    /// Averages the altitude around evenly spaced distances along each segment.
    private static func elevationProfile(of segments: [[Point]]) -> [[ElevationSample]] {
        let step = max((segments.last?.last?.distance ?? 0) / elevationSampleCount, minElevationSpacing)
        return segments.compactMap { segment in
            let known = segment.compactMap { p in p.altitude.map { ElevationSample(distance: p.distance, altitude: $0) } }
            guard let first = known.first, let last = known.last, last.distance > first.distance else { return nil }
            var samples: [ElevationSample] = []
            var lower = 0
            for distance in Array(stride(from: first.distance, to: last.distance, by: step)) + [last.distance] {
                while known[lower].distance < distance - step, lower < known.count - 1 { lower += 1 }
                let near = known[lower...].prefix { $0.distance <= distance + step }
                // No altitude around here: the line runs straight across.
                guard !near.isEmpty else { continue }
                samples.append(.init(distance: distance, altitude: near.reduce(0) { $0 + $1.altitude } / Double(near.count)))
            }
            return samples.count > 1 ? samples : nil
        }
    }

    /// The elevation along `part` of the route.
    func elevation(of part: [[Point]]) -> [[ElevationSample]] {
        part.flatMap { points -> [[ElevationSample]] in
            guard let from = points.first?.distance, let to = points.last?.distance else { return [] }
            return elevation.compactMap { samples in
                guard let first = samples.first, let last = samples.last,
                      max(from, first.distance) < min(to, last.distance) else { return nil }
                let ends = [max(from, first.distance), min(to, last.distance)]
                let inside = samples.filter { $0.distance > ends[0] && $0.distance < ends[1] }
                return [Self.elevation(at: ends[0], in: samples)] + inside + [Self.elevation(at: ends[1], in: samples)]
            }
        }
    }

    /// The sample at `distance`, between its neighbors.
    private static func elevation(at distance: CLLocationDistance, in samples: [ElevationSample]) -> ElevationSample {
        let next = lowerBound(samples) { $0.distance >= distance }
        guard next < samples.count else { return samples[samples.count - 1] }
        guard next > 0, samples[next].distance > distance else { return samples[next] }
        let (a, b) = (samples[next - 1], samples[next])
        let fraction = (distance - a.distance) / (b.distance - a.distance)
        return ElevationSample(distance: distance, altitude: a.altitude + (b.altitude - a.altitude) * fraction)
    }
}
