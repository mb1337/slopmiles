import MapKit
import SwiftUI

/// The runner's place on the route: under a finger on the elevation graph, or moved along by a replay.
/// A class, so that following it redraws only what shows it, not the whole route.
@Observable
final class RouteScrub {
    /// Meters along the route.
    private(set) var meters: Double?
    private(set) var isReplaying = false
    /// Where the full-screen map is looking, so the dot stays on the route while the map moves.
    var camera: MapCamera?

    /// A finger on the graph takes over from a replay.
    func touch(_ meters: Double?) {
        isReplaying = false
        self.meters = meters
    }

    func startReplay() {
        meters = 0
        isReplaying = true
    }

    func stopReplay() { touch(nil) }

    func advance(by step: Double, of total: Double) {
        guard isReplaying, let meters else { return }
        if meters + step >= total { stopReplay() } else { self.meters = meters + step }
    }
}

/// The run's GPS route on a map with its elevation, above its segments, laps and splits, which can be tapped to
/// highlight that part of both. There's no map or graph for runs without a route in this device's
/// Apple Health, such as treadmill and demo runs. An outdoor run says why.
struct RunRouteSection: View {
    let run: SyncedRun

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(RouteMetric.storageKey) private var metric: RouteMetric = .pace
    @State private var route: RunRoute?
    @State private var missing: HealthSyncController.MissingRoute?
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
                let shading = RouteShading.best(metric, of: route, colorScheme: colorScheme)
                Button {
                    showingFullMap = true
                } label: {
                    RouteMap(route: route, shading: shading, highlight: part, scrub: scrub)
                        .frame(height: 220)
                        .allowsHitTesting(false)
                        .slopOutlined(cornerRadius: 16)
                        .overlay(alignment: .topTrailing) {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                                .font(.system(size: 12, weight: .bold))
                                .foregroundStyle(SlopTheme.secondary)
                                .frame(width: 30, height: 30)
                                .background(.regularMaterial, in: .circle)
                                .padding(8)
                        }
                        .overlay(alignment: .bottomTrailing) {
                            if let shading {
                                RouteLegend(shading: shading)
                                    .padding(.horizontal, 10)
                                    .frame(height: 26)
                                    .background(.regularMaterial, in: .capsule)
                                    .padding(8)
                            }
                        }
                        .contentShape(.rect(cornerRadius: 16))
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
                        run: run, route: route, row: highlight?.row, subtitle: subtitle(highlight),
                        highlight: part, elevationHighlight: elevationPart
                    )
                }
                if !route.elevation.isEmpty {
                    ElevationGraph(route: route, shading: shading, scrub: scrub, highlight: elevationPart)
                        .transition(.opacity)
                }
            } else if let missing {
                Label {
                    Text(explanation(of: missing))
                } icon: {
                    Image(systemName: "map")
                }
                .bodyFont(13)
                .foregroundStyle(SlopTheme.muted)
                .transition(.opacity)
            }
            RunBreakdownView(run: run, route: route, selection: $selection)
        }
        // Keyed by the last sync too: Health can save the route a little after the workout. And by coming
        // back to the app, maybe from allowing it to read routes.
        .task(id: Request(
            runID: run.id, syncedAt: session.health.lastSyncedAt, isEnabled: session.health.isEnabled,
            isInBackground: scenePhase == .background
        )) {
            guard scenePhase != .background else { return }
            let latest = await session.health.route(for: run)
            let missing = latest == nil ? await session.health.missingRoute(for: run) : nil
            guard !Task.isCancelled else { return }
            withAnimation(AccordionReveal.animation) {
                route = latest
                self.missing = missing
                if latest == nil { selection = nil }
            }
        }
    }

    /// The highlighted part's distance and pace, or the day of the run.
    private func subtitle(_ highlight: (title: String, row: BreakdownRow)?) -> String {
        guard let highlight else { return DateFormatting.weekdayMonthDay(run.localDay(in: session.timeZone)) }
        return [
            highlight.title,
            highlight.row.meters.map { units.distance(meters: $0) },
            highlight.row.speedMps.map { units.pace(speedMps: $0) },
        ].compactMap(\.self).joined(separator: " · ")
    }

    private func explanation(of missing: HealthSyncController.MissingRoute) -> String {
        let device = UIDevice.current.model
        return switch missing {
        case .notInHealth: String(localized: "No map: Apple Health on this \(device) has no route for this run.")
        case .maybeNotAllowed:
            String(localized: "No map: SlopMiles found no routes in Apple Health on this \(device). It may not be allowed to read them. Check its access to Workout Routes in Settings → Privacy & Security → Health → SlopMiles.")
        }
    }

    private struct Request: Equatable {
        var runID: String
        var syncedAt: Date?
        var isEnabled: Bool
        var isInBackground: Bool
    }
}

/// The route in the colors of `shading`, or the theme's without one.
private struct RouteMap: View {
    let route: RunRoute
    let shading: RouteShading?
    /// The part of the route to pick out; the rest is faded. Empty shows the whole route alike.
    let highlight: [[RunRoute.Point]]
    /// Marks the point under the finger on the elevation graph.
    let scrub: RouteScrub

    @Environment(\.slop) private var theme

    var body: some View {
        let pieces = route.pieces(of: highlight, shading: shading, fallback: theme.accentSolid)
        MapReader { proxy in
            Map(initialPosition: .rect(route.mapRect), interactionModes: []) {
                RouteLines(route: route, pieces: pieces, highlight: highlight, width: 4)
                // The map can't be zoomed, so pins that would cover each other become one.
                RoutePins(route: route, size: 18, mergeDistance: route.extent * 0.06)
            }
            .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
            .overlay { RouteDot(route: route, shading: shading, scrub: scrub, proxy: proxy).allowsHitTesting(false) }
        }
    }
}

struct RouteLines: MapContent {
    let route: RunRoute
    /// The colored line: the whole route, or the part picked out from it.
    let pieces: [RouteShading.Piece]
    let highlight: [[RunRoute.Point]]
    let width: CGFloat

    @Environment(\.colorScheme) private var colorScheme

    var body: some MapContent {
        let edge = colorScheme == .dark ? Color(hex: 0x141210) : .white
        // An edge under the line keeps it readable over roads and parks.
        lines(route.segments, color: .black.opacity(0.14), width: width * 2.2)
        lines(route.segments, color: edge, width: width * 1.6)
        if !highlight.isEmpty {
            lines(route.segments, color: Color(hex: 0xA8A29E), width: width)
            lines(highlight, color: edge, width: width * 2.2)
        }
        ForEach(pieces.indices, id: \.self) { index in
            line(pieces[index].points, color: pieces[index].color, width: highlight.isEmpty ? width : width * 1.5)
        }
    }

    private func lines(_ lines: [[RunRoute.Point]], color: Color, width: CGFloat) -> some MapContent {
        ForEach(lines.indices, id: \.self) { line(lines[$0], color: color, width: width) }
    }

    private func line(_ points: [RunRoute.Point], color: Color, width: CGFloat) -> some MapContent {
        MapPolyline(coordinates: points.map(\.coordinate))
            .stroke(color, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
            .mapOverlayLevel(level: .aboveLabels)
    }
}

extension RunRoute {
    /// `part` of the route in its colors, or the whole route when that's empty.
    func pieces(of part: [[Point]], shading: RouteShading?, fallback: Color) -> [RouteShading.Piece] {
        let lines = part.isEmpty ? segments : part
        return shading?.pieces(of: lines) ?? lines.map { .init(color: fallback, points: $0) }
    }
}

/// Where the run began and ended, as one pin when that's the same place.
struct RoutePins: MapContent {
    let route: RunRoute
    let size: CGFloat
    /// The start and finish share a pin when they're this close (meters).
    let mergeDistance: Double

    var body: some MapContent {
        let isLoop = route.startToFinish < mergeDistance
        if !isLoop {
            Annotation("Start", coordinate: route.start) {
                pin("play.fill", Hue.emerald.solidDark, scale: 0.42).accessibilityLabel("Start")
            }
                .annotationTitles(.hidden)
        }
        Annotation(isLoop ? "Start and finish" : "Finish", coordinate: route.finish) {
            pin("flag.checkered", Color(hex: 0x1F1D1A), scale: 0.5).accessibilityLabel(isLoop ? "Start and finish" : "Finish")
        }
        .annotationTitles(.hidden)
    }

    private func pin(_ symbol: String, _ color: Color, scale: CGFloat) -> some View {
        Image(systemName: symbol)
            .font(.system(size: size * scale, weight: .bold))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(color, in: .circle)
            .padding(2)
            .background(.white, in: .circle)
            .shadow(color: .black.opacity(0.3), radius: 2, y: 1)
    }
}

/// The runner's place on the map.
struct RouteDot: View {
    let route: RunRoute
    let shading: RouteShading?
    let scrub: RouteScrub
    let proxy: MapProxy

    @Environment(\.slop) private var theme

    var body: some View {
        // Read so that the dot is placed again when the map moves.
        let _ = scrub.camera
        if let meters = scrub.meters,
           let point = route.point(atDistance: meters),
           let position = proxy.convert(point.coordinate, to: .local) {
            Circle()
                .fill(shading?.color(atDistance: meters) ?? theme.accentSolid)
                .strokeBorder(.white, lineWidth: 3.5)
                .frame(width: 24, height: 24)
                .shadow(color: .black.opacity(0.4), radius: 4, y: 2)
                .position(position)
        }
    }
}
