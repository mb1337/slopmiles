import Charts
import SwiftUI
import UniformTypeIdentifiers

/// The Training tab, laid out like the web dashboard on a phone: week selector, weekly volume,
/// a 7-day accordion of plans and logged runs, the coach's review and a weekly volume chart.
struct TrainingView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    @State private var selectedWeekID: String?
    @State private var expandedDay: String?
    @State private var reveal = AccordionReveal()
    @State private var scrollPosition = ScrollPosition()
    /// The day a tapped notification asked for, kept until its week's view switches over.
    @State private var focusedDay: String?
    @State private var isAddingShoe = false
    @State private var error: ErrorMessage?
    @State private var copied = false

    private var today: String { session.today }

    var body: some View {
        let weeks = session.trainingWeeks
        let defaultID = TrainingWeekBuilder.defaultWeekID(weeks, today: today)
        let week = weeks.first { $0.id == (selectedWeekID ?? defaultID) } ?? weeks.first

        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    // Shown only after a failed sync or load, so Training opens like Roadmap.
                    if session.hasSyncProblem {
                        SyncStatusLine(error: $error)
                    }

                    if let job = session.generationJob {
                        GenerationBanner(job: job)
                    } else if let message = session.amendmentError {
                        AmendmentErrorBanner(message: message) { session.amendmentError = nil }
                    }

                    // The builder always yields the current week, so an unreachable server would
                    // otherwise show an empty week instead of the error and a way to retry.
                    if let week, session.hasLoadedReports || session.hasLoadedRuns,
                       session.loadError == nil || !session.reports.isEmpty {
                        VStack(alignment: .leading, spacing: 16) {
                            WeekSelectorBar(
                                weeks: weeks,
                                selected: week,
                                isDefault: week.id == defaultID,
                                onSelect: select,
                                onCurrent: { select(nil) }
                            )
                            VolumeHeader(week: week)
                        }
                        .padding(.bottom, 20)
                        .overlay(alignment: .bottom) { Hairline() }

                        if session.needsInitialAssessment {
                            GetStartedCallout()
                        }

                        weekSchedule(week, proxy: proxy)

                        if let review = week.reviewReport {
                            VStack(spacing: 0) {
                                // Drafted answers belong to one review, so each gets its own state.
                                CoachReviewSection(report: review)
                                    .id(review.id)
                            }
                            .id(Self.reviewAnchor)
                        }

                        WeeklyVolumeSection(weeks: weeks, today: today, selectedID: week.id, onSelect: select)
                    } else if !session.hasLoadedReports {
                        LoadingView(title: "Loading your plan…")
                            .frame(minHeight: 300)
                    } else if let loadError = session.loadError {
                        MascotEmptyState(String(localized: "Couldn't load your plan"), message: loadError) {
                            Button("Try Again") { Task { await session.refreshAll() } }
                                .buttonStyle(AccentButtonStyle(fullWidth: false))
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 20)
                .padding(.bottom, 32)
                .accordionContent()
            }
            .accordionScrollView(reveal, position: $scrollPosition)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: session.trainingFocus, initial: true) { _, _ in
                applyFocus(weeks: weeks, proxy: proxy)
            }
            .onChange(of: weeks.map(\.id)) { _, _ in
                applyFocus(weeks: weeks, proxy: proxy)
            }
            .onChange(of: session.isRefreshing) { _, _ in
                applyFocus(weeks: weeks, proxy: proxy)
            }
        }
        .slopScreenBackground()
        .refreshable { await refresh() }
        .sheet(isPresented: $isAddingShoe) {
            ShoeEditorSheet(shoe: nil)
        }
        .errorAlert($error)
        .onAppear {
            if expandedDay == nil, let week { expandedDay = defaultDay(in: week) }
        }
        .onChange(of: week?.id) { _, _ in
            guard let week else { return }
            if let focusedDay, week.days.contains(where: { $0.date == focusedDay }) {
                expandedDay = focusedDay
            } else {
                expandedDay = defaultDay(in: week)
            }
            focusedDay = nil
        }
    }

    private static let reviewAnchor = "coach-review-section"

    private func select(_ id: String?) {
        selectedWeekID = id
    }

    /// `originReviewWeek`: the week whose review wrote this week's plan, when this week shows no review.
    private func originReviewWeek(for week: TrainingWeek) -> TrainingWeek? {
        guard week.reviewReport == nil, let plan = week.planReport else { return nil }
        return session.trainingWeeks.first { $0.id != week.id && $0.reviewReport?.id == plan.id }
    }

    /// Shows the day or review a tapped notification points at. Waits while the plan it
    /// refers to is still loading (a brand-new week arrives with the refresh).
    private func applyFocus(weeks: [TrainingWeek], proxy: ScrollViewProxy) {
        guard let focus = session.trainingFocus else { return }
        switch focus {
        case .day(let date):
            guard let target = weeks.first(where: { week in week.days.contains { $0.date == date } }) else {
                if session.hasLoadedReports, !weeks.isEmpty, !session.isRefreshing { session.trainingFocus = nil }
                return
            }
            session.trainingFocus = nil
            focusedDay = date
            expandedDay = date
            selectedWeekID = target.id
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                withAnimation { proxy.scrollTo(date, anchor: .top) }
            }
        case .latestReview:
            guard let target = weeks.first(where: { $0.reviewReport != nil }) else {
                if session.hasLoadedReports, !session.isRefreshing { session.trainingFocus = nil }
                return
            }
            session.trainingFocus = nil
            selectedWeekID = target.id
            Task {
                try? await Task.sleep(for: .milliseconds(350))
                withAnimation { proxy.scrollTo(Self.reviewAnchor, anchor: .top) }
            }
        }
    }

    /// `getDefaultDayDateForWeek`
    private func defaultDay(in week: TrainingWeek) -> String? {
        if week.days.contains(where: { $0.date == today }) { return today }
        if week.isFutureWeek, week.planReport != nil {
            return week.days.first { $0.workout.map { $0.completed != true && $0.workoutType != .rest } ?? false }?.date
                ?? week.days.first { $0.workout != nil && $0.workout?.completed != true }?.date
                ?? week.days.first?.date
        }
        return week.days.last { !$0.runs.isEmpty }?.date ?? week.days.first?.date
    }

    private func refresh() async {
        await session.refreshAll(includeRunsAndReports: false)
        var syncFailed = false
        await $error.capture("Couldn't sync with \(session.dataSourceLabel)") {
            do {
                try await session.syncRuns()
            } catch {
                syncFailed = true
                throw error
            }
        }
        if syncFailed {
            async let reports: Void = session.loadReports()
            async let runs: Void = { try? await session.loadRuns() }()
            _ = await (reports, runs)
        }
    }

    // MARK: Week schedule

    /// The week's latest run without a shoe, shown above the days even while its own day is open:
    /// today is open by default, so a run that just synced would otherwise be easy to miss.
    private func untaggedQuickEntry(in week: TrainingWeek) -> (day: TrainingDay, run: SyncedRun)? {
        guard session.shoes.contains(where: { !$0.retired }) else { return nil }
        for day in week.days.reversed() {
            if let run = day.runs.first(where: { $0.shoeId == nil }) {
                return (day, run)
            }
        }
        return nil
    }

    @ViewBuilder
    private func weekSchedule(_ week: TrainingWeek, proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            scheduleToolbar(week, proxy: proxy)

            if let quick = untaggedQuickEntry(in: week) {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 4) {
                        EyebrowText(String(localized: "Pick shoe"), color: theme.accent)
                        DotSeparator().bodyFont(11)
                        Text(DateFormatting.weekdayAbbreviation(quick.day.date))
                            .bodyFont(12, weight: .bold)
                            .foregroundStyle(SlopTheme.ink)
                        Text(quick.run.name)
                            .bodyFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.body)
                            .lineLimit(1)
                        Text("(\(units.distance(meters: quick.run.distanceMeters)))")
                            .monoFont(11, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                    }
                    RunShoeQuickPicker(run: quick.run, onAddShoe: { isAddingShoe = true })
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.softTint.opacity(0.45), in: .rect(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(theme.accent.opacity(0.25)))
            }

            VStack(spacing: 0) {
                ForEach(Array(week.days.enumerated()), id: \.element.id) { index, day in
                    if index > 0 { Hairline() }
                    DayRow(
                        day: day,
                        isOpen: expandedDay == day.date,
                        onToggle: { reveal.toggle(day.date, in: $expandedDay) },
                        onAddShoe: { isAddingShoe = true }
                    )
                    .accordionRow(day.date, reveal: reveal, position: $scrollPosition)
                }
            }
            .slopOutlined()
        }
    }

    @ViewBuilder
    private func scheduleToolbar(_ week: TrainingWeek, proxy: ScrollViewProxy) -> some View {
        let planned = week.days.compactMap(\.workout)
        let completable = planned.filter { $0.workoutType != .rest }
        let done = completable.filter { $0.completed == true }.count
        let strength = strengthProgress(planned)
        let activeShoesCount = session.shoes.count { !$0.retired }

        VStack(alignment: .leading, spacing: 10) {
            FlowLayout(spacing: 10, lineSpacing: 6) {
                if week.planReport != nil {
                    if completable.isEmpty {
                        Text("Rest week")
                            .bodyFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                    } else {
                        Text("\(Text("\(done)/\(completable.count)").foregroundStyle(SlopTheme.ink)) \(Text(completable.count == 1 ? "workout done" : "workouts done").foregroundStyle(SlopTheme.muted).fontWeight(.semibold))")
                            .monoFont(12)
                    }
                    if strength.total > 0 {
                        HStack(spacing: 4) {
                            Image(systemName: "dumbbell.fill").imageScale(.small)
                            Text("\(strength.done)/\(strength.total)").monoFont(11)
                            Text("strength")
                        }
                        .bodyFont(11, weight: .bold)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .foregroundStyle((strength.done == strength.total ? Hue.emerald : Hue.violet).text)
                        .background((strength.done == strength.total ? Hue.emerald : Hue.violet).pillBackground, in: .capsule)
                    }
                    let unplanned = week.days.count { $0.workout == nil && !$0.runs.isEmpty }
                    if unplanned > 0 {
                        Text(unplanned == 1 ? "+ 1 unplanned run day" : "+ \(unplanned) unplanned run days")
                            .bodyFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                    }
                    if let origin = originReviewWeek(for: week) {
                        Button {
                            select(origin.id)
                            Task {
                                try? await Task.sleep(for: .milliseconds(350))
                                withAnimation { proxy.scrollTo(Self.reviewAnchor, anchor: .top) }
                            }
                        } label: {
                            Label("Prior review", systemImage: "arrow.left")
                                .labelStyle(TightLabelStyle())
                                .bodyFont(12, weight: .bold)
                                .foregroundStyle(theme.accent)
                        }
                        .buttonStyle(.plain)
                    }
                } else {
                    let active = week.days.count { !$0.runs.isEmpty }
                    Text(active == 1 ? "1 active day logged" : "\(active) active days logged")
                        .bodyFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }
            }

            if week.isReadyForEarlyReview {
                RunReviewButton(title: "Run Review & Next Plan", systemImage: "calendar.badge.checkmark")
            }

            FlowLayout(spacing: 8, lineSpacing: 8) {
                Button {
                    session.showShoeSettings = true
                } label: {
                    Label {
                        Text(activeShoesCount > 0 ? "Shoes (\(activeShoesCount))" : "Shoes")
                    } icon: {
                        Image(systemName: "shoe.2.fill")
                            .foregroundStyle(theme.accent)
                    }
                    .labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())

                if let report = week.planReport {
                    Button {
                        UIPasteboard.general.string = planMarkdown(week)
                        copied = true
                        Task {
                            try? await Task.sleep(for: .seconds(2))
                            copied = false
                        }
                    } label: {
                        Label {
                            Text(copied ? "Copied" : "Copy plan")
                        } icon: {
                            Image(systemName: copied ? "checkmark" : "doc.on.doc")
                                .foregroundStyle(copied ? Hue.emerald.strongText : SlopTheme.body)
                        }
                        .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .sensoryFeedback(.success, trigger: copied) { !$0 && $1 }

                    ShareLink(
                        item: CalendarExport(client: session.client, reportID: report.id, planStartDate: report.planStartDate),
                        preview: SharePreview("Training plan \(DateFormatting.weekRange(report.planStartDate, report.planEndDate))")
                    ) {
                        Label("Add to calendar", systemImage: "calendar.badge.plus")
                            .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
            }
        }
    }

    private func strengthProgress(_ workouts: [PlannedWorkout]) -> (done: Int, total: Int) {
        var total = 0, done = 0
        for workout in workouts {
            if workout.workoutType == .strength {
                total += 1
                if workout.completed == true { done += 1 }
            } else if workout.hasSeparateStrength {
                total += 1
                if workout.strengthCompleted == true { done += 1 }
            }
        }
        return (done, total)
    }

    private func planMarkdown(_ week: TrainingWeek) -> String {
        var lines = ["# Training plan: \(DateFormatting.weekRange(week.startDate, week.endDate))", ""]
        for day in week.days {
            guard let workout = day.workout else { continue }
            lines.append("## \(DateFormatting.shortDay(day.date)): \(workout.title) (\(workout.workoutType.label))")
            var specs: [String] = []
            if workout.targetDurationMinutes > 0 { specs.append("\(Int(workout.targetDurationMinutes)) min") }
            if workout.targetDistanceKm > 0 { specs.append("~\(units.distance(km: workout.targetDistanceKm))") }
            if workout.isTreadmill { specs.append(String(localized: "Treadmill")) }
            if let pace = workout.targetPaceDescription?.nonEmpty { specs.append(pace) }
            if !specs.isEmpty { lines.append(specs.joined(separator: " · ")) }
            if let details = workout.details?.nonEmpty { lines.append(""); lines.append(details) }
            if let strength = workout.normalizedStrengthAddon { lines.append(""); lines.append("**Strength:** \(strength)") }
            lines.append("")
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - Week selector

/// `[‹ | 📅 Dec 14 – Dec 20 ⌄ | ›]  [Current]`
private struct WeekSelectorBar: View {
    let weeks: [TrainingWeek]
    let selected: TrainingWeek
    let isDefault: Bool
    let onSelect: (String?) -> Void
    let onCurrent: () -> Void

    @Environment(\.slop) private var theme

    private var index: Int { weeks.firstIndex { $0.id == selected.id } ?? 0 }

    var body: some View {
        HStack(spacing: 8) {
            HStack(spacing: 0) {
                stepButton("chevron.left", label: "Previous week", enabled: index < weeks.count - 1) {
                    onSelect(weeks[index + 1].id)
                }
                Hairline(vertical: true)
                Menu {
                    ForEach(weeks) { week in
                        Button {
                            onSelect(week.id)
                        } label: {
                            if week.id == selected.id {
                                Label(DateFormatting.weekRange(week.startDate, week.endDate), systemImage: "checkmark")
                            } else {
                                Text(DateFormatting.weekRange(week.startDate, week.endDate))
                            }
                            Text(menuSubtitle(week))
                        }
                    }
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "calendar")
                            .font(.system(size: 13))
                            .foregroundStyle(SlopTheme.muted)
                        Text(DateFormatting.weekRange(selected.startDate, selected.endDate))
                            .bodyFont(14, weight: .bold)
                            .foregroundStyle(SlopTheme.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(SlopTheme.muted)
                    }
                    .padding(.horizontal, 12)
                    .frame(maxWidth: .infinity, minHeight: 46)
                    .contentShape(.rect)
                }
                .accessibilityLabel("Choose week, \(DateFormatting.weekRange(selected.startDate, selected.endDate))")
                Hairline(vertical: true)
                stepButton("chevron.right", label: "Next week", enabled: index > 0) {
                    onSelect(weeks[index - 1].id)
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .background(theme.ground, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))

            Button("Current", action: onCurrent)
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

    private func menuSubtitle(_ week: TrainingWeek) -> String {
        let minutes = Int((week.stats.totalMovingSeconds / 60).rounded())
        var parts: [String] = []
        if week.isCurrentWeek { parts.append(String(localized: "This week")) }
        if week.planReport != nil { parts.append(String(localized: "Plan")) }
        parts.append("\(minutes) min")
        return parts.joined(separator: " · ")
    }

    private func stepButton(_ symbol: String, label: LocalizedStringKey, enabled: Bool, action: @escaping () -> Void) -> some View {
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
}

// MARK: - Sync status

/// `● Sync failed · last 11m ago ⟳`: shown in rose after a failed sync or load (even once its alert
/// is dismissed), with the time since the last good sync. Tapping retries,
/// like pulling to refresh; a successful sync hides it.
private struct SyncStatusLine: View {
    /// The tab's alert, only written here: the line follows the session's own errors.
    @Binding var error: ErrorMessage?
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    private var isSyncing: Bool { session.isSyncingRuns || session.health.isSyncing }

    var body: some View {
        Button {
            Task { await $error.capture("Couldn't sync with \(session.dataSourceLabel)") { try await session.syncRuns() } }
        } label: {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                HStack(spacing: 6) {
                    Circle()
                        .fill(dotColor)
                        .frame(width: 7, height: 7)
                    Text(label(now: context.date))
                        .bodyFont(12, weight: .semibold)
                        .foregroundStyle(isSyncing ? SlopTheme.muted : Hue.rose.solid)
                    Image(systemName: "arrow.trianglehead.2.clockwise")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(theme.accent)
                        .symbolEffect(.rotate, options: .repeat(.continuous), isActive: isSyncing)
                }
                .frame(minHeight: 32)
                .contentShape(.rect)
            }
        }
        .buttonStyle(.plain)
        .disabled(isSyncing)
        // Pulled out of the 28pt section spacing: it labels the week below rather than standing alone.
        .padding(.bottom, -16)
        .accessibilityLabel("Retry \(session.dataSourceLabel) sync")
        .accessibilityValue(label(now: .now))
    }

    private func label(now: Date) -> String {
        if isSyncing { return String(localized: "Syncing…") }
        let lastSync: Date? = session.usesAppleHealth
            ? session.health.lastSyncedAt
            : session.lastRunSync.flatMap(DateFormatting.parseTimestamp)
        guard let date = lastSync else { return String(localized: "Sync failed") }
        return String(localized: "Sync failed · last \(Self.ago(date, now: now))")
    }

    private static func ago(_ date: Date, now: Date) -> String {
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 45 { return String(localized: "just now") }
        let minutes = Int(seconds / 60)
        if minutes < 60 { return String(localized: "\(minutes)m ago") }
        let hours = minutes / 60
        if hours < 24 { return String(localized: "\(hours)h ago") }
        return date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    private var dotColor: Color { isSyncing ? theme.accent : Hue.rose.solid }
}

// MARK: - Volume header

private struct VolumeHeader: View {
    let week: TrainingWeek
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    var body: some View {
        let logged = (week.stats.totalMovingSeconds / 60).rounded()
        let target = week.stats.targetMinutes
        let planWindow = (week.stats.planWindowMovingSeconds / 60).rounded()
        let isPartial = target > 0 && planWindow != logged
        let pct = target > 0 ? min(150, Int((planWindow / target * 100).rounded())) : 0

        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    EyebrowText(week.isCurrentWeek ? String(localized: "This week") : String(localized: "Volume"))
                    Text("\(Int(logged))")
                        .monoFont(22)
                        .foregroundStyle(SlopTheme.ink)
                    Text("min")
                        .monoFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                    if logged >= 60 {
                        Text("(\(UnitFormatter.minutes(logged)))")
                            .bodyFont(11, weight: .medium)
                            .foregroundStyle(SlopTheme.muted)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if let vdot = week.planReport?.planVdot {
                        Text("VDOT \(vdot.value.formatted(.number.precision(.fractionLength(1))))")
                            .monoFont(11)
                            .foregroundStyle(SlopTheme.muted)
                            .lineLimit(1)
                    }
                    if target > 0 {
                        Text("\(pct)% of \(Int(target))m\(isPartial ? " planned" : "")")
                            .monoFont(11)
                            .foregroundStyle(theme.accent)
                            .lineLimit(1)
                    } else {
                        Text("No plan target")
                            .bodyFont(11, weight: .medium)
                            .foregroundStyle(SlopTheme.muted)
                            .lineLimit(1)
                    }
                }
                SlopProgressBar(fraction: target > 0 ? Double(min(100, pct)) / 100 : 0)
                    .accessibilityLabel(target > 0
                        ? "Weekly volume: \(Int(planWindow)) of \(Int(target)) planned minutes"
                        : "Weekly volume logged: \(Int(logged)) minutes")
            }

            Hairline()

            StatStrip(items: [
                StatStripItem(
                    label: String(localized: "Distance"),
                    value: units.distance(km: week.stats.totalDistanceKm),
                    footnote: week.stats.runsCount == 1 ? String(localized: "1 run") : String(localized: "\(week.stats.runsCount) runs")
                ),
                StatStripItem(label: String(localized: "Avg Pace"), value: units.pace(speedMps: week.stats.avgSpeedMps)),
                StatStripItem(label: String(localized: "Elevation"), value: "+\(units.elevation(meters: week.stats.totalElevationMeters))"),
                StatStripItem(
                    label: String(localized: "Avg HR"),
                    value: week.stats.avgHeartrate.map { "\(Int($0.rounded())) bpm" } ?? "—"
                ),
            ])
        }
    }
}

// MARK: - Get started

private struct GetStartedCallout: View {
    @Environment(\.slop) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            EyebrowText(String(localized: "Get Started"), color: theme.accent)
            Text("Ready for your initial assessment & first plan")
                .displayFont(18)
            Text("Your coach analyzes your recent training and builds a macrocycle roadmap and your first weekly plan. This takes a few minutes.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.secondary)
            RunReviewButton()
                .padding(.top, 10)
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(theme.softTint.opacity(0.6), in: .rect(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(theme.accent.opacity(0.25)))
    }
}

// MARK: - Weekly volume chart

private struct WeeklyVolumeSection: View {
    let weeks: [TrainingWeek]
    let today: String
    let selectedID: String
    let onSelect: (String?) -> Void

    @Environment(\.slop) private var theme
    @Environment(\.units) private var units
    @State private var showTable = false
    @State private var chartSelection: Date?

    private struct Point: Identifiable {
        let id: String
        let date: Date
        let minutes: Double
        let distanceKm: Double
    }

    private var points: [Point] {
        weeks
            .filter { $0.startDate <= today }
            .prefix(12)
            .reversed()
            .compactMap { week in
                TrainingWeekBuilder.date(week.startDate).map {
                    Point(id: week.id, date: $0, minutes: (week.stats.totalMovingSeconds / 60).rounded(), distanceKm: week.stats.totalDistanceKm)
                }
            }
    }

    var body: some View {
        let points = points
        if points.count >= 2 {
            VStack(alignment: .leading, spacing: 10) {
                SectionHeading(
                    title: String(localized: "Weekly Volume"),
                    subtitle: String(localized: "Select a week on the chart or table below to jump there")
                )
                Text("\(points.count) weeks")
                    .monoFont(12, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)

                chart(points)
                    .frame(height: 220)
                    .padding(.top, 6)

                Hairline().padding(.top, 8)

                DisclosureGroup(isExpanded: $showTable) {
                    table(points)
                        .padding(.top, 8)
                } label: {
                    Text("View weekly volume data table (\(points.count) weeks)")
                        .bodyFont(13, weight: .medium)
                        .foregroundStyle(SlopTheme.ink)
                }
                .tint(SlopTheme.ink)
                .padding(.top, 4)
            }
            .padding(.top, 28)
            .overlay(alignment: .top) { Hairline() }
        }
    }

    private func chart(_ points: [Point]) -> some View {
        let maxMinutes = max(points.map(\.minutes).max() ?? 0, 60)
        let step = niceStep(maxMinutes / 4)
        let top = (maxMinutes / step).rounded(.up) * step
        return Chart {
            ForEach(points) { point in
                AreaMark(x: .value("Week", point.date), y: .value("Minutes", point.minutes))
                    .foregroundStyle(theme.softTint.opacity(0.9))
                    .interpolationMethod(.monotone)
                LineMark(x: .value("Week", point.date), y: .value("Minutes", point.minutes))
                    .foregroundStyle(theme.accent)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round))
                    .interpolationMethod(.monotone)
            }
            if let selected = points.first(where: { $0.id == selectedID }) {
                PointMark(x: .value("Week", selected.date), y: .value("Minutes", selected.minutes))
                    .foregroundStyle(theme.accent)
                    .symbolSize(60)
            }
        }
        .chartYScale(domain: 0...top)
        .chartYAxis {
            AxisMarks(position: .leading, values: .stride(by: step)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 1, dash: [4, 4]))
                    .foregroundStyle(SlopTheme.borderStrong)
                AxisValueLabel {
                    if let minutes = value.as(Double.self) {
                        Text("\(Int(minutes))m")
                            .bodyFont(11)
                            .foregroundStyle(SlopTheme.muted)
                    }
                }
            }
        }
        .chartXAxis {
            AxisMarks(values: points.enumerated().filter { $0.offset % 2 == 0 }.map(\.element.date)) { value in
                AxisValueLabel {
                    if let date = value.as(Date.self) {
                        Text(date.formatted(.dateTime.month(.abbreviated).day()))
                            .bodyFont(11)
                            .foregroundStyle(SlopTheme.muted)
                    }
                }
            }
        }
        .chartXSelection(value: $chartSelection)
        .onChange(of: chartSelection) { _, date in
            guard let date else { return }
            let nearest = points.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) }
            if let nearest { onSelect(nearest.id) }
        }
        .accessibilityLabel("Weekly volume chart")
    }

    private func niceStep(_ raw: Double) -> Double {
        let candidates: [Double] = [15, 30, 45, 60, 65, 90, 120, 150, 180, 240, 300]
        return candidates.first { $0 >= raw } ?? (raw / 60).rounded(.up) * 60
    }

    private func table(_ points: [Point]) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text("Week").frame(maxWidth: .infinity, alignment: .leading)
                Text("Minutes").frame(width: 80, alignment: .trailing)
                Text("Distance").frame(width: 90, alignment: .trailing)
            }
            .bodyFont(12, weight: .bold)
            .padding(.vertical, 8)
            .padding(.horizontal, 10)
            .background(theme.panel.opacity(0.6))
            ForEach(points.reversed()) { point in
                Hairline()
                Button {
                    onSelect(point.id)
                } label: {
                    HStack {
                        Text(point.date.formatted(.dateTime.month(.abbreviated).day()))
                            .bodyFont(12, weight: point.id == selectedID ? .bold : .regular)
                            .foregroundStyle(point.id == selectedID ? theme.accent : SlopTheme.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text("\(Int(point.minutes))m")
                            .monoFont(12, weight: .semibold)
                            .frame(width: 80, alignment: .trailing)
                        Text(units.distance(km: point.distanceKm))
                            .monoFont(12, weight: .medium)
                            .foregroundStyle(SlopTheme.muted)
                            .frame(width: 90, alignment: .trailing)
                    }
                    .padding(.vertical, 8)
                    .padding(.horizontal, 10)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
        .slopOutlined()
    }
}

// MARK: - Calendar export

/// Downloads `GET /api/reports/:id/export.ics` only when the user picks a share destination.
nonisolated struct CalendarExport: Transferable, Sendable {
    let client: APIClient
    let reportID: String
    let planStartDate: String

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .calendarEvent) { export in
            let data = try await export.client.calendarExport(reportID: export.reportID)
            let url = URL.temporaryDirectory.appending(path: "slopmiles-plan-\(export.planStartDate).ics")
            try data.write(to: url, options: .atomic)
            return SentTransferredFile(url)
        }
    }
}
