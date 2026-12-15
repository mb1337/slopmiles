import Charts
import SwiftUI

/// The Roadmap tab: the coach's macrocycles, their phases and planned vs. logged weekly volume,
/// and the assessments behind them, the initial one included even before any roadmap exists.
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
    @State private var deletingAssessment: RoadmapAssessment?
    @State private var error: ErrorMessage?

    private static let assessmentAnchor = "roadmap-assessment"
    private var today: String { session.today }

    private var cycles: [RoadmapCycle] {
        RoadmapCycle.build(
            roadmaps: session.roadmaps,
            assessments: session.roadmapAssessments,
            dataSource: session.settings?.dataSource,
            today: today
        )
    }

    var body: some View {
        let cycles = cycles
        let defaultID = RoadmapCycle.defaultID(cycles, today: today)
        let cycle = cycles.first { $0.id == (selectedID ?? defaultID) } ?? cycles.first

        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if let job = session.generationJob {
                        GenerationBanner(job: job)
                    }

                    if let cycle {
                        VStack(alignment: .leading, spacing: 16) {
                            selector(cycles, selected: cycle, isDefault: cycle.id == defaultID)
                            CycleHeader(cycle: cycle, stats: cycle.stats(
                                runs: session.runs,
                                dataSource: session.settings?.dataSource,
                                today: today,
                                timeZone: session.timeZone
                            ))
                        }
                        .padding(.bottom, 20)
                        .overlay(alignment: .bottom) { Hairline() }

                        if let roadmap = cycle.roadmap {
                            details(roadmap, source: cycle.source(in: cycles), isAssessed: cycle.isAssessed) { source in
                                show(source.id, proxy: proxy)
                            }
                            phaseList(cycle, roadmap: roadmap)
                            VolumeTrajectory(
                                roadmap: roadmap,
                                weeks: roadmap.weeks(
                                    runs: session.runs.from(source: session.settings?.dataSource),
                                    reviewDayOfWeek: session.settings?.schedule.dayOfWeek ?? 0,
                                    today: today,
                                    timeZone: session.timeZone
                                ),
                                today: today
                            )
                        }

                        if let assessment = cycle.assessment {
                            AssessmentSection(assessment: assessment) { deletingAssessment = assessment }
                                .id(assessment.id)
                                .padding(.top, cycle.roadmap == nil ? 0 : 28)
                                .overlay(alignment: .top) { if cycle.roadmap != nil { Hairline() } }
                                .id(Self.assessmentAnchor)
                        }
                    } else if !session.hasLoadedRoadmaps {
                        LoadingView(title: "Loading your roadmap…")
                            .frame(minHeight: 300)
                    } else if let loadError = session.roadmapsLoadError {
                        MascotEmptyState(String(localized: "Couldn't load your roadmap"), message: loadError) {
                            Button("Try Again") { Task { await session.refreshAll() } }
                                .buttonStyle(AccentButtonStyle(fullWidth: false))
                        }
                    } else if session.needsInitialAssessment {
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
            .onChange(of: focusKey(cycles), initial: true) { _, _ in
                applyFocus(cycles, proxy: proxy)
            }
        }
        .slopScreenBackground()
        .refreshable { await session.refreshAll() }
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
        .confirmationDialog(
            "Delete this assessment?",
            isPresented: Binding(get: { deletingAssessment != nil }, set: { if !$0 { deletingAssessment = nil } }),
            titleVisibility: .visible,
            presenting: deletingAssessment
        ) { assessment in
            Button("Delete Assessment", role: .destructive) {
                Task {
                    await $error.capture("Couldn't delete the assessment") {
                        try await session.deleteAssessment(assessment)
                        selectedID = nil
                    }
                }
            }
        } message: { _ in
            Text("The assessment is removed. Roadmaps and weekly plans built from it stay. It can't be undone.")
        }
        .errorAlert($error)
        .onChange(of: session.isGenerating) { _, isGenerating in
            // The coach may be writing to what an open dialog would delete.
            if isGenerating {
                deletingRoadmap = nil
                deletingAssessment = nil
            }
        }
        .onChange(of: cycle?.id, initial: true) { _, _ in
            expandedPhase = cycle?.currentPhaseID
        }
    }

    // MARK: Navigation

    /// Selects a cycle and scrolls to its assessment.
    private func show(_ id: String, proxy: ScrollViewProxy) {
        selectedID = id
        Task {
            try? await Task.sleep(for: .milliseconds(350))
            withAnimation(.smooth) { proxy.scrollTo(Self.assessmentAnchor, anchor: .top) }
        }
    }

    private func focusKey(_ cycles: [RoadmapCycle]) -> String {
        "\(session.roadmapFocusAssessmentID ?? "")|\(cycles.map(\.id).joined(separator: ","))"
    }

    /// Shows the assessment a tapped notification points at, once it has loaded.
    private func applyFocus(_ cycles: [RoadmapCycle], proxy: ScrollViewProxy) {
        guard let focus = session.roadmapFocusAssessmentID,
              let id = RoadmapCycle.id(forAssessment: focus, in: cycles, roadmaps: session.roadmaps)
        else { return }
        session.roadmapFocusAssessmentID = nil
        if cycles.first(where: { $0.id == id })?.assessment?.id == focus {
            show(id, proxy: proxy)
        } else {
            selectedID = id
        }
    }

    // MARK: Selector

    private func selector(_ cycles: [RoadmapCycle], selected: RoadmapCycle, isDefault: Bool) -> some View {
        let index = cycles.firstIndex { $0.id == selected.id } ?? 0
        return HStack(spacing: 8) {
            HStack(spacing: 0) {
                step("chevron.left", label: "Older cycle", enabled: index < cycles.count - 1) {
                    selectedID = cycles[index + 1].id
                }
                Hairline(vertical: true)
                Menu {
                    ForEach(cycles) { cycle in
                        Button {
                            selectedID = cycle.id
                        } label: {
                            if cycle.id == selected.id {
                                Label(title(of: cycle), systemImage: "checkmark")
                            } else {
                                Text(title(of: cycle))
                            }
                            Text(rangeLabel(cycle))
                        }
                    }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: selected.roadmap == nil ? "doc.text.magnifyingglass" : "calendar")
                            .font(.system(size: 13))
                            .foregroundStyle(SlopTheme.muted)
                        Text(rangeLabel(selected))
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
                step("chevron.right", label: "Newer cycle", enabled: index > 0) {
                    selectedID = cycles[index - 1].id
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

    /// The selector's name for a cycle (`optionMeta` in RoadmapSelector.tsx).
    private func title(of cycle: RoadmapCycle) -> String {
        if let roadmap = cycle.roadmap { return roadmap.title }
        return cycle.isInitialBaseline ? String(localized: "Initial Assessment") : String(localized: "Assessment")
    }

    private func rangeLabel(_ cycle: RoadmapCycle) -> String {
        guard let end = DateFormatting.parseDay(cycle.endDate) else {
            return DateFormatting.weekRange(cycle.startDate, cycle.endDate)
        }
        return "\(DateFormatting.monthDay(cycle.startDate)) – \(end.formatted(.dateTime.month(.abbreviated).day().year()))"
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

    private func details(
        _ roadmap: MacrocycleRoadmap,
        source: RoadmapCycle?,
        isAssessed: Bool,
        onSource: @escaping (RoadmapCycle) -> Void
    ) -> some View {
        let weeks = roadmap.phases.reduce(0) { $0 + max(1, $1.weeksCount) }
        let sourceTitle = source?.isInitialBaseline == true ? String(localized: "Initial assessment") : String(localized: "Prior assessment")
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
                // Once the cycle has its own assessment below, the one before it is secondary.
                if let source, isAssessed {
                    Button {
                        onSource(source)
                    } label: {
                        Label(sourceTitle, systemImage: "arrow.left")
                            .labelStyle(TightLabelStyle())
                            .bodyFont(11, weight: .bold)
                            .foregroundStyle(theme.accent)
                    }
                    .buttonStyle(.plain)
                }
            }

            Text(roadmap.title)
                .displayFont(22)
                .foregroundStyle(SlopTheme.ink)
                .padding(.top, 2)

            if let source, !isAssessed {
                SourceAssessmentButton(title: sourceTitle, range: rangeLabel(source)) { onSource(source) }
                    .padding(.vertical, 4)
            }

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
            .disabled(session.isGenerating)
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

    private func phaseList(_ cycle: RoadmapCycle, roadmap: MacrocycleRoadmap) -> some View {
        let spans = weekSpans(roadmap.phases)
        let current = cycle.isCurrent && cycle.daysUntilStart == 0 ? cycle.currentPhaseID : nil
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

/// The way to the assessment a roadmap was built from, while the cycle has none of its own.
private struct SourceAssessmentButton: View {
    let title: String
    let range: String
    let action: () -> Void

    @Environment(\.slop) private var theme

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: "arrow.left")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(theme.accent)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .bodyFont(14, weight: .bold)
                        .foregroundStyle(theme.accent)
                    Text("Roadmap source · \(range)")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(theme.softTint, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(theme.accent.opacity(0.35)))
            .contentShape(.rect(cornerRadius: 12))
        }
        .buttonStyle(.plain)
    }
}

// MARK: - Cycle header

private struct CycleHeader: View {
    let cycle: RoadmapCycle
    let stats: PeriodStats

    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    var body: some View {
        let total = cycle.totalDays
        let daysLeft = cycle.daysUntil
        let pct = cycle.progressPct
        // Progress counts down only for the roadmap being trained now.
        let isCurrent = cycle.isCurrent && cycle.roadmap != nil
        let daysUntilStart = cycle.daysUntilStart

        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    if daysUntilStart > 0 {
                        EyebrowText(String(localized: "Upcoming cycle"))
                        Text("Starts in")
                            .monoFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                        Text("\(daysUntilStart)")
                            .monoFont(22)
                        Text(daysUntilStart == 1 ? "day" : "days")
                            .monoFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                        Spacer(minLength: 4)
                        Text(cycle.totalWeeks == 1 ? "1 week" : "\(cycle.totalWeeks) weeks")
                            .monoFont(11)
                            .foregroundStyle(theme.accent)
                    } else if isCurrent {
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
                        Text(daysLeft <= 0 ? "Assessment on next review · \(total)d" : "\(pct)% · \(cycle.elapsedDays)/\(total)d")
                            .monoFont(11)
                            .foregroundStyle(theme.accent)
                    } else {
                        let weeks = cycle.totalWeeks
                        EyebrowText(
                            cycle.isInitialBaseline ? String(localized: "Initial baseline") : String(localized: "Completed cycle")
                        )
                        Text("\(weeks)")
                            .monoFont(22)
                        Text(weeks == 1 ? "week" : "weeks")
                            .monoFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                        Spacer(minLength: 4)
                        Text(cycle.isAssessed ? "Assessed" : "Completed")
                            .monoFont(11)
                            .foregroundStyle(Hue.emerald.strongText)
                    }
                }
                SlopProgressBar(fraction: Double(pct) / 100)
            }

            Hairline()

            StatStrip(items: [
                StatStripItem(
                    label: String(localized: "Distance"),
                    value: units.distance(km: stats.distanceKm),
                    footnote: stats.runsCount == 1 ? String(localized: "1 run") : String(localized: "\(stats.runsCount) runs")
                ),
                StatStripItem(label: String(localized: "Avg Pace"), value: stats.movingSeconds > 0 ? units.pace(speedMps: stats.avgSpeedMps) : "—"),
                StatStripItem(label: String(localized: "Elevation"), value: "+\(units.elevation(meters: stats.elevationMeters))"),
                StatStripItem(label: String(localized: "Avg HR"), value: stats.avgHeartrate.map { "\(Int($0.rounded())) bpm" } ?? "—"),
            ])
        }
    }
}

// MARK: - Assessment

/// The assessment section of the web's Roadmap view: what the coach found looking back over a
/// window of training, below its roadmap or on its own.
private struct AssessmentSection: View {
    let assessment: RoadmapAssessment
    let onDelete: () -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var copied = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            FlowLayout(spacing: 10, lineSpacing: 4) {
                EyebrowText(
                    assessment.isInitial ? String(localized: "Initial Assessment") : String(localized: "Macrocycle Assessment"),
                    color: theme.accent
                )
                if let start = assessment.windowStartDate, let end = assessment.windowEndDate {
                    Text("\(DateFormatting.weekRange(start, end)) (\(weeks)w)")
                        .monoFont(12)
                        .foregroundStyle(SlopTheme.ink)
                }
                if let race = assessment.raceName?.nonEmpty {
                    Pill(text: race, hue: .fuchsia, systemImage: "flag.fill", strong: true)
                }
                if let model = modelLabel {
                    Label(model, systemImage: "sparkles")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(11, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }
            }

            Text(summaryLine)
                .monoFont(11, weight: .medium)
                .foregroundStyle(SlopTheme.muted)

            if let reason = assessment.triggerReason?.nonEmpty {
                Text(reason)
                    .italic()
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }

            if let markdown = assessment.markdown?.nonEmpty {
                Button {
                    UIPasteboard.general.string = markdown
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
                .accessibilityLabel(copied ? "Copied" : "Copy assessment as Markdown")
            }

            Button(action: onDelete) {
                Label("Delete assessment", systemImage: "trash")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            .disabled(session.isGenerating)
            .padding(.leading, -10)

            Hairline()
                .padding(.vertical, 12)

            if let markdown = assessment.markdown?.nonEmpty {
                MarkdownView(markdown)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
            } else {
                Text("This assessment has no write-up.")
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var weeks: Int {
        if let days = assessment.lookbackDays { return max(1, Int((days / 7).rounded())) }
        guard let start = assessment.windowStartDate, let end = assessment.windowEndDate else { return 1 }
        return max(1, Int((Double((DateFormatting.daysBetween(start, end) ?? 0) + 1) / 7).rounded()))
    }

    private var modelLabel: String? {
        if assessment.generatorMode == "demo_fallback" { return String(localized: "Preview") }
        return assessment.modelUsed?.nonEmpty
    }

    /// "12 runs · 6h 40m · 58.2 mi · 148 bpm avg · Generated Dec 1, 2026 at 7:02 AM"
    private var summaryLine: String {
        let runs = assessment.runsCount ?? 0
        var parts = [
            runs == 1 ? String(localized: "1 run") : String(localized: "\(runs) runs"),
            UnitFormatter.minutes((assessment.totalMovingSeconds ?? 0) / 60),
            units.distance(km: assessment.totalDistanceKm ?? 0),
        ]
        if let hr = assessment.avgHeartrate, hr > 0 {
            parts.append(String(localized: "\(Int(hr.rounded())) bpm avg"))
        }
        if let created = assessment.createdAt.flatMap(DateFormatting.parseTimestamp) {
            parts.append(String(localized: "Generated \(created.formatted(date: .abbreviated, time: .shortened))"))
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Volume trajectory

private struct VolumeTrajectory: View {
    let roadmap: MacrocycleRoadmap
    let weeks: [RoadmapWeek]
    let today: String
    @Environment(\.slop) private var theme

    var body: some View {
        if weeks.count >= 2 {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("Volume Trajectory")
                        .displayFont(17)
                    Spacer()
                    Text("\(weeks.count) weeks")
                        .monoFont(12, weight: .medium)
                        .foregroundStyle(SlopTheme.muted)
                }
                Text("Planned weekly target (bars) vs. logged minutes (line)")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)

                let top = max(weeks.map(\.targetMax).max() ?? 0, weeks.compactMap(\.loggedMinutes).max() ?? 0, 60) * 1.1
                let labels = Set(RoadmapWeek.axisLabels(weeks))
                Chart {
                    // Every week keeps its place on the axis, with or without a target.
                    ForEach(weeks) { week in
                        let bar = week.targetBar(minHeight: top * 0.04) ?? 0...0
                        BarMark(
                            x: .value("Week", week.label),
                            yStart: .value("Target min", bar.lowerBound),
                            yEnd: .value("Target max", bar.upperBound),
                            width: .ratio(0.7)
                        )
                        .foregroundStyle(theme.accent.opacity(0.28))
                        .clipShape(.rect(cornerRadius: 4))
                    }
                    ForEach(weeks.filter { $0.loggedMinutes != nil }) { week in
                        LineMark(x: .value("Week", week.label), y: .value("Logged", week.loggedMinutes ?? 0))
                            .foregroundStyle(theme.accent)
                            .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round))
                            .interpolationMethod(.monotone)
                            .symbol(.circle)
                            .symbolSize(24)
                    }
                    if let current = weeks.last(where: { $0.startDate <= today }), roadmap.covers(today) {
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
                    // A category axis marks every week even when given fewer values, so skip labels here.
                    AxisMarks { value in
                        if let label = value.as(String.self), labels.contains(label) {
                            AxisValueLabel {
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
