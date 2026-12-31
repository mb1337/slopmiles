import MapKit
import SwiftUI

/// The route full screen, with the run's numbers and elevation below it. It can be replayed: the map
/// follows the runner along the route.
struct RouteMapScreen: View {
    let run: SyncedRun
    let route: RunRoute
    /// The selected segment, lap or split.
    let row: BreakdownRow?
    let subtitle: String
    let highlight: [[RunRoute.Point]]
    let elevationHighlight: (title: String, elevation: [[RunRoute.ElevationSample]])?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.slop) private var theme
    @Environment(\.units) private var units
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @AppStorage(RouteMetric.storageKey) private var metric: RouteMetric = .pace
    @AppStorage("routeSatellite") private var isSatellite = false
    @State private var scrub = RouteScrub()
    @State private var cachedVisuals: CachedVisuals?

    private struct CachedVisuals {
        var metric: RouteMetric
        var colorScheme: ColorScheme
        var units: UnitPreference
        var shading: RouteShading?
        var metrics: [RouteMetric]
        var pieces: [RouteShading.Piece]
        var markers: [DistanceMarker]
    }

    private func computeVisuals() -> CachedVisuals {
        let shading = RouteShading.best(metric, of: route, colorScheme: colorScheme)
        let metrics = RouteShading.metrics(of: route)
        let pieces = route.pieces(of: highlight, shading: shading, fallback: theme.accentSolid)
        let markers = DistanceMarker.build(for: route, units: units)
        return CachedVisuals(
            metric: metric, colorScheme: colorScheme, units: units.units,
            shading: shading, metrics: metrics, pieces: pieces, markers: markers
        )
    }

    var body: some View {
        let visuals = (cachedVisuals?.metric == metric && cachedVisuals?.colorScheme == colorScheme && cachedVisuals?.units == units.units)
            ? cachedVisuals!
            : computeVisuals()
        NavigationStack {
            FullRouteMap(
                route: route, shading: visuals.shading, highlight: highlight,
                pieces: visuals.pieces, markers: visuals.markers, scrub: scrub,
                isSatellite: $isSatellite
            )
            // A map keeps its zoom when the phone is turned, which cuts off the route; a new one fits it again.
            .id(verticalSizeClass)
            .onChange(of: verticalSizeClass) { scrub.stopReplay() }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                RoutePanel(
                    run: run, route: route, row: row, shading: visuals.shading, metrics: visuals.metrics,
                    scrub: scrub, metric: $metric, elevationHighlight: elevationHighlight
                )
                    .frame(maxWidth: verticalSizeClass == .compact ? 720 : 620)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 4)
            }
            .navigationTitle(run.name)
            .navigationSubtitle(subtitle)
            .navigationBarTitleDisplayMode(.inline)
            // Satellite images are dark in light mode too.
            .toolbarColorScheme(isSatellite ? .dark : nil, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                }
            }
        }
        .onAppear { if cachedVisuals == nil { cachedVisuals = computeVisuals() } }
        .onChange(of: metric) { cachedVisuals = computeVisuals() }
        .onChange(of: colorScheme) { cachedVisuals = computeVisuals() }
        .onChange(of: units.units) { cachedVisuals = computeVisuals() }
    }
}

/// The map itself. A replay moves it on every frame, so everything costly is worked out by its parent.
private struct FullRouteMap: View {
    let route: RunRoute
    let shading: RouteShading?
    let highlight: [[RunRoute.Point]]
    let pieces: [RouteShading.Piece]
    let markers: [DistanceMarker]
    let scrub: RouteScrub
    @Binding var isSatellite: Bool

    @State private var position: MapCameraPosition
    /// Satellite images get their 3D buildings and hills with the first replay: a map that opens with them never shows its pins.
    @State private var uses3D = false

    init(
        route: RunRoute, shading: RouteShading?, highlight: [[RunRoute.Point]], pieces: [RouteShading.Piece],
        markers: [DistanceMarker], scrub: RouteScrub, isSatellite: Binding<Bool>
    ) {
        self.route = route
        self.shading = shading
        self.highlight = highlight
        self.pieces = pieces
        self.markers = markers
        self.scrub = scrub
        _isSatellite = isSatellite
        _position = State(initialValue: .rect(route.mapRect))
    }

    var body: some View {
        MapReader { proxy in
            Map(position: $position) {
                // MapKit draws lines about twice as wide over 3D satellite images.
                RouteLines(route: route, pieces: pieces, highlight: highlight, width: isSatellite && uses3D ? 3 : 5)
                DistanceMarkers(markers: markers)
                RoutePins(route: route, size: 24, mergeDistance: 30)
            }
            .mapStyle(isSatellite
                ? .hybrid(elevation: uses3D ? .realistic : .flat, pointsOfInterest: .excludingAll)
                : .standard(elevation: .realistic, emphasis: .muted, pointsOfInterest: .excludingAll))
            .mapControls {
                MapCompass()
                MapScaleView()
            }
            .onMapCameraChange(frequency: .continuous) { scrub.camera = $0.camera }
            .overlay { RouteDot(route: route, shading: shading, scrub: scrub, proxy: proxy).allowsHitTesting(false).clipped() }
        }
        .onChange(of: scrub.isReplaying) { _, isReplaying in
            if isReplaying { uses3D = true }
        }
        .background { RouteReplay(route: route, scrub: scrub, position: $position) }
        .overlay(alignment: .bottomTrailing) { mapButtons.padding(12) }
    }

    private var mapButtons: some View {
        HStack(spacing: 10) {
            if position.positionedByUser {
                mapButton("scope", label: "Show the whole route") {
                    withAnimation(.smooth(duration: 0.8)) { position = .rect(route.mapRect) }
                }
                .transition(.scale.combined(with: .opacity))
            }
            mapButton(isSatellite ? "map.fill" : "globe.americas.fill", label: isSatellite ? "Standard map" : "Satellite map") {
                isSatellite.toggle()
            }
        }
        .animation(.snappy, value: position.positionedByUser)
    }

    private func mapButton(_ symbol: String, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(SlopTheme.ink)
                .frame(width: 44, height: 44)
                .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.regular.interactive(), in: .circle)
        .accessibilityLabel(label)
    }
}

private struct DistanceMarker: Identifiable {
    let id: Int
    let label: String
    let coordinate: CLLocationCoordinate2D

    static func build(for route: RunRoute, units: UnitFormatter) -> [DistanceMarker] {
        let total = units.distanceValue(meters: route.segments.last?.last?.distance ?? 0)
        let step = [1, 2, 5, 10, 20].first { total / Double($0) <= 12 } ?? 50
        // One right before the finish would sit under its pin.
        return stride(from: step, through: Int(total), by: step)
            .filter { total - Double($0) > total * 0.06 }
            .compactMap { mark in
                route.point(atDistance: Double(mark) * units.metersPerUnit).map {
                    DistanceMarker(id: mark, label: "\(mark) \(units.unitLabel)", coordinate: $0.coordinate)
                }
            }
    }
}

/// Mile or kilometer numbers along the route, spaced out on long runs.
private struct DistanceMarkers: MapContent {
    let markers: [DistanceMarker]

    var body: some MapContent {
        ForEach(markers) { marker in
            Annotation(marker.label, coordinate: marker.coordinate) {
                Text("\(marker.id)")
                    .font(.system(size: 11, weight: .bold, design: .rounded))
                    .foregroundStyle(Color(hex: 0x1F1D1A))
                    .frame(minWidth: 20, minHeight: 20)
                    .background(.white, in: .circle)
                    .overlay(Circle().strokeBorder(Color(hex: 0x1F1D1A), lineWidth: 1.5))
                    .shadow(color: .black.opacity(0.2), radius: 1.5, y: 1)
                    .accessibilityLabel(marker.label)
            }
            .annotationTitles(.hidden)
        }
    }
}

// MARK: - Panel

/// What the colors show, the run's numbers (or those at the runner's place) and the elevation graph.
private struct RoutePanel: View {
    let run: SyncedRun
    let route: RunRoute
    let row: BreakdownRow?
    let shading: RouteShading?
    let metrics: [RouteMetric]
    let scrub: RouteScrub
    @Binding var metric: RouteMetric
    let elevationHighlight: (title: String, elevation: [[RunRoute.ElevationSample]])?

    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.slop) private var theme

    var body: some View {
        // A phone held sideways has little height to spare.
        let isShort = verticalSizeClass == .compact
        let isOneRow = isShort || metrics.count < 2
        VStack(spacing: isShort ? 8 : 14) {
            HStack(spacing: 12) {
                if isOneRow { RouteNumbers(run: run, route: route, row: row, scrub: scrub, isTight: isShort) }
                if metrics.count > 1, let shading {
                    // The metric shown, which isn't the one picked when this run lacks it.
                    Picker("Route color", selection: Binding(get: { shading.metric }, set: { metric = $0 })) {
                        ForEach(metrics) { Text($0.label).tag($0) }
                    }
                    .pickerStyle(.segmented)
                }
                ReplayButton(scrub: scrub)
            }
            if !isOneRow { RouteNumbers(run: run, route: route, row: row, scrub: scrub) }
            if !isShort, let shading { RouteLegend(shading: shading, barWidth: nil) }
            if !route.elevation.isEmpty {
                ElevationGraph(
                    route: route, shading: shading, scrub: scrub, highlight: elevationHighlight,
                    height: isShort ? 60 : 100, showsHeader: false
                )
            }
        }
        .padding(isShort ? 12 : 16)
        // Tinted so the small text stays readable over satellite images.
        .glassEffect(.regular.tint(theme.ground.opacity(0.65)), in: .rect(cornerRadius: 28))
        .sensoryFeedback(.selection, trigger: metric)
    }
}

private struct ReplayButton: View {
    let scrub: RouteScrub

    @Environment(\.slop) private var theme

    var body: some View {
        Button {
            if scrub.isReplaying { scrub.stopReplay() } else { scrub.startReplay() }
        } label: {
            Image(systemName: scrub.isReplaying ? "stop.fill" : "play.fill")
                .font(.system(size: 15, weight: .bold))
                .contentTransition(.symbolEffect(.replace))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(theme.accentSolid, in: .circle)
        }
        .buttonStyle(.plain)
        .sensoryFeedback(.impact, trigger: scrub.isReplaying)
        .accessibilityLabel(scrub.isReplaying ? "Stop replay" : "Replay run")
    }
}

/// The run's or the selected part's numbers, or those at the runner's place.
private struct RouteNumbers: View {
    let run: SyncedRun
    let route: RunRoute
    let row: BreakdownRow?
    let scrub: RouteScrub
    /// As wide as the numbers need, to share the row.
    var isTight = false

    @Environment(\.units) private var units
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    var body: some View {
        if isTight {
            HStack(alignment: .top, spacing: 14) { numbers }
        } else if dynamicTypeSize.isAccessibilitySize {
            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) { numbers }
        } else {
            HStack(alignment: .top, spacing: 8) { numbers }
        }
    }

    private var numbers: some View {
        ForEach(items) { item in
            VStack(alignment: .leading, spacing: 1) {
                Text(item.label)
                    .bodyFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.body)
                Text(item.value)
                    .displayFont(17)
                    .foregroundStyle(SlopTheme.ink)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .frame(maxWidth: isTight ? nil : .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    private var items: [StatStripItem] {
        if let moment = scrub.meters.flatMap(route.moment(atDistance:)) {
            return items(
                meters: moment.distance, decimals: 2, speed: moment.speed, heartRate: moment.heartRate,
                elevation: moment.altitude.map(units.elevation(meters:)), elevationLabel: String(localized: "Elevation")
            )
        }
        if let row {
            return items(
                meters: row.meters, speed: row.speedMps, heartRate: row.heartRate,
                elevation: row.elevationMeters.map { ($0 > 0 ? "+" : $0 < 0 ? "−" : "") + units.elevation(meters: abs($0)) },
                elevationLabel: String(localized: "Elevation")
            )
        }
        return items(
            meters: run.distanceMeters, speed: run.averageSpeedMps, heartRate: run.averageHeartrate,
            elevation: units.elevation(meters: run.totalElevationGainMeters), elevationLabel: String(localized: "Climb")
        )
    }

    private func items(
        meters: Double?, decimals: Int = 1, speed: Double?, heartRate: Double?, elevation: String?, elevationLabel: String
    ) -> [StatStripItem] {
        [
            .init(label: String(localized: "Distance"), value: meters.map { units.distance(meters: $0, decimals: decimals) } ?? "—"),
            .init(label: String(localized: "Pace"), value: speed.map { units.pace(speedMps: $0) } ?? "—"),
            .init(label: String(localized: "Heart Rate"), value: heartRate.flatMap { $0 > 0 ? "\(Int($0.rounded())) bpm" : nil } ?? "—"),
            .init(label: elevationLabel, value: elevation ?? "—"),
        ]
    }
}

// MARK: - Replay

/// Moves the runner along the route while a replay runs, with the map following from behind.
private struct RouteReplay: View {
    let route: RunRoute
    let scrub: RouteScrub
    @Binding var position: MapCameraPosition

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isFollowing = false
    /// The map swoops down to the start before the runner sets off.
    @State private var startsAt = Date.distantFuture
    @State private var heading = 0.0
    /// Where the map was looking before, to return to. It cuts to a `.rect` instead of flying there.
    @State private var overview: MapCamera?

    private static let swoop = 1.6

    private var total: Double { route.segments.last?.last?.distance ?? 0 }
    /// Long runs take longer to replay, within reason (seconds).
    private var duration: Double { min(45, max(16, 14 + total / 1000 * 1.6)) }
    /// Laps of a track would spin the map around, so it stays put for those.
    private var canFollow: Bool { !reduceMotion && route.extent > 800 }

    var body: some View {
        TimelineView(.animation(paused: !scrub.isReplaying)) { context in
            Color.clear.onChange(of: context.date) { last, now in
                guard scrub.isReplaying, now >= startsAt else { return }
                // A hitch slows the runner down instead of making them jump.
                let seconds = min(now.timeIntervalSince(last), 0.1)
                scrub.advance(by: total / duration * seconds, of: total)
                follow(after: seconds)
            }
        }
        .onChange(of: scrub.isReplaying) { _, isReplaying in
            if isReplaying { start() } else { finish() }
        }
    }

    private func start() {
        isFollowing = canFollow
        guard canFollow else { return startsAt = .distantPast }
        startsAt = .now + Self.swoop
        overview = scrub.camera
        heading = bearing(at: 0) ?? 0
        if let camera = camera(at: 0) {
            withAnimation(.smooth(duration: Self.swoop)) { position = .camera(camera) }
        }
    }

    private func finish() {
        startsAt = .distantFuture
        guard isFollowing else { return }
        isFollowing = false
        withAnimation(.smooth(duration: 1.8)) { position = overview.map { .camera($0) } ?? .rect(route.mapRect) }
    }

    private func follow(after seconds: Double) {
        // Moving the map by hand takes over from the replay's camera.
        if position.positionedByUser { isFollowing = false }
        guard isFollowing, let meters = scrub.meters else { return }
        if let bearing = bearing(at: meters) {
            // The short way around, eased so corners don't jerk the map.
            let turn = (bearing - heading + 540).truncatingRemainder(dividingBy: 360) - 180
            heading += turn * min(1, seconds / 1.8)
        }
        if let camera = camera(at: meters) { position = .camera(camera) }
    }

    private func camera(at meters: Double) -> MapCamera? {
        route.point(atDistance: meters).map {
            MapCamera(centerCoordinate: $0.coordinate, distance: min(2600, max(900, route.extent * 0.4)), heading: heading, pitch: 60)
        }
    }

    /// The general direction of the run here, in degrees from north, looking past small wiggles.
    private func bearing(at meters: Double) -> Double? {
        guard let from = route.point(atDistance: max(0, meters - 100)), let to = route.point(atDistance: min(total, meters + 300)) else { return nil }
        let (a, b) = (MKMapPoint(from.coordinate), MKMapPoint(to.coordinate))
        guard a.distance(to: b) > 20 else { return nil }
        return atan2(b.x - a.x, a.y - b.y) * 180 / .pi
    }
}
