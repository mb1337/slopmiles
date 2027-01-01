import Charts
import SwiftUI
import UniformTypeIdentifiers

/// The Training tab, laid out like the web's: the week and its totals, a list of its days, the
/// coach's review and a weekly volume chart. The open day sits beside the list where there is room
/// (iPad) and below its row otherwise.
struct TrainingView: View {
    @Binding var path: [WorkoutRoute]
    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme

    @State private var selectedWeekID: String?
    /// The open day. Beside the list one is always open, so nil shows the week's default.
    @State private var expandedDay: String?
    @State private var isSplit = false
    @State private var reveal = AccordionReveal()
    @State private var scrollPosition = ScrollPosition()
    /// The day a tapped notification asked for, kept until its week's view switches over.
    @State private var focusedDay: String?
    /// A note, distance or answer to the coach is being typed, which leaving its day or week would lose.
    @State private var isDrafting = false
    @State private var isAddingShoe = false
    @State private var error: ErrorMessage?
    @State private var copied = false

    private var today: String { session.today }

    /// Shows the athlete's own workouts, which have a tab when there's no coach.
    private func openWorkouts() { path = [.library] }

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
                        weekHeader(week, in: weeks, isDefault: week.id == defaultID, proxy: proxy)

                        if session.needsInitialAssessment {
                            GetStartedCallout()
                        } else if session.isLocal, session.health.isAvailable, !session.health.isEnabled, session.runs.isEmpty {
                            AppleHealthCallout()
                        }

                        weekSchedule(week, in: weeks)

                        if let review = week.reviewReport {
                            VStack(spacing: 0) {
                                // Drafted answers belong to one review, so each gets its own state.
                                CoachReviewSection(report: review)
                                    .marksRead(isUnread: session.unread.reportIds.contains(review.id)) {
                                        Task { await session.markReviewRead(review.id) }
                                    }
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
                            VStack(spacing: 8) {
                                Button("Try Again") { Task { await session.refreshAll() } }
                                    .buttonStyle(AccentButtonStyle(fullWidth: false))
                                // These are on the phone, so they work without the server.
                                Button("Workouts", systemImage: "stopwatch", action: openWorkouts)
                                    .labelStyle(TightLabelStyle())
                                    .buttonStyle(GhostButtonStyle())
                            }
                        }
                    }
                }
                .splitPageMargins(isSplit: isSplit)
                .accordionContent()
            }
            .accordionScrollView(reveal, position: $scrollPosition)
            .scrollDismissesKeyboard(.interactively)
            .measuresSplit($isSplit)
            .onPreferenceChange(HoldsTrainingDayKey.self) { [$isDrafting] in $isDrafting.wrappedValue = $0 }
            // Before `applyFocus`, so a day opened from a notification wins.
            .onChange(of: today) { previous, _ in followToday(from: previous, in: week) }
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
        .onChange(of: isDrafting) { _, _ in
            // With no week picked, the page moves on when a new week starts: stay on this one for now.
            if isDrafting {
                if selectedWeekID == nil { selectedWeekID = week?.id }
            } else if selectedWeekID == defaultID {
                selectedWeekID = nil
            }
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
    private static let daysAnchor = "week-days"

    private func select(_ id: String?) {
        selectedWeekID = id
    }

    /// An app left open overnight moves on to the new day if today was the open one, unless that
    /// would lose something being typed. A new week opens its own default day once it's selected.
    private func followToday(from previous: String, in week: TrainingWeek?) {
        guard expandedDay == previous, !isDrafting else { return }
        selectedWeekID = nil
        if let week, week.days.contains(where: { $0.date == today }) { expandedDay = today }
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
                // Beside the list, every day is already in view with its details.
                withAnimation { proxy.scrollTo(isSplit ? Self.daysAnchor : date, anchor: .top) }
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
            return week.days.first { $0.workout.map { $0.completed != true && $0.workoutType != .rest && !$0.isSkipped(.main) } ?? false }?.date
                ?? week.days.first { $0.workout != nil && $0.workout?.completed != true }?.date
                ?? week.days.first?.date
        }
        return week.days.last { !$0.runs.isEmpty }?.date ?? week.days.first?.date
    }

    /// Opens a day, or closes it when it's open below its row.
    private func open(_ date: String) {
        if isSplit {
            expandedDay = date
        } else {
            reveal.toggle(date, in: $expandedDay)
        }
    }

    /// Opens the day before or after, in the next week over if need be. Nil past the first or last week.
    private func step(from date: String, by days: Int, in weeks: [TrainingWeek]) -> (() -> Void)? {
        let target = TrainingWeekBuilder.addDays(date, days)
        guard let week = weeks.first(where: { $0.startDate <= target && target <= $0.endDate }) else { return nil }
        return {
            if !week.days.contains(where: { $0.date == date }) {
                focusedDay = target
                selectedWeekID = week.id
            }
            expandedDay = target
        }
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

    private func weekSchedule(_ week: TrainingWeek, in weeks: [TrainingWeek]) -> some View {
        let isOpenDayInWeek = week.days.contains { $0.date == expandedDay }
        let scale = week.days.reduce(45) { max($0, $1.minutes.planned, $1.minutes.done) }
        return VStack(alignment: .leading, spacing: 0) {
            if let quick = untaggedQuickEntry(in: week) {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Which shoe for \(Text("\(DateFormatting.weekdayAbbreviation(quick.day.date)), \(quick.run.name)").bold().foregroundStyle(SlopTheme.ink)) (\(units.distance(meters: quick.run.distanceMeters)))?")
                        .bodyFont(14)
                        .foregroundStyle(SlopTheme.secondary)
                    RunShoeQuickPicker(run: quick.run, onAddShoe: { isAddingShoe = true })
                }
                .padding(.bottom, 20)
            }

            SplitList(
                items: week.days,
                openID: isSplit && !isOpenDayInWeek ? defaultDay(in: week) : expandedDay,
                reveal: reveal,
                position: $scrollPosition
            ) { day, isSelected in
                DayRow(day: day, isSelected: isSelected, scaleMinutes: scale) { open(day.date) }
            } detail: { day in
                VStack(alignment: .leading, spacing: 20) {
                    if isSplit { dayHeader(day, in: weeks) }
                    DayDetailContent(day: day, onAddShoe: { isAddingShoe = true })
                }
            }
            .id(Self.daysAnchor)
        }
    }

    private func dayHeader(_ day: TrainingDay, in weeks: [TrainingWeek]) -> some View {
        var caption = Text(DateFormatting.weekdayMonthDay(day.date))
        func add(_ part: Text) { caption = Text("\(caption) · \(part)") }
        if day.isToday { add(Text("Today").bold().foregroundStyle(theme.accent)) }
        if let type = day.workout?.workoutType { add(Text(type.label).bold().foregroundStyle(type.hue.text)) }
        if day.isMissed { add(Text("Missed").bold().foregroundStyle(Hue.rose.strongText)) }
        if !day.workouts.isEmpty, day.workouts.allSatisfy({ $0.isSkipped(.main) }) { add(Text("Skipped").bold()) }
        return SplitDetailHeader(
            caption: caption,
            title: day.primaryTitle,
            previousLabel: "Previous day",
            nextLabel: "Next day",
            onPrevious: step(from: day.date, by: -1, in: weeks),
            onNext: step(from: day.date, by: 1, in: weeks)
        )
    }

    // MARK: Week header

    private func weekHeader(_ week: TrainingWeek, in weeks: [TrainingWeek], isDefault: Bool, proxy: ScrollViewProxy) -> some View {
        let unplanned = week.days.count { $0.workout == nil && !$0.runs.isEmpty }
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 0) {
                WeekSelector(weeks: weeks, selected: week, today: today, isDefault: isDefault, onSelect: select)
                Spacer(minLength: 0)
                if session.hasCoach {
                    Button(action: openWorkouts) { Label("Workouts", image: "NavIcon-workouts") }
                        .labelStyle(.iconOnly)
                        .buttonStyle(.plain)
                        .foregroundStyle(theme.accent)
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                }
                weekMenu(week, proxy: proxy).padding(.trailing, -10)
            }

            WeekTotals(week: week, strength: strengthProgress(week.days.flatMap(\.workouts)))

            if week.planReport != nil, unplanned > 0 {
                Text(unplanned == 1 ? "1 run day outside this plan" : "\(unplanned) run days outside this plan")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    .padding(.top, 4)
            }

            if session.hasCoach, week.isReadyForEarlyReview {
                RunReviewButton(title: "Run Review & Next Plan", systemImage: "calendar.badge.checkmark", fullWidth: !isSplit)
                    .padding(.top, 8)
            }
        }
    }

    /// What can be done with the week, at the top since a week can get long.
    private func weekMenu(_ week: TrainingWeek, proxy: ScrollViewProxy) -> some View {
        let hasUnread = hasUnreadPriorReview(week)
        return WeekPlanMenu(week: week) {
            priorReviewButton(week, proxy: proxy)
            shoesButton
            exportButtons(week)
        } label: {
            // The menu closes on a tap, so its button is what shows that the plan was copied.
            Image(systemName: copied ? "checkmark" : "ellipsis")
                .contentTransition(.symbolEffect(.replace))
                .frame(width: 44, height: 44)
                .overlay(alignment: .topTrailing) {
                    if hasUnread, !copied { UnreadDot().padding(8) }
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .foregroundStyle(theme.accent)
        .accessibilityLabel(copied ? "Copied" : "Week options")
        .accessibilityValue(hasUnread ? "New review" : "", isEnabled: hasUnread)
        .sensoryFeedback(.success, trigger: copied) { !$0 && $1 }
    }

    private func hasUnreadPriorReview(_ week: TrainingWeek) -> Bool {
        originReviewWeek(for: week)?.reviewReport.map { session.unread.reportIds.contains($0.id) } ?? false
    }

    @ViewBuilder
    private func priorReviewButton(_ week: TrainingWeek, proxy: ScrollViewProxy) -> some View {
        if let origin = originReviewWeek(for: week) {
            Button {
                select(origin.id)
                Task {
                    try? await Task.sleep(for: .milliseconds(350))
                    withAnimation { proxy.scrollTo(Self.reviewAnchor, anchor: .top) }
                }
            } label: {
                Label("Prior review", systemImage: "arrow.left")
                // A menu item can't show the dot.
                if hasUnreadPriorReview(week) { Text("New review") }
            }
        }
    }

    private var shoesButton: some View {
        Button {
            session.showShoeSettings = true
        } label: {
            Label("Shoes", systemImage: "shoe.2.fill")
        }
    }

    @ViewBuilder
    private func exportButtons(_ week: TrainingWeek) -> some View {
        if let report = week.planReport {
            Button {
                UIPasteboard.general.string = planMarkdown(week)
                copied = true
                Task {
                    try? await Task.sleep(for: .seconds(2))
                    copied = false
                }
            } label: {
                Label("Copy plan", systemImage: "doc.on.doc")
            }

            ShareLink(
                item: CalendarExport(client: session.client, reportID: report.id, planStartDate: report.planStartDate),
                preview: SharePreview("Training plan \(DateFormatting.weekRange(report.planStartDate, report.planEndDate))")
            ) {
                Label("Add to calendar", systemImage: "calendar.badge.plus")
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
        for (day, workout) in week.days.flatMap({ day in day.workoutsInOrder.map { (day, $0) } }) {
            lines.append("## \(DateFormatting.shortDay(day.date)): \(workout.title) (\(workout.workoutType.label))")
            var specs: [String] = []
            if workout.targetDurationMinutes > 0 { specs.append("\(Int(workout.targetDurationMinutes)) min") }
            if workout.targetDistanceKm > 0 { specs.append("~\(units.distance(km: workout.targetDistanceKm))") }
            if let place = workout.placeLabel { specs.append(place) }
            if let pace = workout.targetPaceDescription?.nonEmpty { specs.append(pace) }
            if !specs.isEmpty { lines.append(specs.joined(separator: " · ")) }
            if let description = workout.description?.nonEmpty { lines += ["", description] }
            if let steps = workout.details?.nonEmpty ?? workout.outline(units: units)?.markdown { lines += ["", steps] }
            if let strength = workout.normalizedStrengthAddon {
                lines += ["", "**Strength:** \(strength)"]
                if let steps = workout.addedStrengthOutline(units: units)?.markdown { lines += ["", steps] }
            }
            lines.append("")
        }
        return lines.joined(separator: "\n")
    }
}

// MARK: - Drafts

private nonisolated struct HoldsTrainingDayKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

extension View {
    /// Keeps Training on the open day and week when the date changes, while `isDrafting`.
    func holdsTrainingDay(_ isDrafting: Bool) -> some View {
        transformPreference(HoldsTrainingDayKey.self) { $0 = $0 || isDrafting }
    }
}

// MARK: - Week selector

private struct WeekSelector: View {
    let weeks: [TrainingWeek]
    let selected: TrainingWeek
    let today: String
    let isDefault: Bool
    let onSelect: (String?) -> Void

    @Environment(AppSession.self) private var session

    var body: some View {
        let index = weeks.firstIndex { $0.id == selected.id } ?? 0
        let range = label(selected)
        PeriodSelector(
            // Two lines beside the other buttons if need be, which only break after the dash.
            title: range.replacing(" ", with: "\u{A0}").replacing("–\u{A0}", with: "– "),
            titleLines: 2,
            menuLabel: "Choose week, \(range)",
            previousLabel: "Previous week",
            nextLabel: "Next week",
            onPrevious: index < weeks.count - 1 ? { onSelect(weeks[index + 1].id) } : nil,
            onNext: index > 0 ? { onSelect(weeks[index - 1].id) } : nil,
            onCurrent: isDefault ? nil : { onSelect(nil) },
            unreadLabel: weeks.contains(where: isUnread) ? "New review" : nil
        ) {
            ForEach(weeks) { week in
                Button {
                    onSelect(week.id)
                } label: {
                    if week.id == selected.id {
                        Label(label(week), systemImage: "checkmark")
                    } else if isUnread(week) {
                        Label(label(week), systemImage: "circle.fill")
                    } else {
                        Text(label(week))
                    }
                    Text(menuSubtitle(week))
                }
            }
        }
    }

    private func label(_ week: TrainingWeek) -> String {
        DateFormatting.weekRange(week.startDate, week.endDate, yearUnlessIn: today)
    }

    private func isUnread(_ week: TrainingWeek) -> Bool {
        week.reviewReport.map { session.unread.reportIds.contains($0.id) } ?? false
    }

    private func menuSubtitle(_ week: TrainingWeek) -> String {
        let minutes = Int((week.stats.totalMovingSeconds / 60).rounded())
        var parts: [String] = []
        if week.isCurrentWeek { parts.append(String(localized: "This week")) }
        if week.planReport != nil { parts.append(String(localized: "Plan")) }
        parts.append("\(minutes) min")
        if isUnread(week) { parts.append(String(localized: "New review")) }
        return parts.joined(separator: " · ")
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

    var body: some View {
        let isSyncing = session.isSyncing
        Button {
            Task { await $error.capture("Couldn't sync with \(session.dataSourceLabel)") { try await session.syncRuns() } }
        } label: {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                HStack(spacing: 6) {
                    Circle()
                        .fill(isSyncing ? theme.accent : Hue.rose.solid)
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
        if session.isSyncing { return String(localized: "Syncing…") }
        guard let date = session.lastSyncDate else { return String(localized: "Sync failed") }
        return String(localized: "Sync failed · last \(DateFormatting.ago(date, now: now))")
    }
}

// MARK: - Week totals

/// The week's numbers over its progress, which doubles as the rule beneath them.
private struct WeekTotals: View {
    let week: TrainingWeek
    let strength: (done: Int, total: Int)
    @Environment(\.units) private var units

    var body: some View {
        let stats = week.stats
        let logged = Int((stats.totalMovingSeconds / 60).rounded())
        let target = stats.targetMinutes
        // Only minutes inside the plan's own dates count toward it.
        let planWindow = (stats.planWindowMovingSeconds / 60).rounded()
        let pct = target > 0 ? min(150, Int((planWindow / target * 100).rounded())) : 0
        let workouts = week.days.flatMap(\.workouts).filter { $0.workoutType != .rest }

        VStack(alignment: .leading, spacing: 16) {
            Figures(items: [
                target > 0
                    ? Figure(String(localized: "\(pct)% of plan"), "\(logged)", quiet: " / \(Int(target)) min", span: 2)
                    : Figure(String(localized: "No plan target"), "\(logged)", quiet: " min", span: 2),
                workouts.isEmpty ? nil : Figure(
                    String(localized: "Workouts"), "\(workouts.count { $0.completed == true })/\(workouts.count)"
                ),
                strength.total == 0 ? nil : Figure(String(localized: "Strength"), "\(strength.done)/\(strength.total)"),
                Figure(
                    stats.runsCount == 1 ? String(localized: "1 run") : String(localized: "\(stats.runsCount) runs"),
                    units.distance(km: stats.totalDistanceKm)
                ),
                Figure(String(localized: "Avg Pace"), units.pace(speedMps: stats.avgSpeedMps)),
                Figure(String(localized: "Elevation"), "+\(units.elevation(meters: stats.totalElevationMeters))"),
                Figure(String(localized: "Avg HR"), stats.avgHeartrate.map { "\(Int($0.rounded())) bpm" } ?? "—"),
            ].compactMap(\.self), columns: 4)

            SlopProgressBar(fraction: Double(min(100, pct)) / 100, height: 4)
                .accessibilityLabel(target > 0
                    ? "Weekly volume: \(Int(planWindow)) of \(Int(target)) planned minutes"
                    : "Weekly volume logged: \(logged) minutes")
        }
    }
}

// MARK: - Get started

private struct GetStartedCallout: View {
    @Environment(\.isSplit) private var isSplit

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Ready for your initial assessment & first plan")
                .displayFont(20)
            Text("Your coach analyzes your recent training and builds a macrocycle roadmap and your first weekly plan. This takes a few minutes.")
                .bodyFont(14)
                .foregroundStyle(SlopTheme.secondary)
            RunReviewButton(fullWidth: !isSplit)
                .padding(.top, 10)
        }
    }
}

private struct AppleHealthCallout: View {
    @Environment(AppSession.self) private var session
    @Environment(\.isSplit) private var isSplit
    @State private var isEnabling = false
    @State private var error: ErrorMessage?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("See your Apple Watch workouts here")
                .displayFont(20)
            Text("Turn on Apple Health so runs and strength sessions you record on your watch show up on your calendar and check off your plan.")
                .bodyFont(14)
                .foregroundStyle(SlopTheme.secondary)
            Button {
                guard !isEnabling, !session.health.isEnabling else { return }
                isEnabling = true
                Task {
                    defer { isEnabling = false }
                    await $error.capture("Couldn't read Apple Health") {
                        try await session.health.enable()
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    if isEnabling || session.health.isEnabling {
                        ProgressView().tint(.white)
                        Text("Connecting Apple Health…")
                    } else {
                        Image(systemName: "heart.fill")
                        Text("Use Apple Health")
                    }
                }
            }
            .buttonStyle(AccentButtonStyle(fullWidth: !isSplit))
            .disabled(isEnabling || session.health.isEnabling)
            .padding(.top, 10)
        }
        .errorAlert($error)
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
        let startDate: String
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
                    Point(id: week.id, startDate: week.startDate, date: $0, minutes: (week.stats.totalMovingSeconds / 60).rounded(), distanceKm: week.stats.totalDistanceKm)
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
            ForEach(points.reversed()) { point in
                Hairline()
                Button {
                    onSelect(point.id)
                } label: {
                    HStack {
                        Text(DateFormatting.monthDay(point.startDate, yearUnlessIn: today))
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
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            }
        }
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
