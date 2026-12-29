import SwiftUI
import WorkoutKit

// MARK: - Day row

/// One day of the week list (`WeekDayRow.tsx`). Every bar in the week shares one time scale, so the
/// list doubles as a chart of the week: the pale bar is the plan, and the solid bar is what was done.
struct DayRow: View {
    let day: TrainingDay
    /// Shown beside the list, or opened below this row.
    let isSelected: Bool
    /// Minutes a full-width bar stands for.
    let scaleMinutes: Double
    let onSelect: () -> Void

    @Environment(\.slop) private var theme
    @Environment(\.units) private var units
    @Environment(\.isSplit) private var isSplit
    @Environment(AppSession.self) private var session
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var dateWidth: CGFloat = 42

    var body: some View {
        let minutes = day.minutes
        Button(action: onSelect) {
            HStack(spacing: 14) {
                date
                VStack(alignment: .leading, spacing: 3) {
                    SplitRowLine { title } trailing: { amount(minutes) }
                    SplitRowLine { meta } trailing: {
                        if let distance {
                            Text(distance).monoFont(12, weight: .medium)
                        }
                    }
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    PlanBar(planned: minutes.planned, done: minutes.done, scale: scaleMinutes, color: barColor)
                        .padding(.top, 3)
                }
                if !isSplit { RowChevron(isOpen: isSelected) }
            }
        }
        .buttonStyle(SplitRowButtonStyle(isSelected: isSelected))
        .accessibilityAddTraits(isSplit && isSelected ? .isSelected : [])
        .accessibilityHint(isSplit ? "Shows the day beside the week" : isSelected ? "Collapses the day" : "Shows the day's details")
    }

    private var date: some View {
        VStack(spacing: 0) {
            Text(day.isToday ? String(localized: "Today") : DateFormatting.weekdayAbbreviation(day.date))
                .bodyFont(12, weight: .semibold)
                .foregroundStyle(day.isToday ? theme.accent : SlopTheme.muted)
            Text(String(Int(day.date.suffix(2)) ?? 0))
                .displayFont(20)
                .foregroundStyle(day.isToday ? theme.accent : SlopTheme.ink)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(width: dateWidth)
        .accessibilityElement()
        .accessibilityLabel(day.isToday
            ? String(localized: "Today, \(DateFormatting.shortDay(day.date))") : DateFormatting.shortDay(day.date))
    }

    private var title: some View {
        let isCrossedOff = day.workout?.isCrossedOff == true
        return Text(day.primaryTitle)
            .bodyFont(15, weight: day.isEmpty ? .regular : .bold)
            .foregroundStyle(day.isEmpty || day.isMissed || isCrossedOff ? SlopTheme.muted : SlopTheme.ink)
            .strikethrough(isCrossedOff)
            .lineLimit(isSelected && !isSplit || typeSize.isAccessibilitySize ? nil : 1)
            .multilineTextAlignment(.leading)
    }

    /// Time leads, done or planned; the distance sits under it.
    private func amount(_ minutes: (planned: Double, done: Double)) -> some View {
        let isDone = day.workout.map { $0.completed == true } ?? !day.runs.isEmpty
        let shown = minutes.done > 0 ? minutes.done : minutes.planned
        return HStack(spacing: 6) {
            if isDone {
                Image(systemName: "checkmark")
                    .font(.system(size: 12, weight: .heavy))
                    .foregroundStyle(Color(light: Hue.emerald.c600, dark: Hue.emerald.c400))
                    .accessibilityLabel("Done")
                    // The symbol reads as selected otherwise.
                    .accessibilityRemoveTraits(.isSelected)
            }
            if shown > 0 || !day.runs.isEmpty {
                Text("\(Int(shown)) min")
                    .monoFont(14)
                    .foregroundStyle(minutes.done > 0 ? SlopTheme.ink : SlopTheme.muted)
            }
        }
        .fixedSize()
    }

    private var distance: String? {
        if !day.runs.isEmpty { return units.distance(meters: day.loggedDistanceMeters) }
        guard let workout = day.workout, workout.targetDistanceKm > 0 else { return nil }
        return "~\(units.distance(km: workout.targetDistanceKm))"
    }

    /// A run on a rest day is extra, not rest, so it takes the color of an unplanned one.
    private var barColor: Color {
        guard let type = day.workout?.workoutType, type != .rest else { return Hue.emerald.solid }
        return type.tint
    }

    private var metaParts: [Text] {
        let workout = day.workout
        let hasRuns = !day.runs.isEmpty
        var parts: [Text] = []
        if day.isMissed { parts.append(Text("Missed").bold().foregroundStyle(Hue.rose.strongText)) }
        if let type = workout?.workoutType {
            parts.append(Text(type.label).fontWeight(.semibold).foregroundStyle(type.hue.text))
        }
        if let workout, !hasRuns, !day.isMissed, !workout.isScheduleSettled,
           let time = workout.resolvedScheduledTime(defaults: session.settings?.defaultWorkoutTimes) {
            parts.append(Text(DateFormatting.clockTime(time)))
        }
        if day.runs.count == 1, day.runs[0].averageSpeedMps > 0 {
            parts.append(Text(units.pace(speedMps: day.runs[0].averageSpeedMps)))
        }
        if let workout, workout.workoutType == .strength, !hasRuns,
           let start = workout.syncedStrength?.summary(fallback: session.timeZone).first {
            parts.append(Text(start))
        }
        if let place = workout?.placeLabel, !hasRuns { parts.append(Text(place)) }
        return parts
    }

    private var meta: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(FlowLayout(spacing: 6, lineSpacing: 2)) : AnyLayout(HStackLayout(spacing: 6))
        return layout {
            HStack(spacing: 0) {
                ForEach(Array(metaParts.enumerated()), id: \.offset) { index, part in
                    if index > 0 { DotSeparator() }
                    part
                }
            }
            if let race = day.races.first {
                Label(race.name, systemImage: "flag.fill")
                    .labelStyle(TightLabelStyle())
                    .fontWeight(.semibold)
                    .foregroundStyle(Hue.fuchsia.text)
            }
            if let workout = day.workout, workout.hasSeparateStrength {
                Image(systemName: "dumbbell.fill")
                    .imageScale(.small)
                    .foregroundStyle(workout.strengthCompleted == true ? Hue.emerald.strongText : Hue.violet.strongText)
                    .accessibilityLabel(workout.strengthCompleted == true ? "Strength done" : "Strength planned")
            }
            if day.runs.contains(where: { !($0.notes ?? []).isEmpty }) {
                Image(systemName: "note.text")
                    .imageScale(.small)
                    .foregroundStyle(Hue.sky.strongText)
                    .accessibilityLabel("Has a note")
            }
            if let shoe = day.runs.compactMap({ session.shoe(id: $0.shoeId) }).first {
                ShoeThumbnailView(shoe: shoe, size: .xs)
                    .accessibilityHidden(false)
                    .accessibilityLabel("Shoe: \(shoe.displayName)")
            }
        }
    }
}

/// The ` · ` separator in metric lines (`text-stone-300 dark:text-stone-600`).
struct DotSeparator: View {
    var body: some View {
        Text(verbatim: " · ")
            .foregroundStyle(SlopTheme.separatorDot)
            .accessibilityHidden(true)
    }
}

// MARK: - Day detail

/// The open day (`DayDetailContent` in DayDetailPanel.tsx): races, the planned workout, and every
/// run logged that day.
struct DayDetailContent: View {
    let day: TrainingDay
    var onAddShoe: (() -> Void)?

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var editingNotes = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            ForEach(day.races) { race in
                raceLine(race)
            }

            if let workout = day.workout {
                workoutSection(workout)
            }

            if !day.runs.isEmpty || day.workout?.syncedStrength != nil {
                runsSection
            }

            if day.workout == nil && day.runs.isEmpty && day.races.isEmpty {
                Text(day.isPast ? "No run was planned or logged." : "Nothing is planned for this day yet.")
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
        .errorAlert($error)
    }

    // MARK: Race

    private func raceLine(_ race: RaceEvent) -> some View {
        FlowLayout(spacing: 8, lineSpacing: 2) {
            Label(race.name, systemImage: "flag.fill")
                .labelStyle(TightLabelStyle())
                .bodyFont(14, weight: .bold)
                .foregroundStyle(Hue.fuchsia.text)
            if race.distance != race.name {
                Text(race.distance)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.secondary)
            }
            if let time = race.finishTime.map({ String(localized: "Finished: \($0)") })
                ?? race.goalTime?.nonEmpty.map({ String(localized: "Goal: \($0)") }) {
                Text(time).monoFont(14)
            }
        }
    }

    // MARK: Workout

    @ViewBuilder
    private func workoutSection(_ workout: PlannedWorkout) -> some View {
        // Once the run or strength workout is in, its own start time is what matters.
        let showsSchedule = !workout.isScheduleSettled && workout.hasScheduledActivity
        let time = workout.resolvedScheduledTime(defaults: session.settings?.defaultWorkoutTimes)
        // Strength Apple Health completed is shown with the day's runs, with nothing to uncheck.
        let showsComplete = workout.workoutType.isManuallyCompletable && !workout.isStrengthLocked

        VStack(alignment: .leading, spacing: 20) {
            if let comparedSession {
                VStack(alignment: .leading, spacing: 0) {
                    PlanVsActualTable(
                        workout: workout,
                        pace: workout.targetPaceDescription.flatMap(meaningful),
                        heartRate: workout.targetHrZone.flatMap(meaningful),
                        totals: comparedSession,
                        reportID: day.workoutReportID,
                        runs: day.workoutRuns
                    )
                    .id(workout.id)
                    if let reportID = day.workoutReportID {
                        WorkoutEffortLine(
                            reportID: reportID,
                            workout: workout,
                            runs: day.workoutRuns
                        )
                        .id(workout.id)
                    }
                }
            } else if hasSpecs(workout) {
                Figures(items: targets(workout))
            }

            // With nothing recorded yet. The strength added to a day has its own button, further down.
            if day.date == session.today, !workout.isScheduleSettled {
                WatchStartButton(workout: workout, isStrength: workout.workoutType == .strength)
            }

            if let reportID = day.workoutReportID, showsComplete || (showsSchedule && time != nil) {
                FlowLayout(spacing: 20, lineSpacing: 10) {
                    if showsComplete {
                        completeButton(workout, reportID: reportID)
                    }
                    if showsSchedule, let time {
                        ScheduledTimeRow(day: day, workout: workout, reportID: reportID, time: time, error: $error)
                    }
                }
            }

            if workout.details?.nonEmpty != nil || workout.rationale?.nonEmpty != nil {
                VStack(alignment: .leading, spacing: 12) {
                    if let details = workout.details?.nonEmpty {
                        MarkdownView(details)
                            .foregroundStyle(SlopTheme.body)
                    }
                    if let rationale = workout.rationale?.nonEmpty {
                        Text("\(Text("Coach's Note:").bold().foregroundStyle(SlopTheme.secondary)) \(rationale)")
                            .foregroundStyle(SlopTheme.muted)
                    }
                }
                .bodyFont(14)
            }

            if let strength = workout.normalizedStrengthAddon {
                strengthSection(workout, content: strength)
            }

            if workout.athleteNotes?.nonEmpty != nil || canAddNotes {
                notes(workout)
            }
        }
        .holdsTrainingDay(editingNotes)
        .sheet(isPresented: $editingNotes) {
            if let reportID = day.workoutReportID {
                TextEditorSheet(
                    title: String(localized: "Your Notes"),
                    initialText: workout.athleteNotes ?? "",
                    prompt: String(localized: "How did it go? Anything your coach should know?")
                ) { text in
                    try await session.updateWorkout(workout, in: reportID, patch: .init(athleteNotes: text))
                }
            }
        }
    }

    private func hasSpecs(_ workout: PlannedWorkout) -> Bool {
        workout.targetDurationMinutes > 0 || workout.targetDistanceKm > 0
            || workout.targetPaceDescription.flatMap(meaningful) != nil
            || workout.targetHrZone.flatMap(meaningful) != nil
            || workout.placeLabel != nil
    }

    /// What the workout's runs add up to, to show next to its targets.
    private var comparedSession: SessionTotals? {
        guard let workout = day.workout, hasSpecs(workout) else { return nil }
        return day.sessionTotals
    }

    private func targets(_ workout: PlannedWorkout) -> [Figure] {
        var figures: [Figure] = []
        if workout.targetDurationMinutes > 0 {
            figures.append(Figure(String(localized: "Duration"), "\(Int(workout.targetDurationMinutes)) min"))
        }
        if workout.targetDistanceKm > 0 {
            figures.append(Figure(String(localized: "Distance"), "~\(units.distance(km: workout.targetDistanceKm))"))
        }
        if let pace = workout.targetPaceDescription.flatMap(meaningful) {
            figures.append(Figure(workout.isTreadmill ? String(localized: "Treadmill pace") : String(localized: "Pace"), pace))
        }
        if let heartRate = workout.targetHrZone.flatMap(meaningful) {
            figures.append(Figure(String(localized: "Heart rate"), heartRate))
        }
        if let place = workout.placeLabel {
            let course = workout.course.map { " (\($0.summary(units: units.units)))" } ?? ""
            figures.append(Figure(String(localized: "Where"), place + course))
        }
        return figures
    }

    /// `isMeaningfulMetricLabel`: hides "N/A", "—" and friends.
    private func meaningful(_ value: String) -> String? {
        guard let trimmed = value.nonEmpty else { return nil }
        let lowered = trimmed.lowercased()
        return ["n/a", "na", "-", "—", "none", "null"].contains(lowered) ? nil : trimmed
    }

    private func completeButton(_ workout: PlannedWorkout, reportID: String) -> some View {
        let isStrength = workout.workoutType == .strength
        let done = workout.completed == true
        let futureIncomplete = day.isFuture && !done
        return Button {
            Task {
                await $error.capture("Couldn't update workout") {
                    try await session.updateWorkout(workout, in: reportID, patch: .init(completed: !done))
                }
            }
        } label: {
            Label {
                Text(done ? (isStrength ? "Strength Completed" : "Completed") : (isStrength ? "Mark Strength Complete" : "Mark Complete"))
            } icon: {
                Image(systemName: isStrength && !done ? "dumbbell.fill" : "checkmark")
                    .fontWeight(.heavy)
            }
        }
        .buttonStyle(Self.completionStyle(done: done, fill: isStrength ? Color(hex: Hue.violet.c600) : theme.accentSolid))
        .disabled(futureIncomplete)
        .sensoryFeedback(.success, trigger: done) { !$0 && $1 }
    }

    /// Filled while there is something to check off, and quiet once it's done.
    private static func completionStyle(done: Bool, fill: Color) -> AccentButtonStyle {
        AccentButtonStyle(
            fill: done ? Color(light: Hue.emerald.c600, dark: Hue.emerald.c400, lightAlpha: 0.1, darkAlpha: 0.15) : fill,
            foreground: done ? Hue.emerald.text : .white,
            fullWidth: false
        )
    }

    private func strengthSection(_ workout: PlannedWorkout, content: String) -> some View {
        let showToggle = workout.hasSeparateStrength && day.workoutReportID != nil
        let done = showToggle && workout.strengthCompleted == true
        return VStack(alignment: .leading, spacing: 10) {
            Hairline().padding(.bottom, 10)
            FlowLayout(spacing: 16, lineSpacing: 8) {
                Label {
                    Text("Strength & Stability").foregroundStyle(SlopTheme.ink)
                } icon: {
                    Image(systemName: "dumbbell.fill").foregroundStyle(Hue.violet.strongText)
                }
                .labelStyle(TightLabelStyle())
                .displayFont(18)
                .accessibilityAddTraits(.isHeader)
                if showToggle, !workout.isStrengthLocked, let reportID = day.workoutReportID {
                    Button {
                        Task {
                            await $error.capture("Couldn't update strength") {
                                try await session.updateWorkout(workout, in: reportID, patch: .init(strengthCompleted: !done))
                            }
                        }
                    } label: {
                        Label(done ? "Strength Completed" : "Mark Complete", systemImage: "checkmark")
                            .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(Self.completionStyle(done: done, fill: Color(hex: Hue.violet.c600)))
                    .disabled(day.isFuture && !done)
                }
                if let watchPlan = session.watch.plan(for: workout.id, kind: .strengthAddon) {
                    WatchBadge(plan: watchPlan)
                }
            }
            if showToggle, !done, day.date == session.today {
                WatchStartButton(workout: workout, isStrength: true)
            }
            MarkdownView(content)
                .bodyFont(14)
                .foregroundStyle(done ? SlopTheme.muted : SlopTheme.body)
        }
    }

    /// A logged run takes its own notes, so the workout only offers one when there is no run.
    private var canAddNotes: Bool {
        day.workoutReportID != nil && !day.isFuture && day.runs.isEmpty
    }

    @ViewBuilder
    private func notes(_ workout: PlannedWorkout) -> some View {
        if let notes = workout.athleteNotes?.nonEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Text("\(Text("Your Notes:").bold().foregroundStyle(SlopTheme.ink)) \(notes)")
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
                if day.workoutReportID != nil {
                    Button("Edit notes") { editingNotes = true }
                        .buttonStyle(GhostButtonStyle(color: theme.accent))
                        .padding(.leading, -10)
                }
            }
        } else if canAddNotes {
            Button {
                editingNotes = true
            } label: {
                Label("Add notes for your coach", systemImage: "square.and.pencil")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: theme.accent))
            .padding(.leading, -10)
        }
    }

    // MARK: Runs

    private var runsSection: some View {
        let matchedIDs = Set((day.workout?.sessionRuns ?? []).map(\.runId))
        return VStack(alignment: .leading, spacing: 28) {
            if day.workout != nil { Hairline().padding(.bottom, -8) }
            if day.runs.count > 1 {
                Text("\(day.runs.count) runs, \(Text(UnitFormatter.compactDuration(seconds: day.loggedMovingSeconds)).bold().foregroundStyle(SlopTheme.ink)), \(units.distance(meters: day.loggedDistanceMeters))")
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.secondary)
                    .padding(.bottom, -12)
            }
            if let strength = day.workout?.syncedStrength {
                LoggedStrengthView(strength: strength)
            }
            ForEach(day.runs) { run in
                LoggedRunView(
                    run: run,
                    isMatched: matchedIDs.contains(run.id),
                    isComparedToPlan: comparedSession != nil && matchedIDs == [run.id],
                    isTreadmill: run.isTreadmillRun(workout: matchedIDs.contains(run.id) ? day.workout : nil),
                    onAddShoe: onAddShoe
                )
            }
        }
    }
}

/// The mark on a recorded run or workout that counts toward the day's plan.
private struct MatchedToPlan: View {
    var body: some View {
        Label("Matched to Plan", systemImage: "checkmark")
            .labelStyle(TightLabelStyle())
            .bodyFont(12, weight: .semibold)
            .foregroundStyle(Hue.emerald.strongText)
    }
}

/// `PlanVsActual` in PlanVsActual.tsx: the workout's targets next to what its matched run, or
/// several runs combined, recorded.
private struct PlanVsActualTable: View {
    let workout: PlannedWorkout
    let pace: String?
    let heartRate: String?
    let totals: SessionTotals
    let reportID: String?
    /// The workout's runs that are loaded.
    let runs: [SyncedRun]

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    /// Nil until the server answers, or when it can't be reached or is too old to compare parts.
    @State private var parts: WorkoutComparisonResponse?
    /// Fits the longest recorded value ("10:09 /mi"), which leaves the rest of the row to the targets.
    @ScaledMetric(relativeTo: .caption) private var actualWidth: CGFloat = 76
    @ScaledMetric(relativeTo: .caption) private var labelWidth: CGFloat = 76
    @Environment(\.horizontalSizeClass) private var sizeClass

    /// Asks again when the workout or its runs change.
    private struct Request: Equatable {
        let reportID: String?
        let workout: PlannedWorkout
        let runs: [SyncedRun]
    }

    private var rows: [PlanVsActualRow] {
        let averageHeartrate = totals.averageHeartrate ?? 0
        // Watch distance and pace on a treadmill are guesses, unless the athlete entered each treadmill distance.
        // That's a run planned on one, or recorded indoors even on a day planned outside.
        let distanceTrusted = runs.distanceTrusted(for: workout)
        let length = [
            PlanVsActualRow(label: String(localized: "Duration"),
                planned: workout.targetDurationMinutes > 0 ? UnitFormatter.minutes(workout.targetDurationMinutes) : nil,
                actual: totals.movingTimeSeconds > 0 ? UnitFormatter.compactDuration(seconds: totals.movingTimeSeconds) : nil),
            PlanVsActualRow(label: String(localized: "Distance"),
                planned: workout.targetDistanceKm > 0 ? "~\(units.distance(km: workout.targetDistanceKm))" : nil,
                actual: totals.distanceMeters > 0 && distanceTrusted ? units.distance(meters: totals.distanceMeters) : nil),
        ]
        // A structured workout compares each part: its overall pace mixes easy and hard running.
        let rest = workout.structure != nil ? parts?.comparison?.rows(units: units, paceCue: pace) ?? [] : [
            PlanVsActualRow(label: String(localized: "Pace"),
                planned: pace,
                actual: totals.averageSpeedMps > 0 && distanceTrusted ? units.pace(speedMps: totals.averageSpeedMps) : nil),
            PlanVsActualRow(label: String(localized: "Heart rate"),
                planned: heartRate,
                actual: averageHeartrate > 0 ? "\(Int(averageHeartrate.rounded())) bpm" : nil),
        ]
        return (length + rest).filter { $0.planned != nil || $0.actual != nil }
    }

    private var partsNote: String? {
        guard workout.structure != nil, let parts else { return nil }
        guard let comparison = parts.comparison else {
            return runs.onTreadmill(for: workout)
                ? String(localized: "The planned parts couldn't be told apart in this run, so they aren't compared.")
                : String(localized: "The planned parts couldn't be told apart in this run, so pace isn't compared.")
        }
        return comparison.estimated ? String(localized: "Some parts were worked out from changes in your pace.") : nil
    }

    private func loadParts() async {
        guard workout.structure != nil, let reportID else { return }
        let latest = try? await session.call {
            try await $0.workoutComparison(reportID: reportID, workoutID: workout.id)
        }
        guard !Task.isCancelled else { return }
        parts = latest
    }

    var body: some View {
        VStack(spacing: 0) {
            columns {
                Color.clear.frame(height: 0)
            } planned: {
                Text("Planned").foregroundStyle(SlopTheme.muted)
            } actual: {
                Text("Actual").foregroundStyle(Hue.emerald.strongText)
            }
            .bodyFont(12, weight: .semibold)
            .accessibilityHidden(true)

            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                Hairline()
                columns {
                    Text(row.label)
                        .bodyFont(12, weight: .medium)
                        .foregroundStyle(SlopTheme.muted)
                } planned: {
                    PlannedTargetText(row.planned ?? "—")
                        .monoFont(13, weight: .semibold)
                        .foregroundStyle(SlopTheme.body)
                } actual: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.actual ?? "—")
                            .monoFont(13)
                            .foregroundStyle(SlopTheme.ink)
                        if let note = row.note {
                            Text(note)
                                .bodyFont(11, weight: .medium)
                                .foregroundStyle(SlopTheme.muted)
                        }
                    }
                }
                .accessibilityElement()
                .accessibilityLabel(row.label)
                .accessibilityValue("Planned \(row.planned ?? String(localized: "none")), actual \([row.actual ?? String(localized: "none"), row.note].compactMap(\.self).joined(separator: ", "))")
            }
            Hairline()
            if let partsNote {
                Text(partsNote)
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 8)
            }
        }
        .task(id: Request(reportID: reportID, workout: workout, runs: runs)) { await loadParts() }
    }

    private func columns(
        @ViewBuilder label: () -> some View,
        @ViewBuilder planned: () -> some View,
        @ViewBuilder actual: () -> some View
    ) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            // A phone at large text needs the room for the numbers.
            label().frame(width: sizeClass == .regular ? labelWidth : 76, alignment: .leading)
            planned().frame(maxWidth: .infinity, alignment: .leading)
            actual().frame(width: min(workout.structure == nil ? actualWidth : actualWidth * 1.45, 130), alignment: .leading)
        }
        .padding(.vertical, 8)
    }
}

/// A target such as "Z2 (133–147 bpm)". When it doesn't fit on one line, the part in parentheses
/// moves to the next line whole, and ranges don't break at their dash.
private struct PlannedTargetText: View {
    private let rawTarget: String

    @Environment(\.dynamicTypeSize) private var typeSize

    init(_ target: String) { rawTarget = target }

    /// At accessibility sizes a range can be wider than the column, where the dash is the best place to break.
    private var target: String {
        typeSize.isAccessibilitySize ? rawTarget : rawTarget.replacing("–", with: "\u{2060}–\u{2060}")
    }

    var body: some View {
        let target = target
        if let match = target.wholeMatch(of: /(.*\S)\s+(\(.+\))/) {
            ViewThatFits(in: .horizontal) {
                Text(target).lineLimit(1)
                VStack(alignment: .leading, spacing: 2) {
                    Text(String(match.1))
                    Text(String(match.2))
                }
            }
        } else {
            Text(target)
        }
    }
}

/// `inline-flex items-center gap-1` labels: icon and title close together.
struct TightLabelStyle: LabelStyle {
    var iconColor: Color?

    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            if let iconColor {
                configuration.icon.imageScale(.small).foregroundStyle(iconColor)
            } else {
                configuration.icon.imageScale(.small)
            }
            configuration.title
        }
    }
}

// MARK: - Scheduled time

private struct ScheduledTimeRow: View {
    let day: TrainingDay
    let workout: PlannedWorkout
    let reportID: String
    let time: String
    @Binding var error: ErrorMessage?

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    /// Saves run in order, so a slow earlier response can't overwrite a later edit.
    @State private var saveQueue: Task<Void, Never>?
    @State private var resets = 0

    private var defaultTime: String? {
        workout.defaultScheduledTime(defaults: session.settings?.defaultWorkoutTimes)
    }

    var body: some View {
        HStack(spacing: 8) {
            Label("Scheduled", systemImage: "clock")
                .labelStyle(TightLabelStyle())
                .bodyFont(12, weight: .bold)
                .foregroundStyle(SlopTheme.secondary)

            RowTimePicker(label: String(localized: "Scheduled time"), time: time, discardToken: resets) {
                await update(.set($0))
            }
            .monoFont(14)

            if workout.scheduledTimeCustomized == true, let defaultTime, defaultTime != time {
                Button {
                    resets += 1
                    Task { await update(.reset) }
                } label: {
                    Label("Reset", systemImage: "arrow.counterclockwise")
                        .labelStyle(TightLabelStyle())
                }
                .buttonStyle(GhostButtonStyle(color: SlopTheme.muted))
            }

            if let watchPlan = session.watch.plan(for: workout.id, kind: .primary) {
                WatchBadge(plan: watchPlan)
            }
        }
    }

    private func update(_ change: APIClient.WorkoutPatch.TimeChange) async {
        let previous = saveQueue
        let task = Task {
            await previous?.value
            await $error.capture("Couldn't change the time") {
                try await session.updateWorkout(workout, in: reportID, patch: .init(scheduledTime: change))
            }
        }
        saveQueue = task
        await task.value
    }
}

/// Shows that a workout is on Apple Watch; tapping opens WorkoutKit's native preview sheet.
private struct WatchBadge: View {
    let plan: WorkoutPlan
    @State private var showingPreview = false

    var body: some View {
        Button {
            showingPreview = true
        } label: {
            Label("On Watch", systemImage: "applewatch")
                .labelStyle(TightLabelStyle())
                .bodyFont(11, weight: .bold)
                .foregroundStyle(SlopTheme.muted)
                .padding(.vertical, 6)
                .padding(.horizontal, 4)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Scheduled on Apple Watch")
        .accessibilityHint("Previews the steps sent to Apple Watch")
        .workoutPreview(plan, isPresented: $showingPreview)
    }
}

// MARK: - Logged run

/// `LoggedRun`: one synced run with its metrics, notes and splits.
struct LoggedRunView: View {
    let run: SyncedRun
    let isMatched: Bool
    /// This run alone is next to the plan's targets, so its main metrics are left out here.
    var isComparedToPlan = false
    var isTreadmill = false
    var onAddShoe: (() -> Void)?

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var noteDraft: RunNote?
    @State private var deletingNote: RunNote?
    @State private var addingNote = false
    @State private var editingDistance = false
    @State private var isReverting = false
    @State private var error: ErrorMessage?

    private var canCorrectDistance: Bool { isTreadmill || run.hasCorrectedDistance }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FlowLayout(spacing: 12, lineSpacing: 4) {
                Text(run.name)
                    .displayFont(18)
                    .foregroundStyle(SlopTheme.ink)
                    .accessibilityAddTraits(.isHeader)
                if isMatched { MatchedToPlan() }
                if run.sportType != "Run" {
                    Text(run.sportType)
                        .bodyFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }
            }

            if !isComparedToPlan {
                Figures(items: figures)
                    .padding(.top, 10)
            }

            telemetry
                .padding(.top, 10)

            RunShoeQuickPicker(run: run, collapsible: true, onAddShoe: onAddShoe)
                .padding(.top, 12)

            if let correction = run.correction {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Corrected Workout", systemImage: "pencil")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(14, weight: .bold)
                        .foregroundStyle(Hue.amber.text)
                    Text(correction.reason)
                        .bodyFont(14)
                        .foregroundStyle(SlopTheme.body)
                    if let orig = correction.original {
                        let origParts: [String] = ([
                            units.distance(meters: orig.distanceMeters),
                            UnitFormatter.compactDuration(seconds: orig.movingTimeSeconds),
                            units.pace(speedMps: orig.averageSpeedMps),
                            (orig.averageHeartrate ?? 0) > 0 ? "\(Int((orig.averageHeartrate ?? 0).rounded())) bpm" : nil,
                        ] as [String?]).compactMap(\.self)
                        Text("\(Text("Original:").bold()) \(origParts.joined(separator: " · "))")
                            .monoFont(12, weight: .medium)
                            .foregroundStyle(SlopTheme.muted)
                    }
                    HStack(spacing: 12) {
                        if canCorrectDistance {
                            Button {
                                editingDistance = true
                            } label: {
                                Label("Edit distance", systemImage: "ruler")
                                    .labelStyle(TightLabelStyle())
                            }
                            .buttonStyle(GhostButtonStyle(color: theme.accent))
                            .padding(.leading, -10)
                        }
                        Button {
                            Task {
                                isReverting = true
                                defer { isReverting = false }
                                await $error.capture("Couldn't revert the correction") {
                                    try await session.revertRunCorrection(runID: run.id)
                                }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                if isReverting { ProgressView().controlSize(.small) } else { Image(systemName: "arrow.uturn.backward") }
                                Text("Revert")
                            }
                        }
                        .buttonStyle(GhostButtonStyle(color: Hue.amber.strongText))
                        .padding(.leading, canCorrectDistance ? 0 : -10)
                        .disabled(isReverting)
                    }
                }
                .padding(.top, 12)
            }

            if let description = run.description?.nonEmpty {
                Text("“\(description)”")
                    .italic()
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.secondary)
                    .padding(.top, 12)
            }

            notesSection
                .padding(.top, 12)

            RunRouteSection(run: run)
                .padding(.top, 14)
        }
        .holdsTrainingDay(noteDraft != nil || addingNote || editingDistance)
        .sheet(item: $noteDraft) { note in
            TextEditorSheet(title: String(localized: "Edit Note"), initialText: note.content, prompt: String(localized: "Note")) { text in
                let notes = try await session.call { try await $0.updateRunNote(id: note.id, content: text) }
                session.updateNotes(notes, forRun: run.id)
            }
        }
        .sheet(isPresented: $addingNote) {
            TextEditorSheet(
                title: String(localized: "Add Note"),
                initialText: "",
                prompt: String(localized: "Tell your coach how this run felt, or why it was cut short.")
            ) { text in
                let notes = try await session.call { try await $0.addRunNote(runID: run.id, content: text) }
                session.updateNotes(notes, forRun: run.id)
            }
        }
        .sheet(isPresented: $editingDistance) {
            TreadmillDistanceSheet(run: run) { distanceMeters in
                try await session.saveRunCorrection(runID: run.id, distanceMeters: distanceMeters)
            }
        }
        .errorAlert($error)
    }

    private var figures: [Figure] {
        [
            Figure(String(localized: "Moving Time"), UnitFormatter.compactDuration(seconds: run.movingTimeSeconds)),
            Figure(String(localized: "Distance"), units.distance(meters: run.distanceMeters)),
            Figure(String(localized: "Avg Pace"), units.pace(speedMps: run.averageSpeedMps)),
            (run.averageHeartrate ?? 0) > 0
                ? Figure(String(localized: "Avg HR"), "\(Int((run.averageHeartrate ?? 0).rounded())) bpm")
                : Figure(String(localized: "Elevation"), "+\(units.elevation(meters: run.totalElevationGainMeters))"),
        ]
    }

    @ViewBuilder
    private var telemetry: some View {
        let parts: [String] = [
            run.localTime(in: session.timeZone).map { DateFormatting.clockTime($0) },
            isComparedToPlan || (run.averageHeartrate ?? 0) > 0 ? "+\(units.elevation(meters: run.totalElevationGainMeters))" : nil,
            (run.maxHeartrate ?? 0) > 0 ? "Max \(Int((run.maxHeartrate ?? 0).rounded())) bpm" : nil,
            (run.averageCadence ?? 0) > 0 ? "\(Int(((run.averageCadence ?? 0) * 2).rounded())) spm" : nil,
            (run.perceivedExertion ?? 0) > 0 ? "RPE \(Int(run.perceivedExertion ?? 0))/10" : nil,
        ].compactMap(\.self)
        if !parts.isEmpty {
            FlowLayout(spacing: 14, lineSpacing: 4) {
                ForEach(parts, id: \.self) { Text($0) }
            }
            .monoFont(12, weight: .semibold)
            .foregroundStyle(SlopTheme.muted)
        }
    }

    private var notesSection: some View {
        let notes = run.notes ?? []
        return VStack(alignment: .leading, spacing: 6) {
            if !notes.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Label {
                        Text(notes.count == 1 ? String(localized: "Run Note") : String(localized: "Run Notes (\(notes.count))"))
                            .foregroundStyle(SlopTheme.ink)
                    } icon: {
                        Image(systemName: "note.text").foregroundStyle(Hue.sky.strongText)
                    }
                    .labelStyle(TightLabelStyle())
                    .bodyFont(14, weight: .bold)
                    ForEach(notes) { note in
                        noteRow(note)
                    }
                }
            }
            HStack(spacing: 12) {
                Button {
                    addingNote = true
                } label: {
                    Label("Add note", systemImage: "plus")
                        .labelStyle(TightLabelStyle())
                }
                .buttonStyle(GhostButtonStyle(color: theme.accent))
                .padding(.leading, -10)

                if canCorrectDistance && run.correction == nil {
                    Button {
                        editingDistance = true
                    } label: {
                        Label("Correct distance", systemImage: "ruler")
                            .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(GhostButtonStyle(color: theme.accent))
                }
            }
        }
    }

    private func noteRow(_ note: RunNote) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(note.content)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
                HStack(spacing: 4) {
                    if note.isFromCoach {
                        Text("Coach ·").fontWeight(.bold).foregroundStyle(Hue.sky.text)
                    }
                    Text(DateFormatting.monthDay(ofTimestamp: note.updatedAt, in: session.timeZone))
                }
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture { noteDraft = note }
            .accessibilityAddTraits(.isButton)
            .accessibilityHint("Edits the note")

            Button {
                deletingNote = note
            } label: {
                Image(systemName: "trash")
                    .font(.system(size: 13))
                    .foregroundStyle(SlopTheme.faint)
                    .frame(width: 32, height: 32)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Delete run note")
            .confirmationDialog(
                "Delete this note?",
                isPresented: Binding(get: { deletingNote?.id == note.id }, set: { if !$0 { deletingNote = nil } }),
                titleVisibility: .visible
            ) {
                Button("Delete Note", role: .destructive) {
                    Task {
                        await $error.capture("Couldn't delete note") {
                            let notes = try await session.call { try await $0.deleteRunNote(id: note.id) }
                            session.updateNotes(notes, forRun: run.id)
                        }
                    }
                }
            } message: {
                Text("“\(note.content)”")
            }
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Text editor sheet

/// A small sheet for writing a note, styled like the web's inputs.
struct TextEditorSheet: View {
    let title: String
    let initialText: String
    let prompt: String
    let save: (String) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var isSaving = false
    @State private var error: ErrorMessage?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            TextField(prompt, text: $text, axis: .vertical)
                .lineLimit(3...)
                .focused($focused)
                .frame(maxHeight: .infinity, alignment: .topLeading)
                .slopField(focused: focused)
                .padding(16)
                .slopScreenBackground()
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", role: .cancel) { dismiss() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Save", role: .confirm) {
                            Task {
                                isSaving = true
                                defer { isSaving = false }
                                await $error.capture("Couldn't save") {
                                    try await save(text.trimmingCharacters(in: .whitespacesAndNewlines))
                                    dismiss()
                                }
                            }
                        }
                        .disabled(isSaving || (text.nonEmpty == nil && initialText.isEmpty))
                    }
                }
                .errorAlert($error)
        }
        // A half sheet with the keyboard up: the keyboard adds its own height, so `.medium` would fill
        // the screen, and offering `.large` makes the sheet jump to it as the keyboard opens.
        .presentationDetents([.height(220)])
        .onAppear {
            text = initialText
            focused = true
        }
    }
}

// MARK: - Treadmill distance sheet

/// Half sheet for entering the exact distance shown on the treadmill.
private struct TreadmillDistanceSheet: View {
    let run: SyncedRun
    let save: (Double) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.units) private var units
    @State private var rawDistance = ""
    @State private var isSaving = false
    @State private var error: ErrorMessage?
    @FocusState private var focused: Bool

    private var watchDistanceMeters: Double {
        run.correction?.original?.distanceMeters ?? run.distanceMeters
    }

    private var parsedMeters: Double? {
        units.parseDistanceMeters(rawDistance)
    }

    private var previewPace: String? {
        guard let meters = parsedMeters, run.movingTimeSeconds > 0 else { return nil }
        return units.pace(speedMps: meters / run.movingTimeSeconds)
    }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                Text("Watch recorded \(units.distance(meters: watchDistanceMeters, decimals: 2))")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)

                HStack(spacing: 10) {
                    TextField(units.distanceInput(meters: watchDistanceMeters), text: $rawDistance)
                        .keyboardType(.decimalPad)
                        .monoFont(18)
                        .foregroundStyle(SlopTheme.ink)
                        .focused($focused)
                        .slopField(focused: focused)

                    Text(units.unitLabel)
                        .monoFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }

                if let previewPace {
                    Text("Avg pace \(previewPace)")
                        .monoFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.secondary)
                }

                Spacer(minLength: 0)
            }
            .padding(16)
            .slopScreenBackground()
            .navigationTitle("Treadmill Distance")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", role: .cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save", role: .confirm) {
                        guard let meters = parsedMeters else { return }
                        Task {
                            isSaving = true
                            defer { isSaving = false }
                            await $error.capture("Couldn't save distance") {
                                try await save(meters)
                                dismiss()
                            }
                        }
                    }
                    .disabled(isSaving || parsedMeters == nil)
                }
            }
            .errorAlert($error)
        }
        .presentationDetents([.height(240)])
        .onAppear {
            rawDistance = run.hasCorrectedDistance ? units.distanceInput(meters: run.distanceMeters) : ""
            focused = true
        }
    }
}

// MARK: - Flow layout

/// Wraps children onto new lines, like `flex flex-wrap`.
struct FlowLayout: Layout {
    var spacing: CGFloat = 8
    var lineSpacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        let width = rows.map(\.width).max() ?? 0
        let height = rows.reduce(0) { $0 + $1.height } + lineSpacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for (index, size) in zip(row.indices, row.sizes) {
                subviews[index].place(
                    at: CGPoint(x: x, y: y + (row.height - size.height) / 2),
                    proposal: ProposedViewSize(size)
                )
                x += size.width + spacing
            }
            y += row.height + lineSpacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var sizes: [CGSize] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = []
        var current = Row()
        for (index, subview) in subviews.enumerated() {
            var size = subview.sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            if size.width > width - (current.indices.isEmpty ? 0 : current.width + spacing), !current.indices.isEmpty {
                rows.append(current)
                current = Row()
            }
            if size.width == width {
                size = subview.sizeThatFits(ProposedViewSize(width: width, height: nil))
            }
            current.width += (current.indices.isEmpty ? 0 : spacing) + size.width
            current.height = max(current.height, size.height)
            current.indices.append(index)
            current.sizes.append(size)
        }
        if !current.indices.isEmpty { rows.append(current) }
        return rows
    }
}

/// The Apple Health strength workout that completed the day's strength, shown like `LoggedRunView`.
private struct LoggedStrengthView: View {
    let strength: MatchedHealthStrength

    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FlowLayout(spacing: 12, lineSpacing: 4) {
                Text(strength.activityLabel)
                    .displayFont(18)
                    .foregroundStyle(SlopTheme.ink)
                    .accessibilityAddTraits(.isHeader)
                MatchedToPlan()
            }

            let telemetry = strength.telemetry(fallback: session.timeZone)
            if !telemetry.isEmpty {
                FlowLayout(spacing: 14, lineSpacing: 4) {
                    ForEach(telemetry, id: \.self) { Text($0) }
                }
                .monoFont(12, weight: .semibold)
                .foregroundStyle(SlopTheme.muted)
                .padding(.top, 8)
            }
        }
    }
}
