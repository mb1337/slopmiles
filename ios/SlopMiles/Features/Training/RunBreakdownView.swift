import SwiftUI

/// One row of a run's segment, lap or split list (`BreakdownRow` in `shared/runBreakdown.ts`).
nonisolated struct BreakdownRow: Hashable, Identifiable {
    /// When the row began, in seconds since the workout started.
    enum Start: Hashable {
        /// Pauses included (laps and segments).
        case elapsed(Double)
        /// Pauses left out (splits, which follow one another).
        case moving(Double)
    }

    var n: Int
    var start: Start
    /// Pauses left out.
    var seconds: Double
    var meters: Double?
    var speedMps: Double?
    var heartRate: Double?
    /// Climbing within the row when known, otherwise the net change.
    var elevationMeters: Double?
    var id: Int { n }
}

nonisolated struct BreakdownSection: Hashable, Identifiable {
    enum Kind: String { case segments, laps, splits }
    var kind: Kind
    var rows: [BreakdownRow]
    var id: Kind { kind }

    var title: String {
        switch kind {
        case .segments: String(localized: "Segments")
        case .laps: String(localized: "Laps")
        case .splits: String(localized: "Splits")
        }
    }

    func rowTitle(_ row: BreakdownRow) -> String {
        switch kind {
        case .segments: String(localized: "Segment \(row.n)")
        case .laps: String(localized: "Lap \(row.n)")
        case .splits: String(localized: "Split \(row.n)")
        }
    }
}

/// The row of a run's breakdown shown on its map.
nonisolated struct BreakdownSelection: Hashable {
    var kind: BreakdownSection.Kind
    var row: BreakdownRow
}

extension SyncedRun {
    /// What the run card lists under the run: the watch's laps or segments, then distance splits
    /// (per mile when known and wanted). Splits are left out when the watch's segments are shown,
    /// since those already break the run down by distance. Mirrors `runBreakdown` on the web.
    func breakdown(units: UnitPreference) -> [BreakdownSection] {
        var sections: [BreakdownSection] = []
        if let laps = health?.displayedLaps(units: units) {
            sections.append(BreakdownSection(
                kind: laps.first?.kind == "segment" ? .segments : .laps,
                rows: laps.map {
                    BreakdownRow(n: $0.index, start: .elapsed($0.startOffsetSeconds), seconds: $0.durationSeconds, meters: $0.distanceMeters, speedMps: $0.averageSpeedMps, heartRate: $0.averageHeartrate, elevationMeters: $0.elevationGainMeters)
                }
            ))
        }
        let splits = units == .mi && mileSplits?.isEmpty == false ? mileSplits : self.splits
        if sections.first?.kind != .segments, let splits, !splits.isEmpty {
            var elapsed = 0.0
            sections.append(BreakdownSection(
                kind: .splits,
                rows: splits.map {
                    defer { elapsed += $0.elapsedSeconds }
                    return BreakdownRow(n: $0.splitNumber, start: .moving(elapsed), seconds: $0.elapsedSeconds, meters: $0.distanceMeters, speedMps: $0.averageSpeedMps, heartRate: $0.averageHeartrate, elevationMeters: $0.elevationGainMeters ?? $0.elevationDiffMeters)
                }
            ))
        }
        return sections
    }
}

/// The run's segments or laps, and distance splits, as vertical tables with a relative-pace bar.
/// With a `route`, tapping a row highlights that part of the run on the map and elevation graph; tapping it again clears it.
struct RunBreakdownView: View {
    let run: SyncedRun
    var route: RunRoute?
    @Binding var selection: BreakdownSelection?

    @Environment(\.units) private var units

    var body: some View {
        let sections = run.breakdown(units: units.units)
        let corrected = run.hasCorrectedDistanceOrTime
        if !sections.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(sections) { section in
                    BreakdownTable(
                        title: corrected ? String(localized: "Original Watch \(section.title)") : section.title,
                        section: section,
                        mappedRows: Set(section.rows.filter { row in route.map { $0.covers($0.window(of: row)) } ?? false }.map(\.id)),
                        selection: $selection
                    )
                }
            }
        }
    }
}

// `ViewThatFits` builds a candidate only when it first tries it, and while the page animates that is on
// SwiftUI's async render thread. iOS 26 also calls the candidate's `ForEach` and geometry closures there,
// where Swift's runtime check traps if they are main-actor isolated (the default in this target). So those
// closures are `@Sendable`, and only create the `nonisolated` views below, whose bodies run on the main actor.
private struct BreakdownTable: View {
    let title: String
    let section: BreakdownSection
    /// Rows with a part of the route to show on the map.
    let mappedRows: Set<BreakdownRow.ID>
    @Binding var selection: BreakdownSelection?

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            EyebrowText(title)
            // Beside the week on iPad the bars have room to grow. Narrow phones and larger text tighten
            // the columns, then drop the bar (the pace is spelled out anyway), and only then scroll sideways.
            ViewThatFits(in: .horizontal) {
                table(spacing: 18, barWidth: 180)
                table(spacing: 14, barWidth: 90)
                table(spacing: 10)
                table(spacing: 6)
                table(spacing: 6, showsBar: false)
                ScrollView(.horizontal) { table(spacing: 10, showsBar: false) }
                    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                    .scrollIndicatorsFlash(onAppear: true)
            }
            .lineLimit(1)
            .monoFont(12, weight: .semibold)
            .foregroundStyle(SlopTheme.ink)
        }
    }

    private func table(spacing: CGFloat, barWidth: CGFloat = 36, showsBar: Bool = true) -> some View {
        let speeds = section.rows.compactMap(\.speedMps).filter { $0 > 0 }
        // Scale bars from the full-length rows, so a short final kick doesn't flatten the rest.
        let fullSpeeds = section.rows
            .filter { ($0.meters ?? 0) >= units.metersPerUnit / 2 }
            .compactMap(\.speedMps).filter { $0 > 0 }
        let scale = fullSpeeds.count >= 2 ? fullSpeeds : speeds
        let columns = BreakdownColumns(
            units: units,
            barWidth: showsBar ? barWidth : nil,
            fastest: scale.max() ?? 0,
            slowest: scale.min() ?? 0,
            marksFastest: scale.count > 1,
            hasElevation: section.rows.contains { $0.elevationMeters != nil },
            hasHeartRate: section.rows.contains { ($0.heartRate ?? 0) > 0 },
            // Rows that can be tapped are a little taller.
            rowPadding: mappedRows.isEmpty ? 5 : 8
        )

        return Grid(alignment: .leading, horizontalSpacing: spacing, verticalSpacing: 0) {
            GridRow {
                Text("#")
                Text("Time").gridColumnAlignment(.trailing)
                Text(units.unitLabel).gridColumnAlignment(.trailing)
                Text("/\(units.unitLabel)").gridColumnAlignment(.trailing)
                if showsBar { Color.clear.frame(width: barWidth, height: 1) }
                if columns.hasElevation { Text("↗\(units.units == .mi ? "ft" : "m")").gridColumnAlignment(.trailing) }
                if columns.hasHeartRate { Text("HR").gridColumnAlignment(.trailing) }
            }
            .bodyFont(9, weight: .semibold)
            .textCase(.uppercase)
            .tracking(0.5)
            .foregroundStyle(SlopTheme.faint)
            .padding(.bottom, 4)
            .accessibilityHidden(true)

            ForEach(section.rows) { @Sendable [section, columns, mappedRows] row in
                BreakdownTableRow(section: section, row: row, columns: columns, isMapped: mappedRows.contains(row.id))
            }
        }
        // Drawn over and under the whole grid, since a grid row's modifiers apply to each of its cells.
        .backgroundPreferenceValue(RowBoundsKey.self) { @Sendable [section, columns, selection, color = theme.accentSoft] bounds in
            GeometryReader { @Sendable geo in
                if let selection, selection.kind == section.kind, let anchor = bounds[selection.row.id] {
                    let frame = columns.rowFrame(geo[anchor], width: geo.size.width)
                    RoundedRectangle(cornerRadius: 6)
                        .fill(color)
                        .frame(width: frame.width + 12, height: frame.height)
                        .offset(x: -6, y: frame.minY)
                }
            }
        }
        .overlayPreferenceValue(RowBoundsKey.self) { @Sendable [section, columns, mappedRows, $selection] bounds in
            GeometryReader { @Sendable geo in
                let frames = bounds.mapValues { columns.rowFrame(geo[$0], width: geo.size.width) }
                ForEach(section.rows.filter { mappedRows.contains($0.id) }) { @Sendable row in
                    if let frame = frames[row.id] {
                        BreakdownRowButton(section: section, row: row, units: columns.units, selection: $selection)
                            .frame(width: frame.width, height: frame.height)
                            .offset(y: frame.minY)
                    }
                }
            }
        }
    }
}

/// What every row of one table shares.
private nonisolated struct BreakdownColumns {
    var units: UnitFormatter
    /// Nil without room for the bar.
    var barWidth: CGFloat?
    var fastest: Double
    var slowest: Double
    /// There's more than one row to compare.
    var marksFastest: Bool
    var hasElevation: Bool
    var hasHeartRate: Bool
    var rowPadding: CGFloat

    func rowFrame(_ cell: CGRect, width: CGFloat) -> CGRect {
        CGRect(x: 0, y: cell.minY - rowPadding, width: width, height: cell.height + rowPadding * 2)
    }
}

private nonisolated struct BreakdownTableRow: View {
    let section: BreakdownSection
    let row: BreakdownRow
    let columns: BreakdownColumns
    let isMapped: Bool

    @MainActor private static let heartRed = Color(light: Hue.rose.c600, dark: Hue.rose.c400)

    var body: some View {
        let units = columns.units
        Divider().overlay(SlopTheme.border).gridCellUnsizedAxes(.horizontal)
        GridRow {
            Text("\(row.n)").foregroundStyle(SlopTheme.faint)
                .anchorPreference(key: RowBoundsKey.self, value: .bounds) { @Sendable [id = row.id] in [id: $0] }
            Text(UnitFormatter.duration(seconds: row.seconds))
            Text(row.meters.map { (units.distanceValue(meters: $0)).formatted(.number.precision(.fractionLength(2))) } ?? "—")
                .foregroundStyle(SlopTheme.muted)
            Text(row.speedMps.map { units.paceClock(speedMps: $0) } ?? "—")
                .fontWeight(.bold)
            if let width = columns.barWidth {
                BreakdownPaceBar(speed: row.speedMps, columns: columns, width: width)
            }
            if columns.hasElevation {
                Text(row.elevationText(units: units))
                    .foregroundStyle(SlopTheme.muted)
            }
            if columns.hasHeartRate {
                Text(row.heartRate.flatMap { $0 > 0 ? "\(Int($0.rounded()))♥" : nil } ?? "")
                    .foregroundStyle(Self.heartRed)
            }
        }
        .padding(.vertical, columns.rowPadding)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(section.accessibilityLabel(row, units: units))
        // The button over the row speaks for it.
        .accessibilityHidden(isMapped)
    }
}

/// Faster rows get longer bars; the slowest still shows a stub so every row reads as a bar.
private struct BreakdownPaceBar: View {
    let speed: Double?
    let columns: BreakdownColumns
    let width: CGFloat

    @Environment(\.slop) private var theme

    private var fraction: Double {
        let (fastest, slowest) = (columns.fastest, columns.slowest)
        guard let speed, speed > 0 else { return 0 }
        guard fastest > slowest else { return 1 }
        return 0.28 + 0.72 * min(1, max(0, (speed - slowest) / (fastest - slowest)))
    }

    var body: some View {
        let isFastest = columns.marksFastest && speed == columns.fastest
        Capsule()
            .fill(SlopTheme.track)
            .frame(width: width, height: 6)
            .overlay(alignment: .leading) {
                Capsule()
                    .fill(theme.accent.opacity(isFastest ? 1 : 0.45))
                    .frame(width: width * fraction)
            }
            .clipShape(Capsule())
    }
}

/// Over a row: highlights its part of the run on the map, or clears it.
private nonisolated struct BreakdownRowButton: View {
    let section: BreakdownSection
    let row: BreakdownRow
    let units: UnitFormatter
    /// Not `@Binding`, which a `nonisolated` view can't have.
    let selection: Binding<BreakdownSelection?>

    var body: some View {
        let value = BreakdownSelection(kind: section.kind, row: row)
        let isSelected = selection.wrappedValue == value
        Button {
            withAnimation(.easeOut(duration: 0.15)) { selection.wrappedValue = isSelected ? nil : value }
        } label: {
            Color.clear.contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(section.accessibilityLabel(row, units: units))
        .accessibilityHint(isSelected ? "Shows the whole run again" : "Highlights this part on the map and elevation graph")
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private nonisolated extension BreakdownRow {
    /// "+12", "−3" or "0", in feet or meters.
    func elevationText(units: UnitFormatter) -> String {
        guard let elevationMeters else { return "" }
        let value = Int((elevationMeters * (units.units == .mi ? 3.28084 : 1)).rounded())
        return value > 0 ? "+\(value)" : value < 0 ? "−\(-value)" : "0"
    }
}

private nonisolated extension BreakdownSection {
    func accessibilityLabel(_ row: BreakdownRow, units: UnitFormatter) -> String {
        var parts = ["\(title) \(row.n)", UnitFormatter.duration(seconds: row.seconds)]
        if let meters = row.meters { parts.append(units.distance(meters: meters)) }
        if let speed = row.speedMps { parts.append(units.pace(speedMps: speed)) }
        if row.elevationMeters != nil {
            parts.append(String(localized: "\(row.elevationText(units: units)) \(units.units == .mi ? "feet" : "meters") elevation"))
        }
        if let hr = row.heartRate, hr > 0 { parts.append("\(Int(hr.rounded())) bpm") }
        return parts.joined(separator: ", ")
    }
}

/// Where each row's first cell is, to place things across the whole row.
private nonisolated struct RowBoundsKey: PreferenceKey {
    static let defaultValue: [BreakdownRow.ID: Anchor<CGRect>] = [:]
    static func reduce(value: inout [BreakdownRow.ID: Anchor<CGRect>], nextValue: () -> [BreakdownRow.ID: Anchor<CGRect>]) {
        value.merge(nextValue()) { $1 }
    }
}
