import Charts
import SwiftUI

/// The Roadmap tab: the coach's macrocycles, their phases and planned vs. logged weekly volume,
/// and the assessments behind them, the initial one included even before any roadmap exists.
/// Laid out like Training, with phases in place of days.
struct RoadmapView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    @State private var selectedID: String?
    /// The open phase. Beside the list one is always open, so nil shows the current phase.
    @State private var expandedPhase: String?
    @State private var isSplit = false
    @State private var reveal = AccordionReveal()
    @State private var scrollPosition = ScrollPosition()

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
                        VStack(alignment: .leading, spacing: 8) {
                            selector(cycles, selected: cycle, isDefault: cycle.id == defaultID)
                            CycleTotals(cycle: cycle, stats: cycle.stats(
                                runs: session.runs,
                                dataSource: session.settings?.dataSource,
                                today: today,
                                timeZone: session.timeZone
                            ))
                        }

                        if let roadmap = cycle.roadmap {
                            let weeks = roadmap.weeks(
                                runs: session.runs.from(source: session.settings?.dataSource),
                                reviewDayOfWeek: session.settings?.schedule.dayOfWeek ?? 0,
                                today: today,
                                cutoff: cycle.assessment?.windowEndDate,
                                timeZone: session.timeZone
                            )
                            details(roadmap, cycle: cycle)
                            phaseList(cycle, roadmap: roadmap, weeks: weeks)
                            VolumeTrajectory(roadmap: roadmap, weeks: weeks, today: today)
                        }

                        if let assessment = cycle.assessment {
                            AssessmentSection(assessment: assessment)
                                .marksRead(isUnread: session.unread.assessmentIds.contains(assessment.id)) {
                                    Task { await session.markAssessmentRead(assessment.id) }
                                }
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
                            RunReviewButton(fullWidth: false)
                        }
                    } else {
                        MascotEmptyState(
                            String(localized: "No roadmap yet"),
                            message: String(localized: "Your coach assesses each completed cycle and designs the next roadmap. Ask Coach to build one now.")
                        )
                    }
                }
                .splitPageMargins(isSplit: isSplit)
                .accordionContent()
            }
            .accordionScrollView(reveal, position: $scrollPosition)
            .measuresSplit($isSplit)
            .onChange(of: focusKey(cycles), initial: true) { _, _ in
                applyFocus(cycles, proxy: proxy)
            }
        }
        .slopScreenBackground()
        .refreshable { await session.refreshAll() }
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
        return PeriodSelector(
            title: rangeLabel(selected),
            menuLabel: "Choose cycle, \(rangeLabel(selected))",
            previousLabel: "Older cycle",
            nextLabel: "Newer cycle",
            onPrevious: index < cycles.count - 1 ? { selectedID = cycles[index + 1].id } : nil,
            onNext: index > 0 ? { selectedID = cycles[index - 1].id } : nil,
            onCurrent: isDefault ? nil : { selectedID = nil },
            unreadLabel: cycles.contains(where: isUnread) ? "New assessment" : nil
        ) {
            ForEach(cycles) { cycle in
                Button {
                    selectedID = cycle.id
                } label: {
                    if cycle.id == selected.id {
                        Label(title(of: cycle), systemImage: "checkmark")
                    } else if isUnread(cycle) {
                        Label(title(of: cycle), systemImage: "circle.fill")
                    } else {
                        Text(title(of: cycle))
                    }
                    Text(isUnread(cycle) ? "\(rangeLabel(cycle)) · New assessment" : rangeLabel(cycle))
                }
            }
        }
    }

    private func isUnread(_ cycle: RoadmapCycle) -> Bool {
        cycle.assessment.map { session.unread.assessmentIds.contains($0.id) } ?? false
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

    // MARK: Details

    private func details(_ roadmap: MacrocycleRoadmap, cycle: RoadmapCycle) -> some View {
        let weeks = cycle.totalWeeks == 1 ? String(localized: "1 week") : String(localized: "\(cycle.totalWeeks) weeks")
        let phases = roadmap.phases.count == 1 ? String(localized: "1 phase") : String(localized: "\(roadmap.phases.count) phases")
        return VStack(alignment: .leading, spacing: 6) {
            Text(roadmap.title)
                .displayFont(20)
                .foregroundStyle(SlopTheme.ink)
                .accessibilityAddTraits(.isHeader)

            FlowLayout(spacing: 12, lineSpacing: 4) {
                if let race = roadmap.goalRaceName?.nonEmpty {
                    GoalRace(name: race, date: roadmap.goalRaceDate)
                }
                Text("\(weeks), \(phases)")
                Text(roadmap.generatorMode == "demo_fallback" ? String(localized: "Preview") : String(localized: "By \(roadmap.modelUsed)"))
            }
            .bodyFont(12)
            .foregroundStyle(SlopTheme.muted)

            if let summary = roadmap.summary.nonEmpty {
                MarkdownView(summary)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
                    .readableWidth()
                    .padding(.top, 6)
            }
        }
    }

    // MARK: Phases

    @ViewBuilder
    private func phaseList(_ cycle: RoadmapCycle, roadmap: MacrocycleRoadmap, weeks: [RoadmapWeek]) -> some View {
        let entries = RoadmapPhaseEntry.build(
            roadmap.phases,
            weeks: weeks,
            currentID: cycle.isCurrent && cycle.daysUntilStart == 0 ? cycle.currentPhaseID : nil,
            today: today
        )
        let scale = entries.reduce(1) { max($0, $1.plannedMinutes, $1.loggedMinutes) }
        let expanded = entries.first { $0.id == expandedPhase }
        let fallback = entries.first { $0.id == cycle.currentPhaseID } ?? entries.first
        if !entries.isEmpty {
            SplitList(
                items: entries,
                openID: isSplit ? (expanded ?? fallback)?.id : expanded.flatMap { $0.hasDetails ? $0.id : nil },
                reveal: reveal,
                position: $scrollPosition
            ) { entry, isSelected in
                PhaseRow(entry: entry, isSelected: isSelected, scaleMinutes: scale) {
                    if isSplit {
                        expandedPhase = entry.id
                    } else {
                        reveal.toggle(entry.id, in: $expandedPhase)
                    }
                }
            } detail: { entry in
                VStack(alignment: .leading, spacing: 20) {
                    if isSplit { phaseHeader(entry, in: entries) }
                    PhaseDetail(entry: entry)
                }
            }
        }
    }

    private func phaseHeader(_ entry: RoadmapPhaseEntry, in entries: [RoadmapPhaseEntry]) -> some View {
        let phase = entry.phase
        let index = entries.firstIndex { $0.id == entry.id } ?? 0
        let weeks = phase.weeksCount > 1 ? String(localized: "Weeks \(entry.weekSpan)") : String(localized: "Week \(entry.weekSpan)")
        var caption = Text("\(weeks), \(DateFormatting.weekRange(phase.startDate, phase.endDate))")
        if entry.isCurrent { caption = Text("\(caption) · \(Text("Now").bold().foregroundStyle(theme.accent))") }
        caption = Text("\(caption) · \(Text(phase.phaseType.label).bold().foregroundStyle(phase.phaseType.hue.text))")
        return SplitDetailHeader(
            caption: caption,
            title: phase.name,
            previousLabel: "Previous phase",
            nextLabel: "Next phase",
            onPrevious: index > 0 ? { expandedPhase = entries[index - 1].id } : nil,
            onNext: index < entries.count - 1 ? { expandedPhase = entries[index + 1].id } : nil
        )
    }
}

private struct GoalRace: View {
    let name: String
    var date: String?

    var body: some View {
        Label(date.map { "\(name), \(DateFormatting.monthDay($0))" } ?? name, systemImage: "flag.fill")
            .labelStyle(TightLabelStyle())
            .bodyFont(14, weight: .bold)
            .foregroundStyle(Hue.fuchsia.text)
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

extension RoadmapPhase {
    var volumeRange: String {
        let low = Int(targetWeeklyMinutesMin.rounded()), high = Int(targetWeeklyMinutesMax.rounded())
        if low <= 0, high <= 0 { return String(localized: "Flexible") }
        return low == high || high <= 0 ? "\(low)m/wk" : "\(low)–\(high)m/wk"
    }

    func distanceRange(_ units: UnitFormatter) -> String? {
        func rounded(_ km: Double?) -> Int? {
            km.flatMap { $0 > 0 ? Int(units.distanceValue(meters: $0 * 1000).rounded()) : nil }
        }
        switch (rounded(targetWeeklyDistanceKmMin), rounded(targetWeeklyDistanceKmMax)) {
        case let (low?, high?) where low != high: return "\(low)–\(high) \(units.unitLabel)/wk"
        case let (low, high): return (low ?? high).map { "~\($0) \(units.unitLabel)/wk" }
        }
    }
}

/// One phase in the cycle's list, laid out like a day in the week's.
private struct PhaseRow: View {
    let entry: RoadmapPhaseEntry
    let isSelected: Bool
    /// Minutes a full-width bar stands for.
    let scaleMinutes: Double
    let onSelect: () -> Void

    @Environment(\.slop) private var theme
    @Environment(\.isSplit) private var isSplit
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var weeksWidth: CGFloat = 46

    var body: some View {
        let phase = entry.phase
        Button(action: onSelect) {
            HStack(spacing: 14) {
                weeks
                VStack(alignment: .leading, spacing: 3) {
                    SplitRowLine {
                        Text(phase.name)
                            .bodyFont(15, weight: .bold)
                            .foregroundStyle(SlopTheme.ink)
                            .lineLimit(isSelected && !isSplit || typeSize.isAccessibilitySize ? nil : 1)
                            .multilineTextAlignment(.leading)
                    } trailing: {
                        if entry.isDone {
                            Image(systemName: "checkmark")
                                .font(.system(size: 12, weight: .heavy))
                                .foregroundStyle(Color(light: Hue.emerald.c600, dark: Hue.emerald.c400))
                                .accessibilityLabel("Finished")
                                // The symbol reads as selected otherwise.
                                .accessibilityRemoveTraits(.isSelected)
                        }
                    }
                    SplitRowLine {
                        HStack(spacing: 0) {
                            Text(phase.phaseType.label)
                                .fontWeight(.semibold)
                                .foregroundStyle(phase.phaseType.hue.text)
                            // Beside the list, the open phase gives its dates; the narrower rows have no room.
                            if !isSplit {
                                DotSeparator()
                                Text(DateFormatting.weekRange(phase.startDate, phase.endDate))
                            }
                        }
                    } trailing: {
                        Text(phase.volumeRange)
                            .monoFont(12)
                            .foregroundStyle(SlopTheme.ink)
                            .fixedSize()
                    }
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    PlanBar(
                        planned: entry.plannedMinutes, done: entry.loggedMinutes,
                        scale: scaleMinutes, color: phase.phaseType.color
                    )
                    .padding(.top, 3)
                }
                if !isSplit { RowChevron(isOpen: isSelected).opacity(entry.hasDetails ? 1 : 0) }
            }
        }
        .buttonStyle(SplitRowButtonStyle(isSelected: isSelected))
        .disabled(!isSplit && !entry.hasDetails)
        .accessibilityAddTraits(isSplit && isSelected ? .isSelected : [])
    }

    private var weeks: some View {
        let unit = entry.phase.weeksCount > 1 ? String(localized: "Weeks") : String(localized: "Week")
        return VStack(spacing: 1) {
            Text(entry.isCurrent ? String(localized: "Now") : unit)
                .bodyFont(12, weight: .semibold)
                .foregroundStyle(entry.isCurrent ? theme.accent : SlopTheme.muted)
            Text(entry.weekSpan)
                .displayFont(16)
                .foregroundStyle(entry.isCurrent ? theme.accent : SlopTheme.ink)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(width: weeksWidth)
        .accessibilityElement()
        .accessibilityLabel(entry.isCurrent ? String(localized: "Now, \(unit) \(entry.weekSpan)") : "\(unit) \(entry.weekSpan)")
    }
}

private struct PhaseDetail: View {
    let entry: RoadmapPhaseEntry
    @Environment(\.units) private var units

    private var figures: [Figure] {
        var figures = [Figure(String(localized: "Weekly Target"), entry.phase.volumeRange)]
        if let distance = entry.phase.distanceRange(units) {
            figures.append(Figure(String(localized: "Est. Distance"), distance))
        }
        if entry.loggedMinutes > 0 {
            figures.append(Figure(
                String(localized: "Logged in Phase"), "\(Int(entry.loggedMinutes))",
                quiet: entry.plannedMinutes > 0 ? " / ~\(Int(entry.plannedMinutes)) min" : " min"
            ))
        }
        return figures
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Figures(items: figures)
            if let details = entry.phase.details.nonEmpty {
                MarkdownView(details)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
            }
        }
    }
}

// MARK: - Cycle totals

/// The cycle's numbers over its progress, which doubles as the rule beneath them.
private struct CycleTotals: View {
    let cycle: RoadmapCycle
    let stats: PeriodStats

    @Environment(\.units) private var units

    /// Where the cycle stands. Only the roadmap being trained now counts its days down.
    private var progress: Figure {
        let weeks = Figure(
            cycle.isInitialBaseline ? String(localized: "Initial baseline")
                : cycle.isAssessed ? String(localized: "Assessed")
                : cycle.isFuture ? String(localized: "Upcoming") : String(localized: "Completed"),
            "\(cycle.totalWeeks)", quiet: cycle.totalWeeks == 1 ? " week" : " weeks", span: 2
        )
        if cycle.daysUntilStart > 0 {
            return Figure(
                String(localized: "Until it starts"),
                "\(cycle.daysUntilStart)", quiet: cycle.daysUntilStart == 1 ? " day" : " days", span: 2
            )
        }
        guard cycle.isCurrent, cycle.roadmap != nil else { return weeks }
        let label = cycle.daysUntil <= 0 ? String(localized: "Assessment on next review")
            : cycle.daysUntil == 1 ? String(localized: "1 day left") : String(localized: "\(cycle.daysUntil) days left")
        return Figure(label, "\(cycle.elapsedDays)", quiet: " / \(cycle.totalDays) days", span: 2)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Figures(items: [
                progress,
                Figure(
                    stats.runsCount == 1 ? String(localized: "1 run") : String(localized: "\(stats.runsCount) runs"),
                    UnitFormatter.minutes(stats.movingSeconds / 60), span: 2
                ),
                Figure(String(localized: "Distance"), units.distance(km: stats.distanceKm)),
                Figure(String(localized: "Avg Pace"), units.pace(speedMps: stats.avgSpeedMps)),
                Figure(String(localized: "Elevation"), "+\(units.elevation(meters: stats.elevationMeters))"),
                Figure(String(localized: "Avg HR"), stats.avgHeartrate.map { "\(Int($0.rounded())) bpm" } ?? "—"),
            ], columns: 4)

            if let roadmap = cycle.roadmap, !roadmap.phases.isEmpty {
                PhaseProgressBar(cycle: cycle, phases: roadmap.phases)
            } else {
                SlopProgressBar(fraction: Double(cycle.progressPct) / 100, height: 4)
            }
        }
    }
}

/// The cycle's progress, with each phase in its own color: solid once elapsed, tinted while ahead
/// (`CycleProgressBar` in src/components/RoadmapView.tsx).
private struct PhaseProgressBar: View {
    let cycle: RoadmapCycle
    let phases: [RoadmapPhase]

    private let gap: CGFloat = 2

    var body: some View {
        let days = phases.map { max(1, (DateFormatting.daysBetween($0.startDate, $0.endDate) ?? 0) + 1) }
        let total = CGFloat(days.reduce(0, +))
        GeometryReader { proxy in
            let available = max(0, proxy.size.width - gap * CGFloat(phases.count - 1))
            HStack(spacing: gap) {
                ForEach(Array(phases.enumerated()), id: \.element.id) { index, phase in
                    let width = available * CGFloat(days[index]) / total
                    let color = phase.phaseType.color
                    ZStack(alignment: .leading) {
                        Rectangle().fill(color.opacity(0.3))
                        Rectangle().fill(color)
                            .frame(width: width * elapsedFraction(phase, days: days[index]))
                    }
                    .frame(width: width)
                }
            }
        }
        .frame(height: 4)
        .clipShape(Capsule())
        .accessibilityElement()
        .accessibilityLabel("Cycle progress")
        .accessibilityValue(Text(Double(cycle.progressPct) / 100, format: .percent.precision(.fractionLength(0))))
    }

    private func elapsedFraction(_ phase: RoadmapPhase, days: Int) -> CGFloat {
        let before = DateFormatting.daysBetween(cycle.startDate, phase.startDate) ?? 0
        return min(1, max(0, CGFloat(cycle.elapsedDays - before) / CGFloat(days)))
    }
}

// MARK: - Assessment

/// The assessment section of the web's Roadmap view: what the coach found looking back over a
/// window of training, below its roadmap or on its own.
private struct AssessmentSection: View {
    let assessment: RoadmapAssessment

    @Environment(\.units) private var units

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(assessment.isInitial ? "Initial Assessment" : "Macrocycle Assessment")
                .displayFont(20)
                .foregroundStyle(SlopTheme.ink)
                .accessibilityAddTraits(.isHeader)

            FlowLayout(spacing: 12, lineSpacing: 4) {
                if let race = assessment.raceName?.nonEmpty { GoalRace(name: race) }
                if let start = assessment.windowStartDate, let end = assessment.windowEndDate {
                    Text("\(DateFormatting.weekRange(start, end)) (\(weeks)w)")
                }
                Text(totals)
                if let byline { Text(byline) }
            }
            .bodyFont(12)
            .foregroundStyle(SlopTheme.muted)

            if let reason = assessment.triggerReason?.nonEmpty {
                Text(reason)
                    .italic()
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }

            if let markdown = assessment.markdown?.nonEmpty {
                MarkdownView(markdown)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
                    .readableWidth()
                    .padding(.top, 14)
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

    /// "By claude, Dec 1, 2026 at 7:02 AM"
    private var byline: String? {
        let model = assessment.generatorMode == "demo_fallback"
            ? String(localized: "Preview") : assessment.modelUsed?.nonEmpty.map { String(localized: "By \($0)") }
        let created = assessment.createdAt.flatMap(DateFormatting.parseTimestamp)?.formatted(date: .abbreviated, time: .shortened)
        let parts = [model, created].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
    }

    /// "12 runs, 6h 40m, 58.2 mi, 148 bpm avg"
    private var totals: String {
        let runs = assessment.runsCount ?? 0
        var parts = [
            runs == 1 ? String(localized: "1 run") : String(localized: "\(runs) runs"),
            UnitFormatter.minutes((assessment.totalMovingSeconds ?? 0) / 60),
            units.distance(km: assessment.totalDistanceKm ?? 0),
        ]
        if let hr = assessment.avgHeartrate, hr > 0 {
            parts.append(String(localized: "\(Int(hr.rounded())) bpm avg"))
        }
        return parts.joined(separator: ", ")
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
