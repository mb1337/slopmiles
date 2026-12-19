import SwiftUI
import WorkoutKit

// MARK: - Day row (mobile accordion)

/// One row of the week list: date tile, badges, title and metrics, with an expandable detail.
struct DayRow: View {
    let day: TrainingDay
    let isOpen: Bool
    let onToggle: () -> Void
    var onAddShoe: (() -> Void)?

    @Environment(\.slop) private var theme
    @Environment(\.units) private var units
    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(spacing: 0) {
            Button(action: onToggle) {
                header
                    .padding(12)
                    .contentShape(.rect)
            }
            .buttonStyle(DayRowButtonStyle())
            .accessibilityHint(isOpen ? "Collapses the day" : "Shows the day's details")

            if isOpen {
                VStack(alignment: .leading, spacing: 0) {
                    Hairline()
                    DayDetailContent(day: day, onAddShoe: onAddShoe)
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(theme.ground)
                }
                .transition(.opacity)
            }
        }
        .background(rowBackground)
        // Keeps the detail inside the row while the row grows or shrinks, instead of drawing
        // over the rows below.
        .clipped()
    }

    private var rowBackground: Color {
        if isOpen { return theme.panel.opacity(0.6) }
        if day.isMissed { return Color(light: Hue.rose.c50, dark: 0x4C0519, lightAlpha: 0.35, darkAlpha: 0.2) }
        return theme.ground
    }

    private var accentColor: Color {
        if day.isMissed { return Hue.rose.solid }
        if let workout = day.workout { return workout.workoutType.tint }
        if !day.runs.isEmpty { return Hue.emerald.solid }
        return Color(light: 0xD6D3CD, dark: 0x44403C)
    }

    private var header: some View {
        HStack(spacing: 12) {
            dateTile

            VStack(alignment: .leading, spacing: 2) {
                badges
                Text(day.primaryTitle)
                    .bodyFont(14, weight: day.isEmpty ? .medium : .bold)
                    .foregroundStyle(titleColor)
                    .strikethrough(day.workout?.isCrossedOff == true)
                    .opacity(day.workout?.isCrossedOff == true ? 0.55 : 1)
                    .lineLimit(1)
                metrics
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            HStack(spacing: 8) {
                if day.workout?.completed == true || (day.workout == nil && !day.runs.isEmpty) {
                    CheckBadge()
                }
                Image(systemName: "chevron.down")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(isOpen ? theme.accent : SlopTheme.faint)
                    .rotationEffect(.degrees(isOpen ? 180 : 0))
            }
        }
    }

    private var titleColor: Color {
        if day.isEmpty { return SlopTheme.faint }
        if day.isMissed { return SlopTheme.muted }
        return SlopTheme.ink
    }

    private var dateTile: some View {
        let dayNumber = String(Int(day.date.suffix(2)) ?? 0)
        let weekday = DateFormatting.weekdayAbbreviation(day.date).uppercased()
        return VStack(spacing: 0) {
            Text(weekday)
                .bodyFont(10, weight: .bold)
                .tracking(0.5)
                .foregroundStyle(day.isToday ? .white.opacity(0.9) : isOpen ? theme.accent : SlopTheme.muted)
            Text(dayNumber)
                .monoFont(14)
            Capsule()
                .fill(accentColor)
                .frame(width: 16, height: 2)
                .overlay(Capsule().strokeBorder(day.isToday ? .white.opacity(0.65) : .clear, lineWidth: 0.5))
                .padding(.top, 4)
        }
        .foregroundStyle(day.isToday ? .white : isOpen ? theme.accent : SlopTheme.ink)
        .frame(width: 40)
        .padding(.vertical, 4)
        .background(
            day.isToday ? theme.accentSolid : isOpen ? theme.softTint : .clear,
            in: .rect(cornerRadius: 8)
        )
        .accessibilityElement()
        .accessibilityLabel(DateFormatting.shortDay(day.date))
    }

    @ViewBuilder
    private var badges: some View {
        let workout = day.workout
        let hasNote = day.runs.contains { !($0.notes ?? []).isEmpty }
        let dayShoe = day.runs.compactMap { session.shoe(id: $0.shoeId) }.first
        if workout != nil || day.isMissed || day.isToday || !day.races.isEmpty || hasNote || dayShoe != nil {
            HStack(spacing: 6) {
                if let workout { TypePill(type: workout.workoutType) }
                if day.isMissed { Pill(text: String(localized: "Missed"), hue: .rose, strong: true) }
                if day.isToday {
                    Text("Today")
                        .bodyFont(10, weight: .bold)
                        .foregroundStyle(theme.accent)
                }
                if let workout, workout.hasSeparateStrength {
                    Pill(text: "", hue: workout.strengthCompleted == true ? .emerald : .violet, systemImage: "dumbbell.fill", strong: true)
                        .accessibilityLabel(workout.strengthCompleted == true ? "Strength done" : "Strength planned")
                }
                if !day.races.isEmpty {
                    Pill(text: String(localized: "Race"), hue: .fuchsia, systemImage: "flag.fill", strong: true)
                }
                if hasNote {
                    Pill(text: String(localized: "Note"), hue: .sky, systemImage: "note.text", strong: true)
                }
                if let dayShoe {
                    HStack(spacing: 4) {
                        ShoeThumbnailView(shoe: dayShoe, size: .xs)
                        Text(dayShoe.displayName)
                            .bodyFont(10, weight: .bold)
                            .foregroundStyle(SlopTheme.body)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 5)
                    .padding(.vertical, 2)
                    .background(theme.panel, in: .rect(cornerRadius: 6))
                    .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(SlopTheme.border))
                }
            }
        }
    }

    @ViewBuilder
    private var metrics: some View {
        if !day.runs.isEmpty {
            dotted([
                units.distance(meters: day.loggedDistanceMeters),
                UnitFormatter.compactDuration(seconds: day.loggedMovingSeconds),
                day.runs.count == 1 && day.runs[0].averageSpeedMps > 0 ? units.pace(speedMps: day.runs[0].averageSpeedMps) : nil,
            ])
            .monoFont(11, weight: .semibold)
            .foregroundStyle(Hue.emerald.strongText)
        } else if let workout = day.workout, workout.workoutType == .strength, let strength = workout.syncedStrength {
            dotted([strength.localStartTime(fallback: session.timeZone).map(DateFormatting.clockTime)] + strength.stats)
                .monoFont(11, weight: .semibold)
                .foregroundStyle(Hue.emerald.strongText)
                .lineLimit(1)
        } else if let workout = day.workout, workout.targetDurationMinutes > 0 || workout.targetDistanceKm > 0 {
            let time = !workout.isScheduleSettled
                ? workout.resolvedScheduledTime(defaults: session.settings?.defaultWorkoutTimes) : nil
            HStack(spacing: 0) {
                if let time {
                    Text(DateFormatting.clockTime(time))
                        .foregroundStyle(SlopTheme.secondary)
                        .fontWeight(.semibold)
                    if workout.targetDurationMinutes > 0 || workout.targetDistanceKm > 0 {
                        DotSeparator()
                    }
                }
                dotted([
                    workout.targetDurationMinutes > 0 ? "\(Int(workout.targetDurationMinutes)) min" : nil,
                    workout.targetDistanceKm > 0 ? "~\(units.distance(km: workout.targetDistanceKm))" : nil,
                    workout.isTreadmill ? String(localized: "Treadmill") : nil,
                ])
                .foregroundStyle(SlopTheme.muted)
            }
            .monoFont(11, weight: .medium)
            .lineLimit(1)
        }
    }

    private func dotted(_ parts: [String?]) -> some View {
        let values = parts.compactMap(\.self)
        return HStack(spacing: 0) {
            ForEach(Array(values.enumerated()), id: \.offset) { index, value in
                if index > 0 { DotSeparator() }
                Text(value)
            }
        }
        .lineLimit(1)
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

private struct DayRowButtonStyle: ButtonStyle {
    @Environment(\.slop) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(configuration.isPressed ? theme.panel.opacity(0.6) : .clear)
    }
}

// MARK: - Day detail

/// The expanded day (`DayDetailContent` in DayDetailPanel.tsx): races, the planned workout,
/// and every run logged that day.
struct DayDetailContent: View {
    let day: TrainingDay
    var onAddShoe: (() -> Void)?

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var editingNotes = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            ForEach(day.races) { race in
                raceBanner(race)
            }

            if let workout = day.workout {
                workoutSection(workout)
            }

            if !day.runs.isEmpty || day.workout?.syncedStrength != nil {
                runsSection
            }

            if day.workout == nil && day.runs.isEmpty && day.races.isEmpty {
                Text("Nothing planned — no runs logged on \(DateFormatting.weekdayMonthDay(day.date)).")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    .padding(.vertical, 8)
            }
        }
        .errorAlert($error)
    }

    // MARK: Race

    private func raceBanner(_ race: RaceEvent) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "flag.fill")
                .font(.system(size: 12))
                .foregroundStyle(Color(light: Hue.fuchsia.c600, dark: Hue.fuchsia.c400))
            Text(race.name).fontWeight(.bold)
            if race.distance != race.name {
                Text("· \(race.distance)")
                    .bodyFont(11, weight: .semibold)
                    .foregroundStyle(Color(light: Hue.fuchsia.c700, dark: Hue.fuchsia.c300))
            }
            Spacer(minLength: 4)
            if let goal = race.goalTime?.nonEmpty {
                Text("Goal: \(goal)")
                    .monoFont(11)
                    .foregroundStyle(Color(light: Hue.fuchsia.c800, dark: Hue.fuchsia.c300))
            }
        }
        .bodyFont(12)
        .foregroundStyle(Color(light: 0x4A044E, dark: 0xF5D0FE))
        .padding(.vertical, 8)
        .padding(.leading, 14)
        .padding(.trailing, 12)
        .background(Color(light: Hue.fuchsia.c50, dark: 0x4A044E, lightAlpha: 0.55, darkAlpha: 0.3))
        .overlay(alignment: .leading) { Rectangle().fill(Color(hex: Hue.fuchsia.c500)).frame(width: 2) }
    }

    // MARK: Workout

    @ViewBuilder
    private func workoutSection(_ workout: PlannedWorkout) -> some View {
        let showsNotes = workout.athleteNotes?.nonEmpty != nil || canAddNotes
        // Once the run or strength workout is in, its own start time is what matters.
        let showsSchedule = !workout.isScheduleSettled && workout.hasScheduledActivity
        // Rest days often have nothing above the notes, so nothing to space them from.
        let hasContentAboveNotes = hasSpecs(workout) || showsSchedule
            || (workout.workoutType.isManuallyCompletable && !workout.isStrengthLocked)
            || workout.details?.nonEmpty != nil

        VStack(alignment: .leading, spacing: 0) {
            if let comparedSession {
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
            } else if hasSpecs(workout) {
                specLine(workout)
            }

            if showsSchedule, let reportID = day.workoutReportID,
               let time = workout.resolvedScheduledTime(defaults: session.settings?.defaultWorkoutTimes) {
                ScheduledTimeRow(day: day, workout: workout, reportID: reportID, time: time, error: $error)
                    .padding(.top, 8)
            }

            // Strength Apple Health completed is shown under Logged Activity, with nothing to uncheck.
            if let reportID = day.workoutReportID, workout.workoutType.isManuallyCompletable, !workout.isStrengthLocked {
                completeButton(workout, reportID: reportID)
                    .padding(.top, 12)
            }

            if let details = workout.details?.nonEmpty {
                MarkdownView(details)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)
                    .padding(.top, 14)
            }

            if let strength = workout.normalizedStrengthAddon {
                strengthCallout(workout, content: strength)
                    .padding(.top, 16)
            }

            if showsNotes {
                notes(workout)
                    .padding(.top, hasContentAboveNotes ? 14 : 0)
            }

            if let rationale = workout.rationale?.nonEmpty {
                Text("\(Text("Coach's Note:").bold().italic(false).foregroundStyle(SlopTheme.secondary)) \(rationale)")
                    .italic()
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    .padding(.top, hasContentAboveNotes || showsNotes ? 12 : 0)
            }
        }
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
    }

    /// What the workout's runs add up to, to show next to its targets.
    private var comparedSession: SessionTotals? {
        guard let workout = day.workout, hasSpecs(workout) else { return nil }
        return day.sessionTotals
    }

    private func specLine(_ workout: PlannedWorkout) -> some View {
        let pace = workout.targetPaceDescription.flatMap(meaningful)
        let hr = workout.targetHrZone.flatMap(meaningful)
        return FlowLayout(spacing: 0, lineSpacing: 4) {
            if workout.targetDurationMinutes > 0 {
                Text("\(Int(workout.targetDurationMinutes)) min")
                    .monoFont(12)
                    .foregroundStyle(SlopTheme.ink)
            }
            if workout.targetDistanceKm > 0 {
                if workout.targetDurationMinutes > 0 { DotSeparator().monoFont(12) }
                Text("~\(units.distance(km: workout.targetDistanceKm))")
                    .monoFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.body)
            }
            if workout.isTreadmill {
                if workout.targetDurationMinutes > 0 { DotSeparator().monoFont(12) }
                Text("Treadmill")
                    .bodyFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.body)
            }
            if let pace {
                if workout.targetDurationMinutes > 0 || workout.targetDistanceKm > 0 { DotSeparator().monoFont(12) }
                Text(pace)
                    .monoFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.body)
            }
            if let hr {
                if workout.targetDurationMinutes > 0 || workout.targetDistanceKm > 0 || pace != nil {
                    DotSeparator().monoFont(12)
                }
                Text(hr)
                    .bodyFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.secondary)
            }
        }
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
        let fill: Color = done ? Hue.emerald.solidDark : isStrength ? Color(hex: Hue.violet.c600) : theme.accentSolid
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
            .bodyFont(12, weight: .bold)
        }
        .buttonStyle(AccentButtonStyle(fill: fill))
        .disabled(futureIncomplete)
        .sensoryFeedback(.success, trigger: done) { !$0 && $1 }
    }

    private func strengthCallout(_ workout: PlannedWorkout, content: String) -> some View {
        let showToggle = workout.hasSeparateStrength && day.workoutReportID != nil
        let done = showToggle && workout.strengthCompleted == true
        let hue: Hue = done ? .emerald : .violet
        return RuledCallout(color: done ? Hue.emerald.solid.opacity(0.7) : Color(hex: Hue.violet.c500).opacity(0.75)) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Strength & Stability", systemImage: "dumbbell.fill")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(11, weight: .bold)
                        .textCase(.uppercase)
                        .tracking(0.5)
                        .foregroundStyle(hue.text)
                    if let watchPlan = session.watch.plan(for: workout.id, kind: .strengthAddon) {
                        WatchBadge(plan: watchPlan)
                    }
                }
                Spacer(minLength: 8)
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
                            .bodyFont(11, weight: .bold)
                            .foregroundStyle(.white)
                            .padding(.horizontal, 10)
                            .frame(minHeight: 32)
                            .background(done ? Hue.emerald.solidDark : Color(hex: Hue.violet.c600), in: .rect(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                    .disabled(day.isFuture && !done)
                    .opacity(day.isFuture && !done ? 0.45 : 1)
                }
            }
            MarkdownView(content)
                .bodyFont(13)
                .foregroundStyle(SlopTheme.body)
                .opacity(done ? 0.65 : 1)
        }
    }

    /// A logged run takes its own notes, so the workout only offers one when there is no run.
    private var canAddNotes: Bool {
        day.workoutReportID != nil && !day.isFuture && day.runs.isEmpty
    }

    @ViewBuilder
    private func notes(_ workout: PlannedWorkout) -> some View {
        if let notes = workout.athleteNotes?.nonEmpty {
            RuledCallout(color: Color(light: Hue.stone.c300, dark: Hue.stone.c600)) {
                Text("\(Text("Your Notes:").bold().foregroundStyle(SlopTheme.ink)) \(notes)")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.body)
                if day.workoutReportID != nil {
                    Button("Edit notes") { editingNotes = true }
                        .buttonStyle(.plain)
                        .bodyFont(11, weight: .bold)
                        .foregroundStyle(theme.accent)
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
        VStack(alignment: .leading, spacing: 12) {
            if day.workout != nil { Hairline() }
            if day.workout != nil || day.runs.count > 1 {
                HStack {
                    EyebrowText(day.workout != nil ? String(localized: "Logged Activity") : String(localized: "Logged Runs"),
                                color: Hue.emerald.strongText)
                    Spacer()
                    if day.runs.count > 1 {
                        Text("Total: \(units.distance(meters: day.loggedDistanceMeters)) · \(UnitFormatter.compactDuration(seconds: day.loggedMovingSeconds))")
                            .monoFont(11, weight: .semibold)
                            .foregroundStyle(SlopTheme.muted)
                    }
                }
            }
            if let strength = day.workout?.syncedStrength {
                LoggedStrengthCard(strength: strength)
                if !day.runs.isEmpty { Hairline() }
            }
            let matchedIDs = Set((day.workout?.sessionRuns ?? []).map(\.runId))
            ForEach(Array(day.runs.enumerated()), id: \.element.id) { index, run in
                if index > 0 { Hairline() }
                LoggedRunCard(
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

/// `PlanVsActual` in PlanVsActual.tsx: the workout's targets next to what its matched run, or
/// several runs combined, recorded.
private struct PlanVsActualTable: View {
    let workout: PlannedWorkout
    let pace: String?
    let heartRate: String?
    let totals: SessionTotals
    let reportID: String?
    /// The workout's runs that are loaded.
    let runs: [StravaRun]

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    /// Nil until the server answers, or when it can't be reached or is too old to compare parts.
    @State private var parts: WorkoutComparisonResponse?
    /// Fits the longest recorded value ("10:09 /mi"), which leaves the rest of the row to the targets.
    @ScaledMetric(relativeTo: .caption) private var actualWidth: CGFloat = 76

    /// Asks again when the workout or its runs change.
    private struct Request: Equatable {
        let reportID: String?
        let workout: PlannedWorkout
        let runs: [StravaRun]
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
            Hairline()
            columns {
                Color.clear.frame(height: 0)
            } planned: {
                EyebrowText(String(localized: "Planned"))
            } actual: {
                EyebrowText(String(localized: "Actual"), color: Hue.emerald.strongText)
            }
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
            label().frame(width: 76, alignment: .leading)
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
                .bodyFont(11, weight: .bold)
                .foregroundStyle(SlopTheme.secondary)
                .symbolRenderingMode(.monochrome)
                .tint(theme.accent)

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
                Spacer(minLength: 0)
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

/// `LoggedRunDetailCard`: one synced run with its metrics, notes and splits.
struct LoggedRunCard: View {
    let run: StravaRun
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
            FlowLayout(spacing: 8, lineSpacing: 6) {
                CheckBadge()
                Text(run.name)
                    .displayFont(16)
                    .foregroundStyle(SlopTheme.ink)
                if isMatched { Pill(text: String(localized: "Matched to Plan"), hue: .emerald, strong: true) }
                if run.sportType != "Run" { Pill(text: run.sportType, hue: .stone) }
                if run.correction != nil { Pill(text: String(localized: "Corrected"), hue: .amber, systemImage: "pencil", strong: true) }
                if let count = run.notes?.count, count > 0 {
                    Pill(text: count == 1 ? String(localized: "Note") : String(localized: "\(count) Notes"), hue: .sky, systemImage: "note.text", strong: true)
                }
            }

            if !isComparedToPlan {
                metricsGrid
                    .padding(.top, 12)
            }

            telemetry
                .padding(.top, 10)

            RunShoeQuickPicker(run: run, collapsible: true, onAddShoe: onAddShoe)
                .padding(.top, 12)

            if let correction = run.correction {
                RuledCallout(color: Hue.amber.solid.opacity(0.8)) {
                    Label("Corrected Workout", systemImage: "pencil")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(11, weight: .bold)
                        .foregroundStyle(Hue.amber.text)
                    Text(correction.reason)
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.body)
                    if let orig = correction.original {
                        let origParts: [String] = ([
                            units.distance(meters: orig.distanceMeters),
                            UnitFormatter.compactDuration(seconds: orig.movingTimeSeconds),
                            units.pace(speedMps: orig.averageSpeedMps),
                            (orig.averageHeartrate ?? 0) > 0 ? "\(Int((orig.averageHeartrate ?? 0).rounded())) bpm" : nil,
                        ] as [String?]).compactMap(\.self)
                        Text("\(Text("Original:").bold()) \(origParts.joined(separator: " · "))")
                            .monoFont(11, weight: .medium)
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
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.secondary)
                    .padding(.top, 12)
            }

            notesSection
                .padding(.top, 12)

            RunBreakdownView(run: run)
                .padding(.top, 14)
        }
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

    private var metricsGrid: some View {
        let hasHR = (run.averageHeartrate ?? 0) > 0
        let cells: [(String, String)] = [
            (String(localized: "Distance"), units.distance(meters: run.distanceMeters)),
            (String(localized: "Moving Time"), UnitFormatter.compactDuration(seconds: run.movingTimeSeconds)),
            (String(localized: "Avg Pace"), units.pace(speedMps: run.averageSpeedMps)),
            hasHR
                ? (String(localized: "Avg HR"), "\(Int((run.averageHeartrate ?? 0).rounded())) bpm")
                : (String(localized: "Elevation"), "+\(units.elevation(meters: run.totalElevationGainMeters))"),
        ]
        return VStack(spacing: 0) {
            Hairline()
            Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 10) {
                ForEach(0..<2) { row in
                    GridRow {
                        ForEach(0..<2) { column in
                            let cell = cells[row * 2 + column]
                            VStack(alignment: .leading, spacing: 2) {
                                Text(cell.0.uppercased())
                                    .bodyFont(11, weight: .medium)
                                    .tracking(0.5)
                                    .foregroundStyle(SlopTheme.muted)
                                Text(cell.1)
                                    .monoFont(15)
                                    .foregroundStyle(SlopTheme.ink)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityElement(children: .combine)
                        }
                    }
                }
            }
            .padding(.vertical, 12)
            Hairline()
        }
    }

    @ViewBuilder
    private var telemetry: some View {
        let parts: [String] = [
            run.localTime(in: session.timeZone).map { String(localized: "Started \(DateFormatting.clockTime($0))") },
            isComparedToPlan || (run.averageHeartrate ?? 0) > 0 ? "+\(units.elevation(meters: run.totalElevationGainMeters))" : nil,
            (run.maxHeartrate ?? 0) > 0 ? "Max \(Int((run.maxHeartrate ?? 0).rounded())) bpm" : nil,
            (run.averageCadence ?? 0) > 0 ? "\(Int(((run.averageCadence ?? 0) * 2).rounded())) spm" : nil,
            (run.sufferScore ?? 0) > 0 ? "Effort \(Int(run.sufferScore ?? 0))" : nil,
            (run.perceivedExertion ?? 0) > 0 ? "RPE \(Int(run.perceivedExertion ?? 0))/10" : nil,
        ].compactMap(\.self)
        if !parts.isEmpty {
            FlowLayout(spacing: 14, lineSpacing: 4) {
                ForEach(parts, id: \.self) { Text($0) }
            }
            .monoFont(11, weight: .semibold)
            .foregroundStyle(SlopTheme.muted)
        }
    }

    private var notesSection: some View {
        let notes = run.notes ?? []
        return VStack(alignment: .leading, spacing: 6) {
            if !notes.isEmpty {
                RuledCallout(color: Color(hex: Hue.sky.c500).opacity(0.75)) {
                    Label(notes.count == 1 ? String(localized: "Run Note") : String(localized: "Run Notes (\(notes.count))"), systemImage: "note.text")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(11, weight: .bold)
                        .textCase(.uppercase)
                        .tracking(0.5)
                        .foregroundStyle(Hue.sky.text)
                    ForEach(Array(notes.enumerated()), id: \.element.id) { index, note in
                        if index > 0 { Hairline() }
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
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.ink)
                HStack(spacing: 4) {
                    if note.isFromCoach {
                        Text("Coach ·").fontWeight(.bold).foregroundStyle(Hue.sky.text)
                    }
                    Text(DateFormatting.monthDay(ofTimestamp: note.updatedAt, in: session.timeZone))
                }
                .bodyFont(10, weight: .semibold)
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
    let run: StravaRun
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

/// The Apple Health strength workout that completed the day's strength, shown like `LoggedRunCard`.
private struct LoggedStrengthCard: View {
    let strength: MatchedHealthStrength

    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FlowLayout(spacing: 8, lineSpacing: 6) {
                CheckBadge()
                Text(strength.activityLabel)
                    .displayFont(16)
                    .foregroundStyle(SlopTheme.ink)
                Pill(text: String(localized: "Matched to Plan"), hue: .emerald, strong: true)
            }

            metricsGrid
                .padding(.top, 12)

            let telemetry = [
                strength.localStartTime(fallback: session.timeZone).map { String(localized: "Started \(DateFormatting.clockTime($0))") },
                (strength.maxHeartrate ?? 0) > 0 ? String(localized: "Max \(Int((strength.maxHeartrate ?? 0).rounded())) bpm") : nil,
            ].compactMap(\.self)
            if !telemetry.isEmpty {
                FlowLayout(spacing: 14, lineSpacing: 4) {
                    ForEach(telemetry, id: \.self) { Text($0) }
                }
                .monoFont(11, weight: .semibold)
                .foregroundStyle(SlopTheme.muted)
                .padding(.top, 10)
            }
        }
    }

    private var metricsGrid: some View {
        let cells: [(String, String)] = [
            (String(localized: "Duration"), UnitFormatter.compactDuration(seconds: strength.durationSeconds)),
            (strength.activeEnergyKcal ?? 0) > 0
                ? (String(localized: "Active Energy"), "\(Int((strength.activeEnergyKcal ?? 0).rounded())) kcal") : nil,
            (strength.averageHeartrate ?? 0) > 0
                ? (String(localized: "Avg HR"), "\(Int((strength.averageHeartrate ?? 0).rounded())) bpm") : nil,
            (strength.effortScore ?? 0) > 0
                ? (String(localized: "Effort"), "\(Int((strength.effortScore ?? 0).rounded()))/10") : nil,
        ].compactMap(\.self)
        return VStack(spacing: 0) {
            Hairline()
            Grid(alignment: .leading, horizontalSpacing: 24, verticalSpacing: 10) {
                ForEach(0..<((cells.count + 1) / 2), id: \.self) { row in
                    GridRow {
                        ForEach(0..<2, id: \.self) { column in
                            let index = row * 2 + column
                            if index < cells.count {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(cells[index].0.uppercased())
                                        .bodyFont(11, weight: .medium)
                                        .tracking(0.5)
                                        .foregroundStyle(SlopTheme.muted)
                                    Text(cells[index].1)
                                        .monoFont(15)
                                        .foregroundStyle(SlopTheme.ink)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .accessibilityElement(children: .combine)
                            } else {
                                Color.clear.gridCellUnsizedAxes([.horizontal, .vertical])
                            }
                        }
                    }
                }
            }
            .padding(.vertical, 12)
            Hairline()
        }
    }
}
