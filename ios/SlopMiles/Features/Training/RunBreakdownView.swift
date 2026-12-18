import SwiftUI

/// One row of a run's segment, lap or split list (`BreakdownRow` in `shared/runBreakdown.ts`).
struct BreakdownRow: Hashable, Identifiable {
    var n: Int
    var seconds: Double
    var meters: Double?
    var speedMps: Double?
    var heartRate: Double?
    /// Climbing within the row when known, otherwise the net change (Strava splits).
    var elevationMeters: Double?
    var id: Int { n }
}

struct BreakdownSection: Hashable, Identifiable {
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
}

extension StravaRun {
    /// What the run card lists under the run: the watch's laps or segments, then distance splits
    /// (per mile when known and wanted). Splits are left out when the watch's segments are shown,
    /// since those already break the run down by distance. Mirrors `runBreakdown` on the web.
    func breakdown(units: UnitPreference) -> [BreakdownSection] {
        var sections: [BreakdownSection] = []
        if let laps = health?.displayedLaps(units: units) {
            sections.append(BreakdownSection(
                kind: laps.first?.kind == "segment" ? .segments : .laps,
                rows: laps.map {
                    BreakdownRow(n: $0.index, seconds: $0.durationSeconds, meters: $0.distanceMeters, speedMps: $0.averageSpeedMps, heartRate: $0.averageHeartrate, elevationMeters: $0.elevationGainMeters)
                }
            ))
        }
        let splits = units == .mi && mileSplits?.isEmpty == false ? mileSplits : self.splits
        if sections.first?.kind != .segments, let splits, !splits.isEmpty {
            sections.append(BreakdownSection(
                kind: .splits,
                rows: splits.map {
                    BreakdownRow(n: $0.splitNumber, seconds: $0.elapsedSeconds, meters: $0.distanceMeters, speedMps: $0.averageSpeedMps, heartRate: $0.averageHeartrate, elevationMeters: $0.elevationGainMeters ?? $0.elevationDiffMeters)
                }
            ))
        }
        return sections
    }
}

/// The run's segments or laps, and distance splits, as vertical tables with a relative-pace bar.
struct RunBreakdownView: View {
    let run: StravaRun

    @Environment(\.units) private var units

    var body: some View {
        let sections = run.breakdown(units: units.units)
        let corrected = run.hasCorrectedDistanceOrTime
        if !sections.isEmpty {
            VStack(alignment: .leading, spacing: 14) {
                ForEach(sections) { section in
                    BreakdownTable(
                        title: corrected ? String(localized: "Original Watch \(section.title)") : section.title,
                        section: section
                    )
                }
            }
        }
    }
}

private struct BreakdownTable: View {
    let title: String
    let section: BreakdownSection

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    private static let heartRed = Color(light: Hue.rose.c600, dark: Hue.rose.c400)

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            EyebrowText(title)
            // Narrow phones and larger text tighten the columns, then drop the bar (the pace is
            // spelled out anyway), and only then scroll sideways.
            ViewThatFits(in: .horizontal) {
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

    private func table(spacing: CGFloat, showsBar: Bool = true) -> some View {
        let speeds = section.rows.compactMap(\.speedMps).filter { $0 > 0 }
        // Scale bars from the full-length rows, so a short final kick doesn't flatten the rest.
        let fullSpeeds = section.rows
            .filter { ($0.meters ?? 0) >= units.metersPerUnit / 2 }
            .compactMap(\.speedMps).filter { $0 > 0 }
        let scale = fullSpeeds.count >= 2 ? fullSpeeds : speeds
        let scaleMax = scale.max() ?? 0
        let scaleMin = scale.min() ?? 0
        let hasHeartRate = section.rows.contains { ($0.heartRate ?? 0) > 0 }
        let hasElevation = section.rows.contains { $0.elevationMeters != nil }

        return Grid(alignment: .leading, horizontalSpacing: spacing, verticalSpacing: 0) {
            GridRow {
                Text("#")
                Text("Time").gridColumnAlignment(.trailing)
                Text(units.unitLabel).gridColumnAlignment(.trailing)
                Text("/\(units.unitLabel)").gridColumnAlignment(.trailing)
                if showsBar { Color.clear.frame(width: Self.barWidth, height: 1) }
                if hasElevation { Text("↗\(units.units == .mi ? "ft" : "m")").gridColumnAlignment(.trailing) }
                if hasHeartRate { Text("HR").gridColumnAlignment(.trailing) }
            }
            .bodyFont(9, weight: .semibold)
            .textCase(.uppercase)
            .tracking(0.5)
            .foregroundStyle(SlopTheme.faint)
            .padding(.bottom, 4)
            .accessibilityHidden(true)

            ForEach(section.rows) { row in
                Divider().overlay(SlopTheme.border).gridCellUnsizedAxes(.horizontal)
                GridRow {
                    Text("\(row.n)").foregroundStyle(SlopTheme.faint)
                    Text(UnitFormatter.duration(seconds: row.seconds))
                    Text(row.meters.map { (units.distanceValue(meters: $0)).formatted(.number.precision(.fractionLength(2))) } ?? "—")
                        .foregroundStyle(SlopTheme.muted)
                    Text(row.speedMps.map { units.paceClock(speedMps: $0) } ?? "—")
                        .fontWeight(.bold)
                    if showsBar {
                        paceBar(row.speedMps, fastest: scaleMax, slowest: scaleMin, isFastest: scale.count > 1 && row.speedMps == scaleMax)
                    }
                    if hasElevation {
                        Text(elevationText(row.elevationMeters))
                            .foregroundStyle(SlopTheme.muted)
                    }
                    if hasHeartRate {
                        Text(row.heartRate.flatMap { $0 > 0 ? "\(Int($0.rounded()))♥" : nil } ?? "")
                            .foregroundStyle(Self.heartRed)
                    }
                }
                .padding(.vertical, 5)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(accessibilityLabel(row))
            }
        }
    }

    /// Faster rows get longer bars; the slowest still shows a stub so every row reads as a bar.
    private func paceBar(_ speed: Double?, fastest: Double, slowest: Double, isFastest: Bool) -> some View {
        let fraction: Double = {
            guard let speed, speed > 0 else { return 0 }
            guard fastest > slowest else { return 1 }
            return 0.28 + 0.72 * min(1, max(0, (speed - slowest) / (fastest - slowest)))
        }()
        return Capsule()
            .fill(SlopTheme.track)
            .frame(width: Self.barWidth, height: 6)
            .overlay(alignment: .leading) {
                GeometryReader { geo in
                    Capsule()
                        .fill(theme.accent.opacity(isFastest ? 1 : 0.45))
                        .frame(width: geo.size.width * fraction)
                }
            }
            .clipShape(Capsule())
    }

    private static let barWidth: CGFloat = 36

    private var elevationFactor: Double { units.units == .mi ? 3.28084 : 1 }

    /// "+12", "−3" or "0", in feet or meters.
    private func elevationText(_ meters: Double?) -> String {
        guard let meters else { return "" }
        let value = Int((meters * elevationFactor).rounded())
        return value > 0 ? "+\(value)" : value < 0 ? "−\(-value)" : "0"
    }

    private func accessibilityLabel(_ row: BreakdownRow) -> String {
        var parts = ["\(section.title) \(row.n)", UnitFormatter.duration(seconds: row.seconds)]
        if let meters = row.meters { parts.append(units.distance(meters: meters)) }
        if let speed = row.speedMps { parts.append(units.pace(speedMps: speed)) }
        if let elevation = row.elevationMeters {
            parts.append(String(localized: "\(elevationText(elevation)) \(units.units == .mi ? "feet" : "meters") elevation"))
        }
        if let hr = row.heartRate, hr > 0 { parts.append("\(Int(hr.rounded())) bpm") }
        return parts.joined(separator: ", ")
    }
}
