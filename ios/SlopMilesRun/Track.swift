import Foundation

nonisolated struct Coordinate: Codable, Sendable, Hashable {
    var latitude: Double
    var longitude: Double

    /// Meters east and north of another point. Flat, which is plenty over a few hundred meters.
    func offset(from other: Coordinate) -> (x: Double, y: Double) {
        let perDegree = 111_320.0
        return (
            (longitude - other.longitude) * perDegree * cos(other.latitude * .pi / 180),
            (latitude - other.latitude) * perDegree
        )
    }

    func distance(to other: Coordinate) -> Double {
        let (x, y) = offset(from: other)
        return (x * x + y * y).squareRoot()
    }

    /// The middle of several fixes taken standing still. Nil without any.
    static func average(_ fixes: [Coordinate]) -> Coordinate? {
        guard !fixes.isEmpty else { return nil }
        // The median, so one wild fix doesn't drag it away.
        func median(_ values: [Double]) -> Double {
            let sorted = values.sorted()
            let middle = sorted.count / 2
            return sorted.count.isMultiple(of: 2) ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle]
        }
        return Coordinate(latitude: median(fixes.map(\.latitude)), longitude: median(fixes.map(\.longitude)))
    }
}

/// A 400 m track the athlete saved by two of its lines.
nonisolated struct Track: Codable, Sendable, Hashable, Identifiable {
    var id = UUID()
    var name: String
    /// The start/finish line.
    var start: Coordinate
    /// The 200 m line, on the other side.
    var half: Coordinate

    /// On a standard track the two lines are about 112 m apart, corner to corner.
    static let expectedGap = 95.0...130.0
    var gap: Double { start.distance(to: half) }
    var looksStandard: Bool { Self.expectedGap.contains(gap) }

    /// Half a lap in a lane, measured where a runner runs: lane 2 is 407 m around.
    static func halfLap(lane: Int) -> Double {
        lane <= 1 ? 200 : 200 + .pi * (Double(lane - 1) * 1.22 - 0.1)
    }

    func distance(from point: Coordinate) -> Double {
        min(start.distance(to: point), half.distance(to: point))
    }
}

/// Watches GPS fixes for the moment the runner passes a line of the track, or a mark of the course.
nonisolated struct LineWatcher: Codable, Sendable {
    struct Fix: Codable, Sendable {
        var seconds: Double
        var point: Coordinate
    }

    struct Crossing: Sendable, Hashable {
        /// Running time.
        var seconds: Double
        /// Which of the lines.
        var line: Int
    }

    private struct LastCrossing: Codable, Sendable {
        var seconds: Double
        var line: Int
    }

    let lines: [Coordinate]
    private var last: Fix?
    private var lastCrossing: LastCrossing?
    /// The line the runner is at, or a few steps from.
    private(set) var nearLine: Int?

    /// Room for the outer lanes and for GPS being off to the side.
    static let sideways = 20.0
    static let near = 15.0
    /// Someone walking about at the line isn't running over it.
    static let running = 1.8
    /// On a rest that ends at a line, walking up to it counts.
    static let walking = 0.7

    init(track: Track) { lines = [track.start, track.half] }
    init(course: Course) { lines = course.marks.map(\.point) }

    /// The closest line, when it's close enough to be standing at it.
    func line(at point: Coordinate) -> Int? {
        lines.indices.map { (line: $0, meters: lines[$0].distance(to: point)) }
            .filter { $0.meters <= Self.near }.min { $0.meters < $1.meters }?.line
    }

    /// Drops the previous fix after a pause so walking around while paused can't look like a run
    /// over a line when the run resumes.
    mutating func reset() { last = nil }

    /// The line that was passed since the last fix, if one was, and when. The line runs across
    /// the way the runner is going, so it's passed when it changes from being ahead to being behind.
    mutating func add(_ point: Coordinate, at seconds: Double, slowest: Double = running) -> Crossing? {
        if let last, seconds <= last.seconds { return nil }
        nearLine = line(at: point)
        defer { last = Fix(seconds: seconds, point: point) }
        guard let last, seconds - last.seconds <= 5 else { return nil }
        let step = point.offset(from: last.point)
        let length = (step.x * step.x + step.y * step.y).squareRoot()
        guard length / (seconds - last.seconds) > slowest else { return nil }
        for (index, line) in lines.enumerated() {
            if let previous = lastCrossing, seconds - previous.seconds <= (previous.line == index ? 12 : 2) { continue }
            let toLine = line.offset(from: last.point)
            let along = (toLine.x * step.x + toLine.y * step.y) / length
            let across = abs(toLine.x * step.y - toLine.y * step.x) / length
            guard along >= 0, along < length, across <= Self.sideways else { continue }
            let crossing = last.seconds + (seconds - last.seconds) * along / length
            lastCrossing = LastCrossing(seconds: crossing, line: index)
            return Crossing(seconds: crossing, line: index)
        }
        return nil
    }
}
