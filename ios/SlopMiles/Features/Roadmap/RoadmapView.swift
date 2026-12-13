import Charts
import SwiftUI

/// The Roadmap tab: the coach's macrocycle, its phases and planned vs. logged weekly volume.
struct RoadmapView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    @State private var selectedID: String?
    @State private var expandedPhase: String?
    @State private var reveal = AccordionReveal()
    @State private var scrollPosition = ScrollPosition()
    @State private var copied = false
    @State private var deletingRoadmap: MacrocycleRoadmap?
    @State private var error: ErrorMessage?

    private var today: String { DateFormatting.today }

    private var cycles: [RoadmapCycle] {
        RoadmapCycle.build(
            roadmaps: session.roadmaps,
            assessments: session.roadmapAssessments,
            dataSource: session.settings?.dataSource,
            today: today
        )
    }

    /// `getDefaultMacrocycleId`: the current cycle, else the one covering today, else the newest.
    private func defaultID(_ cycles: [RoadmapCycle]) -> String? {
        cycles.first { $0.isCurrent }?.id
            ?? cycles.first { $0.roadmap.covers(today) }?.id
            ?? cycles.first?.id
    }

    var body: some View {
        let cycles = cycles
        let roadmaps = cycles.map(\.roadmap)
        let defaultID = defaultID(cycles)
        let cycle = cycles.first { $0.id == (selectedID ?? defaultID) } ?? cycles.first
        let roadmap = cycle?.roadmap

        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                if let cycle, let roadmap {
                    VStack(alignment: .leading, spacing: 16) {
                        selector(roadmaps, selected: roadmap, isDefault: roadmap.id == defaultID)
                        CycleHeader(cycle: cycle, runs: session.runs)
                    }
                    .padding(.bottom, 20)
                    .overlay(alignment: .bottom) { Hairline() }

                    details(roadmap)
                    phaseList(cycle)
                    VolumeTrajectory(roadmap: roadmap, runs: session.runs)
                } else if !session.hasLoadedRoadmaps {
                    LoadingView(title: "Loading your roadmap…")
                        .frame(minHeight: 300)
                } else if session.needsInitialAssessment {
                    if let job = session.generationJob {
                        GenerationBanner(job: job)
                    }
                    MascotEmptyState(
                        String(localized: "No roadmap yet"),
                        message: String(localized: "Your coach builds a multi-week macrocycle roadmap from your initial assessment, along with your first weekly plan.")
                    ) {
                        InitialAssessmentButton(fullWidth: false)
                    }
                } else {
                    MascotEmptyState(
                        String(localized: "No roadmap yet"),
                        message: String(localized: "Your coach assesses each completed cycle and designs the next roadmap. Ask Coach to build one now.")
                    )
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 20)
            .padding(.bottom, 32)
            .accordionContent()
        }
        .accordionScrollView(reveal, position: $scrollPosition)
        .slopScreenBackground()
        .refreshable { await session.loadRoadmaps() }
        .confirmationDialog(
            "Delete this roadmap?",
            isPresented: Binding(get: { deletingRoadmap != nil }, set: { if !$0 { deletingRoadmap = nil } }),
            titleVisibility: .visible,
            presenting: deletingRoadmap
        ) { roadmap in
            Button("Delete Roadmap", role: .destructive) {
                Task {
                    await $error.capture("Couldn't delete the roadmap") {
                        try await session.deleteRoadmap(roadmap)
                        selectedID = nil
                    }
                }
            }
        } message: { roadmap in
            Text("\(roadmap.title) and its phases are removed. Your weekly plans stay. It can't be undone.")
        }
        .errorAlert($error)
        .onChange(of: roadmap?.id, initial: true) { _, _ in
            expandedPhase = cycle?.currentPhaseID
        }
    }

    // MARK: Selector

    private func selector(_ roadmaps: [MacrocycleRoadmap], selected: MacrocycleRoadmap, isDefault: Bool) -> some View {
        let index = roadmaps.firstIndex { $0.id == selected.id } ?? 0
        return HStack(spacing: 8) {
            HStack(spacing: 0) {
                step("chevron.left", label: "Older roadmap", enabled: index < roadmaps.count - 1) {
                    selectedID = roadmaps[index + 1].id
                }
                Hairline(vertical: true)
                Menu {
                    ForEach(roadmaps) { roadmap in
                        Button {
                            selectedID = roadmap.id
                        } label: {
                            if roadmap.id == selected.id {
                                Label(roadmap.title, systemImage: "checkmark")
                            } else {
                                Text(roadmap.title)
                            }
                            Text(rangeLabel(roadmap, withYear: true))
                        }
                    }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "calendar")
                            .font(.system(size: 13))
                            .foregroundStyle(SlopTheme.muted)
                        Text(rangeLabel(selected, withYear: true))
                            .bodyFont(14, weight: .bold)
                            .foregroundStyle(SlopTheme.ink)
                            .lineLimit(1)
                            .truncationMode(.tail)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(SlopTheme.muted)
                    }
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .contentShape(.rect)
                }
                Hairline(vertical: true)
                step("chevron.right", label: "Newer roadmap", enabled: index > 0) {
                    selectedID = roadmaps[index - 1].id
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .background(theme.ground, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))

            Button("Current") { selectedID = nil }
                .bodyFont(12, weight: .bold)
                .foregroundStyle(isDefault ? SlopTheme.muted : SlopTheme.ink)
                .padding(.horizontal, 14)
                .frame(minHeight: 46)
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
                .opacity(isDefault ? 0.55 : 1)
                .disabled(isDefault)
                .buttonStyle(.plain)
        }
    }

    private func rangeLabel(_ roadmap: MacrocycleRoadmap, withYear: Bool) -> String {
        guard withYear, let end = DateFormatting.parseDay(roadmap.endDate) else {
            return DateFormatting.weekRange(roadmap.startDate, roadmap.endDate)
        }
        return "\(DateFormatting.monthDay(roadmap.startDate)) – \(end.formatted(.dateTime.month(.abbreviated).day().year()))"
    }

    private func step(_ symbol: String, label: LocalizedStringKey, enabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(SlopTheme.body)
                .frame(width: 44, height: 46)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.35)
        .accessibilityLabel(label)
    }

    // MARK: Details

    private func details(_ roadmap: MacrocycleRoadmap) -> some View {
        let weeks = roadmap.phases.reduce(0) { $0 + max(1, $1.weeksCount) }
        return VStack(alignment: .leading, spacing: 8) {
            FlowLayout(spacing: 10, lineSpacing: 4) {
                EyebrowText(String(localized: "Macrocycle Roadmap"), color: theme.accent)
                Text("\(DateFormatting.weekRange(roadmap.startDate, roadmap.endDate)) (\(weeks)w · \(roadmap.phases.count) \(roadmap.phases.count == 1 ? "phase" : "phases"))")
                    .monoFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.secondary)
                if let race = roadmap.goalRaceName?.nonEmpty {
                    Pill(
                        text: roadmap.goalRaceDate.map { "\(race) · \(DateFormatting.monthDay($0))" } ?? race,
                        hue: .fuchsia,
                        systemImage: "flag.fill",
                        strong: true
                    )
                }
                Label(roadmap.generatorMode == "demo_fallback" ? String(localized: "Preview") : roadmap.modelUsed, systemImage: "sparkles")
                    .labelStyle(TightLabelStyle())
                    .bodyFont(11, weight: .semibold)
                    .foregroundStyle(SlopTheme.muted)
            }

            Text(roadmap.title)
                .displayFont(22)
                .foregroundStyle(SlopTheme.ink)
                .padding(.top, 2)

            if let summary = roadmap.summary.nonEmpty {
                MarkdownView(summary)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
            }

            Button {
                UIPasteboard.general.string = markdown(roadmap)
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(2))
                    copied = false
                }
            } label: {
                Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle())
            .padding(.leading, -10)

            Button {
                deletingRoadmap = roadmap
            } label: {
                Label("Delete roadmap", systemImage: "trash")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            .padding(.leading, -10)
        }
    }

    private func markdown(_ roadmap: MacrocycleRoadmap) -> String {
        var lines = ["# \(roadmap.title)", "", "\(DateFormatting.weekRange(roadmap.startDate, roadmap.endDate))", ""]
        if let summary = roadmap.summary.nonEmpty { lines += [summary, ""] }
        for phase in roadmap.phases {
            lines.append("## \(phase.name) (\(phase.phaseType.label), \(phase.weeksCount)w)")
            lines.append("\(DateFormatting.weekRange(phase.startDate, phase.endDate)) · \(volumeRange(phase))")
            if let details = phase.details.nonEmpty { lines += ["", details] }
            lines.append("")
        }
        return lines.joined(separator: "\n")
    }

    // MARK: Phases

    private func phaseList(_ cycle: RoadmapCycle) -> some View {
        let roadmap = cycle.roadmap
        let spans = weekSpans(roadmap.phases)
        let current = cycle.isCurrent ? cycle.currentPhaseID : nil
        return VStack(spacing: 0) {
            ForEach(Array(roadmap.phases.enumerated()), id: \.element.id) { index, phase in
                if index > 0 { Hairline() }
                PhaseRow(
                    phase: phase,
                    weekSpan: spans[phase.id] ?? "\(phase.weeksCount)w",
                    isCurrent: current == phase.id,
                    isOpen: expandedPhase == phase.id,
                    distanceRange: distanceRange(phase),
                    volumeRange: volumeRange(phase)
                ) {
                    reveal.toggle(phase.id, in: $expandedPhase)
                }
                .accordionRow(phase.id, reveal: reveal, position: $scrollPosition)
            }
        }
        .slopOutlined()
    }

    private func weekSpans(_ phases: [RoadmapPhase]) -> [String: String] {
        var map: [String: String] = [:]
        var cursor = 1
        for phase in phases {
            let end = cursor + max(1, phase.weeksCount) - 1
            map[phase.id] = cursor == end ? "W\(cursor)" : "W\(cursor)–W\(end)"
            cursor = end + 1
        }
        return map
    }

    private func volumeRange(_ phase: RoadmapPhase) -> String {
        let a = Int(phase.targetWeeklyMinutesMin.rounded()), b = Int(phase.targetWeeklyMinutesMax.rounded())
        return a == b ? "\(a)m/wk" : "\(a)-\(b)m/wk"
    }

    private func distanceRange(_ phase: RoadmapPhase) -> String? {
        let factor = units.units == .mi ? 1 / 1.609344 : 1
        let a = phase.targetWeeklyDistanceKmMin.map { Int(($0 * factor).rounded()) }
        let b = phase.targetWeeklyDistanceKmMax.map { Int(($0 * factor).rounded()) }
        switch (a, b) {
        case let (a?, b?) where a != b: return "\(a)–\(b) \(units.unitLabel)/wk"
        case let (a?, _): return "\(a) \(units.unitLabel)/wk"
        case let (nil, b?): return "\(b) \(units.unitLabel)/wk"
        default: return nil
        }
    }
}

// MARK: - Phase styles (PHASE_STYLES in src/lib/format.ts)

@MainActor
extension PhaseType {
    var label: String {
        switch self {
        case .base: String(localized: "Base")
        case .build: String(localized: "Build")
        case .peak: String(localized: "Peak")
        case .taper: String(localized: "Taper")
        case .race: String(localized: "Race")
        case .recovery: String(localized: "Recovery")
        case .transition: String(localized: "Transition")
        }
    }

    var hue: Hue {
        switch self {
        case .base: .emerald
        case .build: .amber
        case .peak: .orange
        case .taper: .sky
        case .race: .fuchsia
        case .recovery: .teal
        case .transition: .stone
        }
    }

    var color: Color {
        switch self {
        case .base: Color(hex: 0x10B981)
        case .build: Color(hex: 0xF59E0B)
        case .peak: Color(hex: 0xEA580C)
        case .taper: Color(hex: 0x0284C7)
        case .race: Color(hex: 0xC026D3)
        case .recovery: Color(hex: 0x14B8A6)
        case .transition: Color(hex: 0x78716C)
        }
    }
}

private struct PhaseRow: View {
    let phase: RoadmapPhase
    let weekSpan: String
    let isCurrent: Bool
    let isOpen: Bool
    let distanceRange: String?
    let volumeRange: String
    let onToggle: () -> Void

    @Environment(\.slop) private var theme

    private var expandable: Bool { distanceRange != nil || phase.details.nonEmpty != nil }

    var body: some View {
        VStack(spacing: 0) {
            Button(action: onToggle) {
                HStack(spacing: 12) {
                    Capsule()
                        .fill(phase.phaseType.color)
                        .frame(width: 4, height: 36)
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Pill(text: phase.phaseType.label, hue: phase.phaseType.hue)
                            Text("\(weekSpan) · \(phase.weeksCount)w")
                                .monoFont(10)
                                .foregroundStyle(SlopTheme.muted)
                            if isCurrent {
                                Text("Now")
                                    .bodyFont(10, weight: .bold)
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 6)
                                    .background(theme.accentSolid, in: .rect(cornerRadius: 4))
                            }
                        }
                        Text(phase.name)
                            .bodyFont(15, weight: .bold)
                            .foregroundStyle(SlopTheme.ink)
                            .lineLimit(1)
                        HStack(spacing: 0) {
                            Text(DateFormatting.weekRange(phase.startDate, phase.endDate))
                                .foregroundStyle(SlopTheme.muted)
                            DotSeparator()
                            Text(volumeRange)
                                .fontWeight(.semibold)
                                .foregroundStyle(SlopTheme.ink)
                        }
                        .monoFont(11, weight: .medium)
                        .lineLimit(1)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if expandable {
                        Image(systemName: "chevron.down")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(isOpen ? theme.accent : SlopTheme.faint)
                            .rotationEffect(.degrees(isOpen ? 180 : 0))
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(!expandable)

            if isOpen, expandable {
                VStack(alignment: .leading, spacing: 0) {
                    Hairline()
                    VStack(alignment: .leading, spacing: 12) {
                        if let distanceRange {
                            Text("\(Text("Est. distance:").foregroundStyle(SlopTheme.muted)) \(Text(distanceRange).foregroundStyle(SlopTheme.ink))")
                                .monoFont(11, weight: .semibold)
                        }
                        if let details = phase.details.nonEmpty {
                            MarkdownView(details)
                                .bodyFont(14)
                                .foregroundStyle(SlopTheme.body)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(theme.ground)
                }
                .transition(.opacity)
            }
        }
        .background(isOpen && expandable ? theme.panel.opacity(0.6) : theme.ground)
        // Keeps the detail inside the row while it grows or shrinks.
        .clipped()
    }
}

// MARK: - Cycle header

private struct CycleHeader: View {
    let cycle: RoadmapCycle
    let runs: [StravaRun]

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    var body: some View {
        let today = DateFormatting.today
        let roadmap = cycle.roadmap
        let total = cycle.totalDays
        let elapsed = cycle.elapsedDays
        let daysLeft = cycle.daysUntil
        let pct = cycle.progressPct
        let isCurrent = cycle.isCurrent
        let periodRuns = runs.filter { $0.localDay >= roadmap.startDate && $0.localDay <= min(roadmap.endDate, today) }

        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if isCurrent {
                        EyebrowText(String(localized: "Current cycle"))
                        if daysLeft <= 0 {
                            Text("Cycle complete")
                                .monoFont(20)
                        } else {
                            Text("\(daysLeft)")
                                .monoFont(22)
                            Text(daysLeft == 1 ? "day left" : "days left")
                                .monoFont(12, weight: .semibold)
                                .foregroundStyle(SlopTheme.muted)
                        }
                        Spacer(minLength: 4)
                        Text(daysLeft <= 0 ? "Assessment on next review · \(total)d" : "\(pct)% · \(elapsed)/\(total)d")
                            .monoFont(11)
                            .foregroundStyle(theme.accent)
                    } else {
                        let weeks = Int((Double(total) / 7).rounded())
                        EyebrowText(cycle.isFuture ? String(localized: "Upcoming cycle") : String(localized: "Completed cycle"))
                        Text("\(weeks)")
                            .monoFont(22)
                        Text(weeks == 1 ? "week" : "weeks")
                            .monoFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                        Spacer(minLength: 4)
                        if !cycle.isFuture {
                            Text("Completed")
                                .monoFont(11)
                                .foregroundStyle(Hue.emerald.strongText)
                        }
                    }
                }
                SlopProgressBar(fraction: Double(pct) / 100)
            }

            Hairline()

            let distanceKm = periodRuns.reduce(0) { $0 + $1.distanceMeters } / 1000
            let moving = periodRuns.reduce(0) { $0 + $1.movingTimeSeconds }
            let hr = periodRuns.compactMap(\.averageHeartrate)
            StatStrip(items: [
                StatStripItem(
                    label: String(localized: "Distance"),
                    value: units.distance(km: distanceKm),
                    footnote: periodRuns.count == 1 ? String(localized: "1 run") : String(localized: "\(periodRuns.count) runs")
                ),
                StatStripItem(label: String(localized: "Avg Pace"), value: moving > 0 ? units.pace(speedMps: distanceKm * 1000 / moving) : "—"),
                StatStripItem(label: String(localized: "Elevation"), value: "+\(units.elevation(meters: periodRuns.reduce(0) { $0 + $1.totalElevationGainMeters }))"),
                StatStripItem(label: String(localized: "Avg HR"), value: hr.isEmpty ? "—" : "\(Int((hr.reduce(0, +) / Double(hr.count)).rounded())) bpm"),
            ])
        }
    }
}

// MARK: - Volume trajectory

private struct VolumeTrajectory: View {
    let roadmap: MacrocycleRoadmap
    let runs: [StravaRun]
    @Environment(\.slop) private var theme

    private struct WeekPoint: Identifiable {
        let id: Int
        let start: String
        let label: String
        let targetMin: Double
        let targetMax: Double
        let actual: Double?
    }

    private var points: [WeekPoint] {
        let today = DateFormatting.today
        var result: [WeekPoint] = []
        var cursor = roadmap.startDate
        var number = 1
        while cursor <= roadmap.endDate, number <= 60 {
            let end = TrainingWeekBuilder.addDays(cursor, 6)
            let phase = roadmap.phase(on: cursor)
            let start = cursor
            let minutes = runs.filter { $0.localDay >= start && $0.localDay <= end }.reduce(0) { $0 + $1.movingTimeSeconds } / 60
            result.append(WeekPoint(
                id: number,
                start: cursor,
                label: "W\(number)",
                targetMin: phase?.targetWeeklyMinutesMin ?? 0,
                targetMax: phase?.targetWeeklyMinutesMax ?? 0,
                actual: cursor > today ? nil : minutes.rounded()
            ))
            cursor = TrainingWeekBuilder.addDays(cursor, 7)
            number += 1
        }
        return result
    }

    var body: some View {
        let points = points
        if points.count >= 2 {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Volume Trajectory")
                        .displayFont(17)
                    Spacer()
                    Text("\(points.count) weeks")
                        .monoFont(12, weight: .medium)
                        .foregroundStyle(SlopTheme.muted)
                }
                Text("Planned weekly target (bars) vs. logged minutes (line)")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)

                let top = max(points.map(\.targetMax).max() ?? 0, points.compactMap(\.actual).max() ?? 0, 60) * 1.1
                Chart {
                    ForEach(points) { point in
                        BarMark(
                            x: .value("Week", point.label),
                            yStart: .value("Target min", point.targetMin),
                            yEnd: .value("Target max", point.targetMax),
                            width: .ratio(0.7)
                        )
                        .foregroundStyle(theme.softTint)
                        .clipShape(.rect(cornerRadius: 4))
                    }
                    ForEach(points.filter { $0.actual != nil }) { point in
                        LineMark(x: .value("Week", point.label), y: .value("Logged", point.actual ?? 0))
                            .foregroundStyle(theme.accent)
                            .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round))
                            .interpolationMethod(.monotone)
                            .symbol(.circle)
                            .symbolSize(24)
                    }
                    if let current = points.last(where: { $0.start <= DateFormatting.today }), roadmap.covers(DateFormatting.today) {
                        RuleMark(x: .value("Week", current.label))
                            .foregroundStyle(theme.accent.opacity(0.35))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                    }
                }
                .chartYScale(domain: 0...top)
                .chartYAxis {
                    AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                            .foregroundStyle(SlopTheme.borderStrong)
                        AxisValueLabel {
                            if let minutes = value.as(Double.self) {
                                Text("\(Int(minutes))m").bodyFont(11).foregroundStyle(SlopTheme.muted)
                            }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks { value in
                        AxisValueLabel {
                            if let label = value.as(String.self) {
                                Text(label).monoFont(10, weight: .medium).foregroundStyle(SlopTheme.muted)
                            }
                        }
                    }
                }
                .frame(height: 220)
                .padding(.top, 6)
                .accessibilityLabel("Planned versus logged weekly minutes")
            }
            .padding(.top, 28)
            .overlay(alignment: .top) { Hairline() }
        }
    }
}
