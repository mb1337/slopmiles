import SwiftUI

/// What the route's color shows.
enum RouteMetric: String, CaseIterable, Identifiable {
    case pace, heartRate, elevation

    /// The one last picked, for every run on this device.
    static let storageKey = "routeMetric"

    var id: Self { self }

    var label: String {
        switch self {
        case .pace: String(localized: "Pace")
        case .heartRate: String(localized: "Heart Rate")
        case .elevation: String(localized: "Elevation")
        }
    }

    fileprivate func value(_ sample: RunRoute.EffortSample) -> Double? {
        switch self {
        case .pace: sample.speed
        case .heartRate: sample.heartRate
        case .elevation: sample.altitude
        }
    }

    /// The scale covers at least this much, so a steady run isn't painted as a wild one.
    fileprivate func minSpan(around middle: Double) -> Double {
        switch self {
        case .pace: middle * 0.12
        case .heartRate: 15
        case .elevation: 20
        }
    }
}

/// Colors a route by one metric: more is further along the ramp (faster, harder, higher).
struct RouteShading {
    let metric: RouteMetric
    /// The values at the ends of the ramp. Anything beyond takes the end's color.
    let range: ClosedRange<Double>
    private let values: [[(distance: Double, value: Double)]]
    private let ramp: [Color]

    /// Amber to plum, darkening evenly so the order reads without telling the hues apart. The dark
    /// ramp runs the other way: the most effort always stands out most from the map.
    private static let light = [0xF9A620, 0xF0602B, 0xC81E5B, 0x6B1A7B].map { Color(hex: $0) }
    private static let dark = [0x8E3FA8, 0xE0447A, 0xFF8A4C, 0xFFDB6E].map { Color(hex: $0) }

    /// Nil when too little of the run has the metric.
    init?(_ metric: RouteMetric, of route: RunRoute, colorScheme: ColorScheme) {
        self.metric = metric
        values = route.efforts.map { Self.smoothed($0.compactMap { sample in metric.value(sample).map { (sample.distance, $0) } }) }
        let sorted = values.joined().map(\.value).sorted()
        guard sorted.count > 1, sorted.count * 2 >= route.efforts.joined().count else { return nil }
        // A stop at a crossing or a GPS jump shouldn't use up the scale.
        let trim = metric == .elevation ? 0 : 0.04
        let low = sorted[Int(Double(sorted.count - 1) * trim)]
        let high = sorted[Int((Double(sorted.count - 1) * (1 - trim)).rounded(.up))]
        let middle = (low + high) / 2
        let reach = max(high - low, metric.minSpan(around: middle)) / 2
        range = middle - reach...middle + reach
        ramp = colorScheme == .dark ? Self.dark : Self.light
    }

    /// `metric`, or the first other one the run has.
    static func best(_ metric: RouteMetric, of route: RunRoute, colorScheme: ColorScheme) -> RouteShading? {
        ([metric] + RouteMetric.allCases).lazy.compactMap { RouteShading($0, of: route, colorScheme: colorScheme) }.first
    }

    static func metrics(of route: RunRoute) -> [RouteMetric] {
        let total = route.efforts.reduce(0) { $0 + $1.count }
        guard total > 1 else { return [] }
        return RouteMetric.allCases.filter { metric in
            var count = 0
            for segment in route.efforts {
                for sample in segment where metric.value(sample) != nil { count += 1 }
            }
            return count > 1 && count * 2 >= total
        }
    }

    /// The whole ramp, for the legend.
    var legend: LinearGradient { LinearGradient(colors: ramp, startPoint: .leading, endPoint: .trailing) }

    func color(atDistance distance: Double) -> Color? {
        values.first { $0.last.map { $0.distance >= distance } ?? false }
            .flatMap { Self.value(at: distance, in: $0) }.map { color(at: place(of: $0)) }
    }

    /// The colors between two distances, spread from the leading to the trailing edge.
    func gradient(from: Double, to: Double) -> LinearGradient {
        var stops: [Gradient.Stop] = []
        if to > from, let line = values.first(where: { ($0.first?.distance ?? .infinity) < to && ($0.last?.distance ?? 0) > from }) {
            let inside = line.filter { $0.distance > from && $0.distance < to }
            let ends = [from, to].compactMap { end in Self.value(at: end, in: line).map { (distance: end, value: $0) } }
            stops = (ends.prefix(1) + inside + ends.suffix(1)).map {
                .init(color: color(at: place(of: $0.value)), location: ($0.distance - from) / (to - from))
            }
        }
        return LinearGradient(stops: stops.isEmpty ? [.init(color: ramp[1], location: 0)] : stops, startPoint: .leading, endPoint: .trailing)
    }

    /// A stretch of the route in one color.
    struct Piece {
        var color: Color
        var points: [RunRoute.Point]
    }

    /// Enough steps for the color to look like it changes smoothly.
    private static let steps = 24

    /// Splits lines where their color changes, since a map line can't have a gradient. Neighbors share a point.
    func pieces(of lines: [[RunRoute.Point]]) -> [Piece] {
        lines.flatMap { points -> [Piece] in
            guard let from = points.first?.distance, let to = points.last?.distance,
                  let line = values.first(where: { ($0.first?.distance ?? .infinity) < to && ($0.last?.distance ?? 0) > from })
            else { return [Piece(color: ramp[1], points: points)] }
            var pieces: [Piece] = []
            var step: Int?
            var next = 0
            for (a, b) in zip(points, points.dropFirst()) {
                let middle = (a.distance + b.distance) / 2
                while next < line.count - 1, line[next].distance < middle { next += 1 }
                let value = Self.value(at: middle, between: line[max(0, next - 1)], and: line[next])
                let here = Int((place(of: value) * Double(Self.steps)).rounded())
                if here == step {
                    pieces[pieces.count - 1].points.append(b)
                } else {
                    pieces.append(Piece(color: color(at: Double(here) / Double(Self.steps)), points: [a, b]))
                    step = here
                }
            }
            return pieces
        }
    }

    /// Averages each value with its neighbors, so the watch's jitter doesn't stripe the line.
    private static func smoothed(_ line: [(distance: Double, value: Double)]) -> [(distance: Double, value: Double)] {
        line.indices.map { index in
            let near = line[max(0, index - 3)...min(line.count - 1, index + 3)]
            return (line[index].distance, near.reduce(0) { $0 + $1.value } / Double(near.count))
        }
    }

    private static func value(at distance: Double, in line: [(distance: Double, value: Double)]) -> Double? {
        guard !line.isEmpty else { return nil }
        var lo = 0, hi = line.count
        while lo < hi {
            let mid = lo + (hi - lo) / 2
            if line[mid].distance >= distance { hi = mid } else { lo = mid + 1 }
        }
        guard lo < line.count else { return line.last?.value }
        guard lo > 0 else { return line[0].value }
        return value(at: distance, between: line[lo - 1], and: line[lo])
    }

    private static func value(
        at distance: Double, between a: (distance: Double, value: Double), and b: (distance: Double, value: Double)
    ) -> Double {
        guard b.distance > a.distance else { return b.value }
        return a.value + (b.value - a.value) * min(1, max(0, (distance - a.distance) / (b.distance - a.distance)))
    }

    /// How far along the ramp a value is, from 0 to 1.
    private func place(of value: Double) -> Double {
        min(1, max(0, (value - range.lowerBound) / (range.upperBound - range.lowerBound)))
    }

    private func color(at place: Double) -> Color {
        let place = place * Double(ramp.count - 1)
        let index = min(Int(place), ramp.count - 2)
        return ramp[index].mix(with: ramp[index + 1], by: place - Double(index))
    }
}

/// The ramp between the values at its ends, slowest or lowest first.
struct RouteLegend: View {
    let shading: RouteShading
    var barWidth: CGFloat? = 44

    @Environment(\.units) private var units

    var body: some View {
        let ends = labels
        HStack(spacing: 7) {
            Text(ends.low)
            Capsule().fill(shading.legend).frame(width: barWidth, height: 5)
            Text(ends.high)
        }
        .monoFont(10, weight: .semibold)
        .lineLimit(1)
        .foregroundStyle(SlopTheme.body)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Route color")
        .accessibilityValue("\(shading.metric.label), \(ends.low) to \(ends.high)")
    }

    private var labels: (low: String, high: String) {
        let (low, high) = (shading.range.lowerBound, shading.range.upperBound)
        return switch shading.metric {
        case .pace: (units.paceClock(speedMps: low), units.pace(speedMps: high))
        case .heartRate: ("\(Int(low.rounded()))", "\(Int(high.rounded())) bpm")
        case .elevation: (units.elevation(meters: low), units.elevation(meters: high))
        }
    }
}
