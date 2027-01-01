import SwiftUI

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
    /// The same on every row, so the bars beside it keep one scale. Fits "120 min".
    @ScaledMetric(relativeTo: .body) private var amountWidth: CGFloat = 82

    var body: some View {
        let minutes = day.minutes
        Button(action: onSelect) {
            HStack(spacing: 14) {
                date
                VStack(alignment: .leading, spacing: 3) {
                    title
                    if typeSize.isAccessibilitySize { amount(minutes) }
                    meta
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    PlanBar(planned: minutes.planned, done: minutes.done, scale: scaleMinutes, color: barColor)
                        .padding(.top, 3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                // At accessibility text sizes there's no room beside the title.
                if !typeSize.isAccessibilitySize {
                    amount(minutes).frame(width: amountWidth, alignment: .trailing)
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
        let workouts = day.workouts
        let isCrossedOff = !workouts.isEmpty && workouts.allSatisfy(\.isCrossedOff)
        let isSkipped = !workouts.isEmpty && workouts.allSatisfy { $0.isSkipped(.main) }
        let isDone = !workouts.isEmpty ? workouts.allSatisfy { $0.completed == true } : (!day.runs.isEmpty || !day.adHocStrength.isEmpty)
        return HStack(spacing: 6) {
            Text(day.primaryTitle)
                .bodyFont(15, weight: day.isEmpty ? .regular : .bold)
                .foregroundStyle(day.isEmpty || day.isMissed || isCrossedOff || isSkipped ? SlopTheme.muted : SlopTheme.ink)
                .strikethrough(isCrossedOff)
                .lineLimit(isSelected && !isSplit || typeSize.isAccessibilitySize ? nil : 1)
                .multilineTextAlignment(.leading)
            if isDone {
                Image(systemName: "checkmark")
                    .font(.system(size: 12, weight: .heavy))
                    .foregroundStyle(Color(light: Hue.emerald.c600, dark: Hue.emerald.c400))
                    .accessibilityLabel("Done")
                    // The symbol reads as selected otherwise.
                    .accessibilityRemoveTraits(.isSelected)
            }
        }
    }

    /// The time, done or planned, as tall as the row, with the distance under it.
    private func amount(_ minutes: (planned: Double, done: Double)) -> some View {
        let shown = Int(minutes.done > 0 ? minutes.done : minutes.planned)
        return VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 0) {
            if shown > 0 || !day.runs.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(verbatim: "\(shown)")
                        .monoFont(typeSize.isAccessibilitySize ? 20 : 28)
                        .foregroundStyle(minutes.done > 0 ? SlopTheme.ink : SlopTheme.secondary)
                        .accessibilityLabel("\(shown) min")
                    Text("min")
                        .bodyFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                        .accessibilityHidden(true)
                }
            }
            if let distance {
                Text(distance)
                    .monoFont(14, weight: .semibold)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(typeSize.isAccessibilitySize ? 1 : 0.7)
    }

    private var distance: String? {
        if !day.runs.isEmpty { return units.distance(meters: day.loggedDistanceMeters) }
        let planned = day.workouts.reduce(0) { $0 + $1.targetDistanceKm }
        return planned > 0 ? "~\(units.distance(km: planned))" : nil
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
        let skipped = day.workouts.count { $0.isSkipped(.main) }, done = day.workouts.count { $0.completed == true }
        if skipped > 0 {
            parts.append(skipped == day.workouts.count ? Text("Skipped").bold() : Text("1 skipped"))
        } else if done == 1, day.workouts.count == 2 {
            parts.append(Text("1 of 2 done"))
        }
        if let type = workout?.workoutType {
            parts.append(Text(type.label).fontWeight(.semibold).foregroundStyle(type.hue.text))
        }
        if let workout, !hasRuns, !day.isMissed, !workout.isScheduleSettled, !day.workouts.allSatisfy(\.isSettled),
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

/// A workout's steps, one to a line.
private struct PlannedSteps: View {
    let lines: [String]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(lines.enumerated()), id: \.offset) { Text($1) }
        }
        .bodyFont(14)
        .foregroundStyle(SlopTheme.body)
    }
}

/// The open day (`DayDetailContent` in DayDetailPanel.tsx): races, the planned workout, and every
/// run logged that day.
struct DayDetailContent: View {
    let day: TrainingDay
    var onAddShoe: (() -> Void)?

    @Environment(AppSession.self) private var session
    @Environment(\.isSplit) private var isSplit
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var isAddingWorkout = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            ForEach(day.races) { race in
                raceLine(race)
            }

            let workouts = day.workoutsInOrder
            ForEach(workouts) { workout in
                if workout.id != workouts.first?.id { Hairline() }
                PlannedWorkoutSection(day: day, workout: workout, title: workouts.count > 1 ? workout.title : nil, error: $error)
            }

            if !day.runs.isEmpty || day.workout?.syncedStrength != nil || !day.adHocStrength.isEmpty {
                runsSection
            }

            if day.isEmpty {
                Text(day.isPast ? "No run was planned or logged." : "Nothing is planned for this day yet.")
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.muted)
            }

            if session.canEditPlan, !day.isPast, !day.isPlanDone, day.workout == nil || day.workout?.workoutType == .rest {
                Button("Add a Workout", systemImage: "plus") { isAddingWorkout = true }
                    .buttonStyle(WorkoutButtonStyle(hue: .stone, isSolid: false, isSmall: true))
            }
        }
        .sheet(isPresented: $isAddingWorkout) { PickWorkoutSheet(date: day.date) }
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

    // MARK: Runs

    private var runsSection: some View {
        VStack(alignment: .leading, spacing: 28) {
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
            ForEach(day.adHocStrength) { LoggedStrengthView(strength: $0.strength, title: $0.title) }
            ForEach(day.runs) { run in
                let planned = day.workouts.first { $0.sessionRuns.contains { $0.runId == run.id } }
                if planned == nil, let workout = PlannedWorkout(adHoc: run, date: day.date), workout.hasSpecs {
                    adHocRun(run, workout: workout)
                } else {
                    LoggedRunView(
                        run: run,
                        isMatched: planned != nil,
                        isComparedToPlan: planned.map { $0.hasSpecs && $0.sessionRuns.count == 1 } ?? false,
                        isTreadmill: run.isTreadmillRun(workout: planned),
                        onAddShoe: onAddShoe
                    )
                }
            }
        }
    }

    /// A run started as a workout of its own, next to that workout's targets.
    private func adHocRun(_ run: SyncedRun, workout: PlannedWorkout) -> some View {
        LoggedRunView(
            run: run, isMatched: false, isTreadmill: run.isTreadmillRun(workout: workout), onAddShoe: onAddShoe,
            targets: AnyView(PlanVsActualTable(
                workout: workout,
                pace: workout.targetPaceDescription.flatMap(\.meaningful),
                heartRate: workout.targetHrZone.flatMap(\.meaningful),
                totals: SessionTotals(workout.sessionRuns),
                reportID: nil,
                runs: [run]
            ).id(workout.id))
        )
    }
}

/// One planned workout of a day, next to what was run for it.
private struct PlannedWorkoutSection: View {
    let day: TrainingDay
    let workout: PlannedWorkout
    /// Names the workout on a day with two.
    let title: String?
    @Binding var error: ErrorMessage?

    @Environment(AppSession.self) private var session
    @Environment(\.isSplit) private var isSplit
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var editingNotes = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if let title { heading(title) }
            if let comparedSession {
                VStack(alignment: .leading, spacing: 0) {
                    PlanVsActualTable(
                        workout: workout,
                        pace: workout.targetPaceDescription.flatMap(\.meaningful),
                        heartRate: workout.targetHrZone.flatMap(\.meaningful),
                        totals: comparedSession,
                        reportID: day.workoutReportID,
                        runs: day.runs(of: workout)
                    )
                    .id(workout.id)
                    if session.hasCoach, let reportID = day.workoutReportID {
                        WorkoutEffortLine(
                            reportID: reportID,
                            workout: workout,
                            runs: day.runs(of: workout)
                        )
                        .id(workout.id)
                    }
                }
            } else if case let targets = targets(workout), !targets.isEmpty {
                Figures(items: targets)
            }

            WorkoutActions(
                day: day, workout: workout,
                addNotes: addsNotesFromMenu && workout.athleteNotes?.nonEmpty == nil ? { editingNotes = true } : nil,
                error: $error
            ) {
                if let details = workout.details?.nonEmpty {
                    MarkdownView(details)
                        .bodyFont(14)
                        .foregroundStyle(SlopTheme.body)
                } else if comparedSession == nil, workout.structure != nil || workout.workoutType == .strength, let template = workout.template {
                    // The coach describes its workouts. The athlete's own are their steps.
                    PlannedSteps(lines: template.lines(units: units.units))
                }
                if let rationale = workout.rationale?.nonEmpty {
                    Text("\(Text("Coach's Note:").bold().foregroundStyle(SlopTheme.secondary)) \(rationale)")
                        .bodyFont(14)
                        .foregroundStyle(SlopTheme.muted)
                }
            }

            if let strength = workout.normalizedStrengthAddon {
                strengthSection(workout, content: strength)
            }

            if workout.athleteNotes?.nonEmpty != nil || (canAddNotes && !addsNotesFromMenu) {
                notes(workout)
            }
        }
        .holdsTrainingDay(editingNotes)
        .sheet(isPresented: $editingNotes) {
            if let reportID = day.workoutReportID {
                TextEditorSheet(
                    title: String(localized: "Your Notes"),
                    initialText: workout.athleteNotes ?? "",
                    prompt: session.hasCoach ? String(localized: "How did it go? Anything your coach should know?") : String(localized: "How did it go?")
                ) { text in
                    try await session.updateWorkout(workout, in: reportID, patch: .init(athleteNotes: text))
                }
            }
        }
    }

    /// What the workout's runs add up to, to show next to its targets.
    private var comparedSession: SessionTotals? {
        workout.hasSpecs ? day.sessionTotals(of: workout) : nil
    }

    /// Under its row, a day leaves out the duration and distance, which the row shows.
    private func targets(_ workout: PlannedWorkout) -> [Figure] {
        var figures: [Figure] = []
        if isSplit || title != nil, workout.targetDurationMinutes > 0 {
            figures.append(Figure(String(localized: "Duration"), "\(Int(workout.targetDurationMinutes)) min"))
        }
        if isSplit || title != nil, workout.targetDistanceKm > 0 {
            figures.append(Figure(String(localized: "Distance"), "~\(units.distance(km: workout.targetDistanceKm))"))
        }
        if let pace = workout.targetPaceDescription.flatMap(\.meaningful) {
            figures.append(Figure(workout.isTreadmill ? String(localized: "Treadmill pace") : String(localized: "Pace"), pace))
        }
        if let heartRate = workout.targetHrZone.flatMap(\.meaningful) {
            figures.append(Figure(String(localized: "Heart rate"), heartRate))
        }
        if let place = workout.placeLabel {
            let course = workout.course.map { " (\($0.summary(units: units.units)))" } ?? ""
            figures.append(Figure(String(localized: "Where"), place + course))
        }
        return figures
    }

    private func strengthSection(_ workout: PlannedWorkout, content: String) -> some View {
        let done = workout.hasSeparateStrength && workout.strengthCompleted == true
        return VStack(alignment: .leading, spacing: 14) {
            Hairline().padding(.bottom, 6)
            Label {
                Text("Strength & Stability").foregroundStyle(SlopTheme.ink)
            } icon: {
                Image(systemName: "dumbbell.fill").foregroundStyle(Hue.violet.strongText)
            }
            .labelStyle(TightLabelStyle())
            .displayFont(18)
            .accessibilityAddTraits(.isHeader)
            let text = VStack(alignment: .leading, spacing: 8) {
                MarkdownView(content)
                    .bodyFont(14)
                    .foregroundStyle(done ? SlopTheme.muted : SlopTheme.body)
                // Only a name, when the athlete added it.
                if workout.strengthStructure != nil, !content.contains("\n"), content.count <= WorkoutTemplate.Limits.title,
                   let template = workout.strengthTemplate {
                    PlannedSteps(lines: template.lines(units: units.units))
                }
            }
            if workout.hasSeparateStrength {
                WorkoutActions(day: day, workout: workout, isAddedStrength: true, error: $error) { text }
            } else {
                text
            }
        }
    }

    /// A logged run takes its own notes, so the workout only offers one when there is no run.
    private var canAddNotes: Bool {
        day.workoutReportID != nil && !day.isFuture
            && (title == nil ? day.runs.isEmpty : workout.sessionRuns.isEmpty)
    }

    /// Until there's something to say about the workout, adding notes waits in its menu.
    private var addsNotesFromMenu: Bool {
        canAddNotes && !day.isPast && workout.completed != true && workout.strengthCompleted != true
            && !workout.isSkipped(.main) && !workout.isSkipped(.strength)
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
        } else if canAddNotes, !addsNotesFromMenu {
            Button {
                editingNotes = true
            } label: {
                Label(session.hasCoach ? "Add notes for your coach" : "Add notes", systemImage: "square.and.pencil")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: theme.accent))
            .padding(.leading, -10)
        }
    }

    private func heading(_ title: String) -> some View {
        let time = workout.resolvedScheduledTime(defaults: session.settings?.defaultWorkoutTimes).map(DateFormatting.clockTime)
        return VStack(alignment: .leading, spacing: 2) {
            Text(title).displayFont(18).foregroundStyle(SlopTheme.ink)
            Text([workout.workoutType.label, time].compactMap(\.self).joined(separator: " · "))
                .bodyFont(13, weight: .bold)
                .foregroundStyle(workout.workoutType.hue.text)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }
}

private extension PlannedWorkout {
    var hasSpecs: Bool {
        targetDurationMinutes > 0 || targetDistanceKm > 0 || targetPaceDescription?.meaningful != nil
            || targetHrZone?.meaningful != nil || placeLabel != nil
    }
}

private extension String {
    /// `isMeaningfulMetricLabel`: hides "N/A", "—" and friends.
    var meaningful: String? {
        guard let trimmed = nonEmpty else { return nil }
        return ["n/a", "na", "-", "—", "none", "null"].contains(trimmed.lowercased()) ? nil : trimmed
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
    /// Nil for a workout started by itself, which is compared by its run.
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

    private var hasPaceTarget: Bool {
        if pace != nil { return true }
        return workout.structure?.blocks.contains { block in
            block.steps.contains { $0.purpose != "recovery" && ($0.minSpeedMps != nil || $0.maxSpeedMps != nil) }
        } ?? false
    }

    private var partsNote: String? {
        guard workout.structure != nil, let parts else { return nil }
        guard let comparison = parts.comparison else {
            return runs.onTreadmill(for: workout) || !hasPaceTarget
                ? String(localized: "The planned parts couldn't be told apart in this run, so they aren't compared.")
                : String(localized: "The planned parts couldn't be told apart in this run, so pace isn't compared.")
        }
        return comparison.estimated ? String(localized: "Some parts were worked out from changes in your pace.") : nil
    }

    private func loadParts() async {
        guard workout.structure != nil else { return }
        let adHocRunID = runs.first { $0.adHocWorkout != nil }?.id
        let latest: WorkoutComparisonResponse?
        if let reportID {
            latest = try? await session.call { try await $0.workoutComparison(reportID: reportID, workoutID: workout.id) }
        } else if let adHocRunID {
            latest = try? await session.call { try await $0.workoutComparison(runID: adHocRunID) }
        } else {
            return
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

// MARK: - Logged run

/// `LoggedRun`: one synced run with its metrics, notes and splits.
struct LoggedRunView: View {
    let run: SyncedRun
    let isMatched: Bool
    /// This run alone is next to the plan's targets, so its main metrics are left out here.
    var isComparedToPlan = false
    var isTreadmill = false
    var onAddShoe: (() -> Void)?
    /// What it was started as, next to what was run, in place of its main metrics.
    var targets: AnyView?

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

            if let targets {
                targets.padding(.top, 10)
            } else if !isComparedToPlan {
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

            StravaUploadLine(workoutID: run.id)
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
                prompt: session.hasCoach
                    ? String(localized: "Tell your coach how this run felt, or why it was cut short.")
                    : String(localized: "How this run felt, or why it was cut short.")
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
                        .confirmButtonStyle()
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
                    .confirmButtonStyle()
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

/// An Apple Health strength workout, shown like `LoggedRunView`: the one that completed the day's strength,
/// or with a title one that was started by itself.
private struct LoggedStrengthView: View {
    let strength: MatchedHealthStrength
    var title: String?

    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            FlowLayout(spacing: 12, lineSpacing: 4) {
                Text(title ?? strength.activityLabel)
                    .displayFont(18)
                    .foregroundStyle(SlopTheme.ink)
                    .accessibilityAddTraits(.isHeader)
                if title == nil { MatchedToPlan() }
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

            StravaUploadLine(workoutID: strength.workoutId)
                .padding(.top, 8)
        }
    }
}
