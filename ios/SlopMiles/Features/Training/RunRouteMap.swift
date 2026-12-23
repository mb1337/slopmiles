import Charts
import MapKit
import SwiftUI

/// The distance under the finger on the elevation graph, in the athlete's units. A class, so that
/// sliding redraws only the graph and the dot on the map, not the whole route.
@Observable
private final class RouteScrub {
    var distance: Double?
    /// Where the full-screen map is looking, so the dot stays on the route while the map moves.
    var camera: MapCamera?
}

/// The run's GPS route on a map with its elevation, above its segments, laps and splits, which can be tapped to
/// highlight that part of both. There's no map or graph for runs without a route on this phone:
/// treadmill and demo runs, or with Apple Health off.
struct RunRouteSection: View {
    let run: SyncedRun

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @State private var route: RunRoute?
    @State private var selection: BreakdownSelection?
    @State private var showingFullMap = false
    @State private var scrub = RouteScrub()

    /// The selected row and its title, unless a sync or a change of units replaced it.
    private var highlight: (title: String, row: BreakdownRow)? {
        guard let selection,
              let section = run.breakdown(units: units.units).first(where: { $0.kind == selection.kind }),
              section.rows.contains(selection.row) else { return nil }
        return (section.rowTitle(selection.row), selection.row)
    }

    var body: some View {
        let highlight = highlight
        // The stack stays in the view tree without a route, so `.task` always has a view to run on.
        VStack(alignment: .leading, spacing: 14) {
            if let route {
                let part = highlight.map { route.part(in: route.window(of: $0.row)) } ?? []
                let elevationPart = highlight.map { ($0.title, route.elevation(of: part)) }
                Button {
                    showingFullMap = true
                } label: {
                    RouteMap(route: route, highlight: part, isInteractive: false, scrub: scrub)
                        .frame(height: 190)
                        .allowsHitTesting(false)
                        .slopOutlined()
                        .overlay(alignment: .topTrailing) {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(SlopTheme.secondary)
                                .frame(width: 30, height: 30)
                                .background(.regularMaterial, in: .circle)
                                .padding(8)
                        }
                        .contentShape(.rect(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel("Route map")
                .accessibilityValue(highlight.map { String(localized: "\($0.title) highlighted") } ?? "")
                .accessibilityHint("Opens the map full screen")
                .transition(.opacity)
                .fullScreenCover(isPresented: $showingFullMap) {
                    RouteMapScreen(
                        title: run.name, subtitle: subtitle(highlight),
                        route: route, highlight: part, elevationHighlight: elevationPart
                    )
                }
                if !route.elevation.isEmpty {
                    ElevationGraph(route: route, scrub: scrub, highlight: elevationPart)
                        .transition(.opacity)
                }
            }
            RunBreakdownView(run: run, route: route, selection: $selection)
        }
        // Keyed by the last sync too: Health can save the route a little after the workout.
        .task(id: Request(runID: run.id, syncedAt: session.health.lastSyncedAt, isEnabled: session.health.isEnabled)) {
            let latest = await session.health.route(for: run)
            guard !Task.isCancelled else { return }
            withAnimation(AccordionReveal.animation) {
                route = latest
                if latest == nil { selection = nil }
            }
        }
    }

    /// The highlighted part's distance and pace, or the whole run's distance.
    private func subtitle(_ highlight: (title: String, row: BreakdownRow)?) -> String {
        guard let highlight else { return run.distanceMeters > 0 ? units.distance(meters: run.distanceMeters) : "" }
        return [
            highlight.title,
            highlight.row.meters.map { units.distance(meters: $0) },
            highlight.row.speedMps.map { units.pace(speedMps: $0) },
        ].compactMap(\.self).joined(separator: " · ")
    }

    private struct Request: Equatable {
        var runID: String
        var syncedAt: Date?
        var isEnabled: Bool
    }
}

private struct RouteMapScreen: View {
    let title: String
    let subtitle: String
    let route: RunRoute
    let highlight: [[RunRoute.Point]]
    let elevationHighlight: (title: String, elevation: [[RunRoute.ElevationSample]])?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.slop) private var theme
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @State private var scrub = RouteScrub()

    var body: some View {
        NavigationStack {
            RouteMap(route: route, highlight: highlight, isInteractive: true, scrub: scrub)
                .ignoresSafeArea(edges: route.elevation.isEmpty ? .bottom : [])
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    if !route.elevation.isEmpty {
                        // Shorter on a phone held sideways, to leave room for the map.
                        ElevationGraph(
                            route: route, scrub: scrub, highlight: elevationHighlight,
                            height: verticalSizeClass == .compact ? 70 : 110
                        )
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .background(theme.ground)
                    }
                }
                .navigationTitle(title)
                .navigationSubtitle(subtitle)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close", role: .close) { dismiss() }
                    }
                }
        }
    }
}

private struct RouteMap: View {
    let route: RunRoute
    /// The part of the route to pick out; the rest is faded. Empty shows the whole route alike.
    let highlight: [[RunRoute.Point]]
    let isInteractive: Bool
    /// Marks the point under the finger on the elevation graph.
    let scrub: RouteScrub

    @Environment(\.slop) private var theme

    var body: some View {
        MapReader { proxy in
            map
                .onMapCameraChange(frequency: .continuous) { if isInteractive { scrub.camera = $0.camera } }
                .overlay { ScrubDot(route: route, scrub: scrub, proxy: proxy).allowsHitTesting(false) }
        }
    }

    private var map: some View {
        Map(initialPosition: .rect(route.mapRect), interactionModes: isInteractive ? [.pan, .zoom, .rotate] : []) {
            // A light edge under the line keeps it readable over roads and parks.
            lines(route.segments, color: .white, width: isInteractive ? 8 : 6)
            lines(route.segments, color: highlight.isEmpty ? theme.accentSolid : Color(hex: 0xA8A29E), width: isInteractive ? 5 : 3.5)
            lines(highlight, color: .white, width: isInteractive ? 11 : 8.5)
            lines(highlight, color: theme.accentSolid, width: isInteractive ? 7 : 5.5)
            // Start is drawn last, on top where a loop ends where it began.
            Annotation("Finish", coordinate: route.finish) { marker(Color(hex: 0x1F1D1A)) }
                .annotationTitles(isInteractive ? .automatic : .hidden)
            Annotation("Start", coordinate: route.start) { marker(Hue.emerald.solid) }
                .annotationTitles(isInteractive ? .automatic : .hidden)
        }
        .mapStyle(.standard(elevation: .flat, pointsOfInterest: .excludingAll))
        .mapControls {
            if isInteractive {
                MapCompass()
                MapScaleView()
            }
        }
    }

    private func lines(_ lines: [[RunRoute.Point]], color: Color, width: CGFloat) -> some MapContent {
        ForEach(lines.indices, id: \.self) { index in
            MapPolyline(coordinates: lines[index].map(\.coordinate))
                .stroke(color, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
        }
    }

    private func marker(_ color: Color) -> some View {
        Circle()
            .fill(color)
            .frame(width: isInteractive ? 14 : 11, height: isInteractive ? 14 : 11)
            .overlay(Circle().strokeBorder(.white, lineWidth: 2))
    }
}

/// The runner's place on the map while a finger is on the elevation graph.
private struct ScrubDot: View {
    let route: RunRoute
    let scrub: RouteScrub
    let proxy: MapProxy

    @Environment(\.slop) private var theme
    @Environment(\.units) private var units

    var body: some View {
        // Read so that the dot is placed again when the map moves.
        let _ = scrub.camera
        if let distance = scrub.distance,
           let point = route.point(atDistance: distance * units.metersPerUnit),
           let position = proxy.convert(point.coordinate, to: .local) {
            Circle()
                .fill(theme.accentSolid)
                .strokeBorder(.white, lineWidth: 3)
                .frame(width: 20, height: 20)
                .shadow(color: .black.opacity(0.35), radius: 3, y: 1)
                .position(position)
        }
    }
}

/// Elevation along the run. With a `highlight`, that part keeps the theme color and the rest is gray, as on the map.
private struct ElevationGraph: View {
    let route: RunRoute
    @Bindable var scrub: RouteScrub
    /// The selected row's title and its part of the elevation.
    let highlight: (title: String, elevation: [[RunRoute.ElevationSample]])?
    var height: CGFloat = 110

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
        let sample = touchedSample

        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                EyebrowText(String(localized: "Elevation"))
                Spacer(minLength: 0)
                Text(readout(sample))
                    .monoFont(11, weight: .semibold)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .foregroundStyle(SlopTheme.muted)
            }
            Chart {
                marks(elevation, name: "all", color: part.isEmpty ? theme.accent : SlopTheme.faint, floor: floor)
                marks(part, name: "part", color: theme.accent, floor: floor)
                if let sample {
                    RuleMark(x: .value("Distance", units.distanceValue(meters: sample.distance)))
                        .foregroundStyle(SlopTheme.muted)
                        .lineStyle(StrokeStyle(lineWidth: 1))
                    PointMark(
                        x: .value("Distance", units.distanceValue(meters: sample.distance)),
                        y: .value("Elevation", sample.altitude * unitsPerMeter)
                    )
                    .foregroundStyle(theme.accent)
                    .symbolSize(70)
                }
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
            .chartXSelection(value: $scrub.distance)
            .frame(height: height)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Elevation")
        .accessibilityValue(readout(nil))
    }

    @ChartContentBuilder
    private func marks(_ lines: [[RunRoute.ElevationSample]], name: String, color: Color, floor: Double) -> some ChartContent {
        ForEach(lines.indices, id: \.self) { index in
            ForEach(lines[index], id: \.distance) { sample in
                let distance = units.distanceValue(meters: sample.distance)
                let height = sample.altitude * unitsPerMeter
                AreaMark(
                    x: .value("Distance", distance), yStart: .value("Floor", floor), yEnd: .value("Elevation", height),
                    series: .value("Part", "\(name) \(index)")
                )
                .foregroundStyle(color.opacity(0.16))
                LineMark(
                    x: .value("Distance", distance), y: .value("Elevation", height),
                    series: .value("Part", "\(name) \(index)")
                )
                .foregroundStyle(color)
                .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
            }
        }
    }

    private var touchedSample: RunRoute.ElevationSample? {
        guard let distance = scrub.distance else { return nil }
        let meters = distance * units.metersPerUnit
        return elevation.joined().min { abs($0.distance - meters) < abs($1.distance - meters) }
    }

    /// The point under the finger, else the lowest and highest points of the selected part or the run.
    private func readout(_ sample: RunRoute.ElevationSample?) -> String {
        if let sample {
            let offset = route.point(atDistance: sample.distance)?.offset
            return [
                units.distance(meters: sample.distance),
                units.elevation(meters: sample.altitude),
                offset.flatMap { route.speed(at: $0) }.map { units.pace(speedMps: $0) },
                offset.flatMap { route.heartRate(at: $0) }.map { "\(Int($0.rounded())) bpm" },
            ].compactMap(\.self).joined(separator: " · ")
        }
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
