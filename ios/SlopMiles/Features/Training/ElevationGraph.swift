import Charts
import SwiftUI

/// Elevation along the run, in the route's colors. With a `highlight`, the rest is gray, as on the map.
struct ElevationGraph: View {
    let route: RunRoute
    let shading: RouteShading?
    let scrub: RouteScrub
    /// The selected row's title and its part of the elevation.
    let highlight: (title: String, elevation: [[RunRoute.ElevationSample]])?
    var height: CGFloat = 110
    /// The full-screen map shows the values in its own panel.
    var showsHeader = true

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    private var elevation: [[RunRoute.ElevationSample]] { route.elevation }

    /// A flat run shouldn't look like a mountain stage: the graph covers at least this much climb (meters).
    private static let minSpan = 20.0

    private var unitsPerMeter: Double { units.units == .mi ? 3.28084 : 1 }

    var body: some View {
        let range = Self.range(of: elevation)
        let margin = max((Self.minSpan - (range.upperBound - range.lowerBound)) / 2, (range.upperBound - range.lowerBound) * 0.1)
        let floor = (range.lowerBound - margin) * unitsPerMeter
        let ceiling = (range.upperBound + margin) * unitsPerMeter
        let part = highlight?.elevation ?? []
        let total = units.distanceValue(meters: elevation.last?.last?.distance ?? 0)

        VStack(alignment: .leading, spacing: 6) {
            if showsHeader {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    EyebrowText(String(localized: "Elevation"))
                    Spacer(minLength: 0)
                    ElevationReadout(route: route, scrub: scrub, resting: restingReadout)
                }
            }
            Chart {
                marks(elevation, name: "all", isFaded: !part.isEmpty, floor: floor)
                marks(part, name: "part", isFaded: false, floor: floor)
            }
            .chartXScale(domain: 0...max(total, 0.01))
            .chartYScale(domain: floor...ceiling)
            .chartXAxis {
                // `.aligned` centers each label on its distance; by default it starts there and reads as further along.
                AxisMarks(preset: .aligned, values: .automatic(desiredCount: 6)) { value in
                    AxisValueLabel {
                        if let distance = value.as(Double.self) { axisText("\(distance.formatted()) \(units.unitLabel)").fixedSize() }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 1)).foregroundStyle(SlopTheme.border)
                    AxisValueLabel {
                        if let height = value.as(Double.self) { axisText(height.formatted(.number.precision(.fractionLength(0)))) }
                    }
                }
            }
            // Over the chart rather than in it, so following a finger or a replay doesn't redraw every mark.
            .chartOverlay { proxy in
                ElevationCursor(route: route, shading: shading, scrub: scrub, proxy: proxy, unitsPerMeter: unitsPerMeter)
                    .allowsHitTesting(false)
            }
            .chartXSelection(value: Binding(get: { nil }, set: { (distance: Double?) in scrub.touch(distance.map { $0 * units.metersPerUnit }) }))
            .frame(height: height)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Elevation")
        .accessibilityValue(restingReadout)
    }

    @ChartContentBuilder
    private func marks(_ lines: [[RunRoute.ElevationSample]], name: String, isFaded: Bool, floor: Double) -> some ChartContent {
        ForEach(lines.indices, id: \.self) { index in
            let line = lines[index]
            let style = style(of: line, isFaded: isFaded)
            ForEach(line, id: \.distance) { sample in
                let distance = units.distanceValue(meters: sample.distance)
                let height = sample.altitude * unitsPerMeter
                AreaMark(
                    x: .value("Distance", distance), yStart: .value("Floor", floor), yEnd: .value("Elevation", height),
                    series: .value("Part", "\(name) \(index)")
                )
                .foregroundStyle(style.opacity(0.22))
                LineMark(
                    x: .value("Distance", distance), y: .value("Elevation", height),
                    series: .value("Part", "\(name) \(index)")
                )
                .foregroundStyle(style)
                .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
            }
        }
    }

    private func style(of line: [RunRoute.ElevationSample], isFaded: Bool) -> AnyShapeStyle {
        if isFaded { return AnyShapeStyle(SlopTheme.faint.opacity(0.6)) }
        guard let shading, let from = line.first?.distance, let to = line.last?.distance else { return AnyShapeStyle(theme.accent) }
        return AnyShapeStyle(shading.gradient(from: from, to: to))
    }

    /// The lowest and highest points of the selected part or the run.
    private var restingReadout: String {
        let part = highlight?.elevation ?? []
        let range = Self.range(of: part.isEmpty ? elevation : part)
        let low = String(Int((range.lowerBound * unitsPerMeter).rounded()))
        let span = String(localized: "\(low) to \(units.elevation(meters: range.upperBound))")
        guard let highlight, !part.isEmpty else { return span }
        return "\(highlight.title) · \(span)"
    }

    private static func range(of lines: [[RunRoute.ElevationSample]]) -> ClosedRange<Double> {
        let heights = lines.joined().map(\.altitude)
        guard let low = heights.min(), let high = heights.max() else { return 0...0 }
        return low...high
    }

    private func axisText(_ text: String) -> some View {
        Text(text).bodyFont(10).foregroundStyle(SlopTheme.muted)
    }
}

/// The values under the finger, else `resting`.
private struct ElevationReadout: View {
    let route: RunRoute
    let scrub: RouteScrub
    let resting: String

    @Environment(\.units) private var units

    var body: some View {
        Text(scrub.meters.flatMap(route.moment(atDistance:)).map(text) ?? resting)
            .monoFont(11, weight: .semibold)
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            .foregroundStyle(SlopTheme.muted)
    }

    private func text(_ moment: RunRoute.EffortSample) -> String {
        [
            units.distance(meters: moment.distance),
            moment.altitude.map { units.elevation(meters: $0) },
            moment.speed.map { units.pace(speedMps: $0) },
            moment.heartRate.map { "\(Int($0.rounded())) bpm" },
        ].compactMap(\.self).joined(separator: " · ")
    }
}

/// The line and dot at the runner's place on the graph.
private struct ElevationCursor: View {
    let route: RunRoute
    let shading: RouteShading?
    let scrub: RouteScrub
    let proxy: ChartProxy
    let unitsPerMeter: Double

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    var body: some View {
        GeometryReader { geometry in
            if let moment = scrub.meters.flatMap(route.moment(atDistance:)), let altitude = moment.altitude, let frame = proxy.plotFrame.map({ geometry[$0] }),
               let x = proxy.position(forX: units.distanceValue(meters: moment.distance)),
               let y = proxy.position(forY: altitude * unitsPerMeter) {
                Capsule()
                    .fill(SlopTheme.muted)
                    .frame(width: 1.5, height: frame.height)
                    .position(x: frame.minX + x, y: frame.midY)
                Circle()
                    .fill(shading?.color(atDistance: moment.distance) ?? theme.accent)
                    .strokeBorder(.white, lineWidth: 2.5)
                    .frame(width: 14, height: 14)
                    .shadow(color: .black.opacity(0.3), radius: 2, y: 1)
                    .position(x: frame.minX + x, y: frame.minY + y)
            }
        }
    }
}
