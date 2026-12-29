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

/// A 400 m track the athlete saved by standing on two of its lines.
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

/// Watches GPS fixes for the moment the runner passes one of the track's lines.
nonisolated struct LineWatcher: Codable, Sendable {
    struct Fix: Codable, Sendable {
        var seconds: Double
        var point: Coordinate
    }

    let track: Track
    private var last: Fix?
    private var lastCrossing: Double?
    /// The runner is at one of the lines, or a few steps from it.
    private(set) var isNearLine = false

    /// Room for the outer lanes and for GPS being off to the side.
    static let sideways = 20.0
    static let near = 15.0
    /// Someone walking about at the line isn't running over it.
    static let running = 1.8
    /// On a rest that ends at a line, walking up to it counts.
    static let walking = 0.7

    init(track: Track) { self.track = track }

    /// Drops the previous fix after a pause so walking around while paused can't look like a run
    /// over a line when the run resumes.
    mutating func reset() { last = nil }

    /// The running time a line was passed at, if one was since the last fix. The line runs across
    /// the track, so it's passed when it changes from being ahead to being behind.
    mutating func add(_ point: Coordinate, at seconds: Double, slowest: Double = running) -> Double? {
        isNearLine = track.distance(from: point) <= Self.near
        defer { last = Fix(seconds: seconds, point: point) }
        guard let last, seconds > last.seconds, seconds - last.seconds <= 5,
              lastCrossing.map({ seconds - $0 > 12 }) ?? true else { return nil }
        let step = point.offset(from: last.point)
        let length = (step.x * step.x + step.y * step.y).squareRoot()
        guard length / (seconds - last.seconds) > slowest else { return nil }
        for line in [track.start, track.half] {
            let toLine = line.offset(from: last.point)
            let along = (toLine.x * step.x + toLine.y * step.y) / length
            let across = abs(toLine.x * step.y - toLine.y * step.x) / length
            guard along >= 0, along < length, across <= Self.sideways else { continue }
            let crossing = last.seconds + (seconds - last.seconds) * along / length
            lastCrossing = crossing
            return crossing
        }
        return nil
    }
}
