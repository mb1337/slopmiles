import Foundation

/// A stretch the athlete measured by hand and saved with the GPS position of its marks, as a planned
/// run carries it. Mirrors `WorkoutCourse` in shared/types.ts.
nonisolated struct Course: Codable, Sendable, Hashable, Identifiable {
    struct Split: Codable, Sendable, Hashable {
        /// From the start.
        var meters: Double
        var latitude: Double
        var longitude: Double

        var point: Coordinate { Coordinate(latitude: latitude, longitude: longitude) }
    }

    var id: String
    var name: String
    var distanceMeters: Double
    var start: Coordinate
    var end: Coordinate
    var splits: [Split]

    /// `LOOP_GAP_METERS` in shared/courses.ts.
    var isLoop: Bool { start.distance(to: end) <= 25 }

    /// The lines a runner passes. The end of a loop is its start.
    var marks: [(meters: Double, point: Coordinate)] {
        [(0, start)] + splits.map { ($0.meters, $0.point) } + (isLoop ? [] : [(distanceMeters, end)])
    }

    /// How far off a mark a step can end, for rounding. `MARK_TOLERANCE_METERS` in shared/courses.ts.
    static let tolerance = 5.0

    private struct Pass {
        var meters: Double
        var mark: Int
    }

    /// The marks run past from one of them, and how far each is. A loop goes round again; any other
    /// course turns around at its ends.
    private func passes(from mark: Int, forward: Bool, upTo limit: Double) -> [Pass] {
        let marks = marks
        guard marks.indices.contains(mark), distanceMeters > 0 else { return [] }
        let sign = forward ? 1.0 : -1.0
        let origin = sign * marks[mark].meters
        let period = isLoop ? distanceMeters : 2 * distanceMeters
        var passes: [Pass] = []
        for (index, target) in marks.enumerated() {
            let places = isLoop ? [sign * target.meters] : Set([target.meters, -target.meters]).sorted()
            for place in places {
                var meters = (place - origin).truncatingRemainder(dividingBy: period)
                if meters < 0 { meters += period }
                while meters <= limit {
                    if meters > 1, !passes.contains(where: { $0.mark == index && abs($0.meters - meters) < 1 }) {
                        passes.append(Pass(meters: meters, mark: index))
                    }
                    meters += period
                }
            }
        }
        return passes.sorted { $0.meters < $1.meters }
    }

    /// How far it is from one mark to another, by the way that's closest to what was measured.
    func distance(from: Int, to: Int, near meters: Double, forward: Bool? = nil) -> Double? {
        let limit = max(0, meters) + 2 * distanceMeters
        let directions = forward.map { [$0] } ?? [true, false]
        let ways = directions.flatMap { passes(from: from, forward: $0, upTo: limit) }.filter { $0.mark == to }.map(\.meters)
        return (ways + (from == to ? [0] : [])).min { abs($0 - meters) < abs($1 - meters) }
    }

    /// The marks that can be this far from another.
    func marks(from mark: Int, after meters: Double, forward: Bool? = nil) -> Set<Int> {
        let directions = forward.map { [$0] } ?? [true, false]
        return Set(directions.flatMap { passes(from: mark, forward: $0, upTo: meters + Self.tolerance) }
            .filter { abs($0.meters - meters) <= Self.tolerance }.map(\.mark))
    }

    /// Where a rep of this length passes a mark, with its end last. It starts at the mark the runner
    /// is at, or else the first it fits from. Nil when it fits nowhere.
    func splitEnds(of meters: Double, from mark: Int? = nil, forward: Bool? = nil) -> [Double]? {
        let directions = forward.map { [$0] } ?? [true, false]
        for start in [mark].compactMap(\.self) + Array(marks.indices) {
            for direction in directions {
                let passes = passes(from: start, forward: direction, upTo: meters + Self.tolerance)
                guard passes.contains(where: { abs($0.meters - meters) <= Self.tolerance }) else { continue }
                return passes.map(\.meters).filter { $0 < meters - Self.tolerance } + [meters]
            }
        }
        return nil
    }
}

/// The lines whose distances from each other are known, wherever the run is.
nonisolated enum MeasuredLines: Codable, Sendable {
    /// Every line is the same: half a lap from the last.
    case track(halfLap: Double)
    case course(Course)

    var course: Course? { if case .course(let course) = self { course } else { nil } }

    /// How far it is from one line to another. Nil when there's no way that makes sense.
    func distance(from: Int, to: Int, near meters: Double) -> Double? {
        switch self {
        case .track(let halfLap): max(0, (meters / halfLap).rounded()) * halfLap
        case .course(let course): course.distance(from: from, to: to, near: meters)
        }
    }

    /// There's a line this far from another.
    func hasLine(from: Int, after meters: Double) -> Bool {
        switch self {
        case .track(let halfLap):
            let halves = (meters / halfLap).rounded()
            return halves >= 1 && abs(meters - halves * halfLap) < 4
        case .course(let course): return !course.marks(from: from, after: meters).isEmpty
        }
    }

    /// The line this far from another, if there's only one it can be.
    func line(from: Int, after meters: Double) -> Int? {
        switch self {
        case .track: return 0
        case .course(let course):
            let marks = course.marks(from: from, after: meters)
            return marks.count == 1 ? marks.first : nil
        }
    }
}
