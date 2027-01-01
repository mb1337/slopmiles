import SwiftUI
import WorkoutKit

/// A planned workout's text, or that of the strength added to one, with what can be done about it in
/// the workout's color. The main action leads, with the rest in a menu beside it. Without a main
/// action, the likeliest of the rest is a small button after the text.
struct WorkoutActions<Content: View>: View {
    let day: TrainingDay
    let workout: PlannedWorkout
    /// For the strength added to a run, cross-training or rest day, rather than the day's own workout.
    var isAddedStrength = false
    @Binding var error: ErrorMessage?
    @ViewBuilder let content: Content

    @Environment(AppSession.self) private var session
    @Environment(\.isSplit) private var isSplit
    @State private var isChangingTime = false
    @State private var isPreviewing = false
    @State private var isEditing = false
    @State private var isMoving = false
    @State private var isAddingStrength = false
    @State private var isAddingSecondRun = false
    @State private var confirmsRemoval = false

    private var isStrength: Bool { isAddedStrength || workout.workoutType == .strength }
    private var isSecondRun: Bool { day.workout?.second?.id == workout.id }
    private var mainPart: WorkoutPart { isAddedStrength ? .strength : .main }
    private var isSkipped: Bool { workout.isSkipped(mainPart) }
    private var isDone: Bool { (isAddedStrength ? workout.strengthCompleted : workout.completed) == true }

    /// Strength that Apple Health or Garmin recorded is checked off by what was recorded, and so are runs
    /// where any arrive.
    private var canCheckOff: Bool {
        day.workoutReportID != nil && (isAddedStrength || canCompleteByHand)
            && !(isStrength && workout.isStrengthLocked) && (isDone || !day.isFuture)
    }

    /// Mirrors `canManuallyCompleteWorkout` in shared/workoutUtils.ts.
    private var canCompleteByHand: Bool {
        guard workout.workoutType.isRun else { return workout.workoutType.isManuallyCompletable }
        return !session.receivesRuns || (workout.completed == true && workout.completionSource == "manual")
    }

    /// The athlete can change what's planned until it's done.
    private var canEditPlan: Bool {
        session.canEditPlan && day.workoutReportID != nil && !day.isPast && !isDone && workout.strengthCompleted != true
    }

    /// The time, while it still matters. A rest day has no workout of its own, so its strength has the time.
    private var time: String? {
        guard day.workoutReportID != nil, !day.isPast, !isDone, !isSkipped, !workout.isScheduleSettled,
              isAddedStrength == (workout.workoutType == .rest) else { return nil }
        return workout.resolvedScheduledTime(defaults: session.settings?.defaultWorkoutTimes)
    }

    private var defaultTime: String? {
        isSecondRun ? PlannedWorkout.secondRunTime(after: day.workout?.scheduledTime)
            : workout.defaultScheduledTime(defaults: session.settings?.defaultWorkoutTimes)
    }

    private var startPlan: WatchPlan? {
        guard day.date == session.today, !isSkipped, hasRaceLeft || (!isDone && (isAddedStrength || !workout.isScheduleSettled)) else { return nil }
        return WatchStartButton.plan(for: workout, isStrength: isStrength)
    }

    /// The warm-up already completes a race day, with the race still to come.
    private var hasRaceLeft: Bool {
        !isAddedStrength && workout.matchedRun != nil && WatchLink.nextRacePart(of: workout, units: session.units.units) != nil
    }

    /// The steps in Apple's Workout app on the watch.
    private var previewPlan: WorkoutPlan? {
        guard !isDone, !isSkipped, isAddedStrength || !workout.isScheduleSettled else { return nil }
        return session.watch.plan(for: workout.id, kind: isAddedStrength ? .strengthAddon : .primary)
    }

    private var hue: Hue { isStrength ? .violet : workout.workoutType.hue }

    /// A second run or strength added to a workout waits for its turn, so only what's next has a solid button.
    private var isNext: Bool {
        if !isAddedStrength {
            return day.workoutsInOrder.first { $0.completed != true && !$0.isSkipped(.main) }.map { $0.id == workout.id } ?? true
        }
        return workout.workoutType == .rest || workout.completed == true || !day.runs.isEmpty
    }

    private enum Action: Hashable {
        case skip(WorkoutPart), undoSkip(WorkoutPart)
        case preview, changeTime, resetTime(String), markComplete, markNotComplete, edit, move, addStrength, addSecondRun, remove
    }

    private func actions(previewPlan: WorkoutPlan?) -> [Action] {
        let parts = day.workoutReportID == nil ? [] : workout.skippableParts.filter { ($0 == .strength) == isAddedStrength }
        // First, so it's the button that shows.
        var actions: [Action] = parts.filter(workout.isSkipped).map(Action.undoSkip)
        if let time {
            actions.append(.changeTime)
            if workout.scheduledTimeCustomized == true, let defaultTime, defaultTime != time {
                actions.append(.resetTime(defaultTime))
            }
        }
        if previewPlan != nil { actions.append(.preview) }
        if canCheckOff { actions.append(isDone ? .markNotComplete : .markComplete) }
        actions += parts.filter(workout.canSkip).map(Action.skip)
        if canEditPlan {
            if (isAddedStrength ? workout.strengthTemplate : workout.template) != nil { actions.append(.edit) }
            if !isAddedStrength, !isSecondRun, workout.workoutType != .rest {
                if !day.isPlanDone { actions.append(.move) }
                if workout.workoutType != .strength, workout.normalizedStrengthAddon == nil { actions.append(.addStrength) }
            }
            if isAddedStrength || workout.workoutType != .rest { actions.append(.remove) }
        }
        // Also once the first is done.
        if session.canEditPlan, day.workoutReportID != nil, !day.isPast, !isAddedStrength, !isSecondRun,
           workout.canHaveSecondRun, workout.second == nil {
            actions.insert(.addSecondRun, at: actions.last == .remove ? actions.count - 1 : actions.count)
        }
        return actions
    }

    var body: some View {
        let startPlan = startPlan
        let previewPlan = previewPlan
        let actions = actions(previewPlan: previewPlan)
        let showsDone = isDone && canCheckOff
        // Strength is usually recorded, so checking it off by hand isn't its main action.
        let showsMarkComplete = !isDone && !isSkipped && !isStrength && canCheckOff
        let hasMain = startPlan != nil || showsDone || showsMarkComplete
        let rest = actions.filter { !(showsMarkComplete && $0 == .markComplete) }

        VStack(alignment: .leading, spacing: 16) {
            if hasMain {
                HStack(spacing: 8) {
                    if let startPlan {
                        WatchStartButton(plan: startPlan, hue: hue, isSolid: isNext)
                    } else if showsDone {
                        Label("Completed", systemImage: "checkmark.circle.fill")
                            .labelStyle(WorkoutButtonLabelStyle())
                            .bodyFont(16, weight: .bold)
                            .foregroundStyle(Hue.emerald.strongText)
                            .frame(maxWidth: isSplit ? nil : .infinity, minHeight: 50, alignment: .leading)
                            .accessibilityRemoveTraits(.isSelected)
                    } else {
                        Button { setDone(true) } label: { Label("Mark Complete", systemImage: "checkmark") }
                            .buttonStyle(WorkoutButtonStyle(hue: hue, isFullWidth: !isSplit))
                    }
                    if !rest.isEmpty { menu(rest, style: WorkoutButtonStyle(hue: showsDone ? .stone : hue, isSolid: false)) }
                }
            }
            if isSkipped {
                Label("Skipped", systemImage: "forward.end.fill")
                    .labelStyle(WorkoutButtonLabelStyle())
                    .bodyFont(16, weight: .bold)
                    .foregroundStyle(SlopTheme.muted)
            }
            content
            if !hasMain, let first = rest.first {
                let style = WorkoutButtonStyle(hue: hue, isSolid: false, isSmall: true)
                HStack(spacing: 8) {
                    button(for: first).buttonStyle(style)
                    if rest.count > 1 { menu(Array(rest.dropFirst()), style: style) }
                }
            }
        }
        .sensoryFeedback(.success, trigger: isDone) { !$0 && $1 }
        .holdsTrainingDay(isChangingTime)
        .sheet(isPresented: $isChangingTime) {
            WorkoutTimeSheet(time: time ?? "07:00") { try await setTime(.set($0)) }
        }
        .sheet(isPresented: $isEditing) {
            EditPlannedWorkoutSheet(date: day.date, workout: workout, isAddedStrength: isAddedStrength, isSecondRun: isSecondRun)
        }
        .sheet(isPresented: $isMoving) { MoveWorkoutSheet(day: day) }
        .sheet(isPresented: $isAddingStrength) { PickWorkoutSheet(date: day.date, isStrength: true) }
        .sheet(isPresented: $isAddingSecondRun) { PickWorkoutSheet(date: day.date, isSecondRun: true) }
        .confirmationDialog(
            "Remove “\(isAddedStrength ? workout.normalizedStrengthAddon ?? "" : workout.title)” from \(DateFormatting.weekdayMonthDay(day.date))?",
            isPresented: $confirmsRemoval, titleVisibility: .visible
        ) {
            Button("Remove", role: .destructive) { remove() }
        }
        .background {
            if let previewPlan { Color.clear.workoutPreview(previewPlan, isPresented: $isPreviewing) }
        }
    }

    private func menu(_ actions: [Action], style: WorkoutButtonStyle) -> some View {
        Menu {
            ForEach(actions, id: \.self) { button(for: $0) }
        } label: {
            Image(systemName: "ellipsis").frame(width: 18)
        }
        .menuStyle(.button)
        .buttonStyle(style)
        .accessibilityLabel(isStrength ? "Strength options" : "Workout options")
    }

    @ViewBuilder
    private func button(for action: Action) -> some View {
        switch action {
        case .preview: Button("Preview Watch Steps", systemImage: "applewatch") { isPreviewing = true }
        case .changeTime: Button("Change Time", systemImage: "clock") { isChangingTime = true }
        case .resetTime(let time):
            Button("Reset to \(DateFormatting.clockTime(time))", systemImage: "arrow.counterclockwise") {
                Task { await $error.capture("Couldn't change the time") { try await setTime(.reset) } }
            }
        case .skip(let part): Button("Skip \(name(of: part))", systemImage: "forward.end") { setSkipped(part, true) }
        case .undoSkip(let part): Button("Undo Skip \(name(of: part))", systemImage: "arrow.uturn.backward") { setSkipped(part, false) }
        // VoiceOver reads a menu item with a checkmark symbol as selected.
        case .markComplete: Button("Mark Complete", systemImage: "flag.checkered") { setDone(true) }
        case .markNotComplete: Button("Mark Not Complete", systemImage: "arrow.uturn.backward") { setDone(false) }
        case .edit: Button("Edit", systemImage: "pencil") { isEditing = true }
        case .move: Button("Move", systemImage: "calendar") { isMoving = true }
        case .addStrength: Button("Add Strength", systemImage: "dumbbell") { isAddingStrength = true }
        case .addSecondRun: Button("Add Second Run", systemImage: "plus") { isAddingSecondRun = true }
        case .remove: Button("Remove", systemImage: "trash", role: .destructive) { confirmsRemoval = true }
        }
    }

    private func remove() {
        Task {
            await $error.capture("Couldn't remove the workout") {
                try await session.changePlan([
                    isSecondRun ? PlanDayChange(date: day.date, secondRun: .remove)
                        : isAddedStrength ? PlanDayChange(date: day.date, strength: .remove) : PlanDayChange(date: day.date, workout: .remove),
                ])
            }
        }
    }

    /// A race day's warm-up and cooldown are recorded apart from the race, so each can be skipped.
    private func name(of part: WorkoutPart) -> String {
        switch part {
        case .warmup: String(localized: "Warm-up")
        case .cooldown: String(localized: "Cooldown")
        case .strength: String(localized: "Strength")
        case .main:
            isStrength ? String(localized: "Strength")
                : workout.skippableParts.contains { $0 == .warmup || $0 == .cooldown } ? String(localized: "Race")
                : String(localized: "Workout")
        }
    }

    private func setSkipped(_ part: WorkoutPart, _ isSkipped: Bool) {
        guard let reportID = day.workoutReportID else { return }
        Task {
            await $error.capture("Couldn't update workout") {
                try await session.updateWorkout(workout, in: reportID, patch: .init(skip: [part: isSkipped]))
            }
        }
    }

    private func setDone(_ done: Bool) {
        guard let reportID = day.workoutReportID else { return }
        Task {
            await $error.capture("Couldn't update workout") {
                try await session.updateWorkout(
                    workout, in: reportID,
                    patch: isAddedStrength ? .init(strengthCompleted: done) : .init(completed: done)
                )
            }
        }
    }

    private func setTime(_ change: APIClient.WorkoutPatch.TimeChange) async throws {
        guard let reportID = day.workoutReportID else { return }
        try await session.updateWorkout(workout, in: reportID, patch: .init(scheduledTime: change))
    }
}

/// A button in its workout's color: solid for what to do next, and a pale tint for the rest.
struct WorkoutButtonStyle: ButtonStyle {
    let hue: Hue
    var isSolid = true
    var isFullWidth = false
    var isSmall = false
    @Environment(\.isEnabled) private var isEnabled

    /// Dark enough for white text in every hue.
    private var solid: Color { Color(hex: hue == .violet ? hue.c600 : hue.c700) }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .labelStyle(WorkoutButtonLabelStyle())
            .bodyFont(isSmall ? 14 : 16, weight: .bold)
            .foregroundStyle(isSolid ? .white : hue.text)
            .padding(.horizontal, isSmall ? 13 : 16)
            .frame(maxWidth: isFullWidth ? .infinity : nil, minHeight: isSmall ? 38 : 50)
            .background(isSolid ? solid : hue.pillBackground, in: .rect(cornerRadius: isSmall ? 11 : 14, style: .continuous))
            .pointerHighlight(cornerRadius: isSmall ? 11 : 14)
            // A small button still takes taps 44 points tall.
            .contentShape(.rect.inset(by: isSmall ? -3 : 0))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

private struct WorkoutButtonLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 8) {
            configuration.icon
            configuration.title
        }
    }
}

/// Half sheet for the time a workout is planned at.
private struct WorkoutTimeSheet: View {
    let save: (String) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var date: Date
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    init(time: String, save: @escaping (String) async throws -> Void) {
        self.save = save
        _date = State(initialValue: DefaultWorkoutTimesSection.date(from: time))
    }

    var body: some View {
        NavigationStack {
            DatePicker("Workout time", selection: $date, displayedComponents: .hourAndMinute)
                .datePickerStyle(.wheel)
                .labelsHidden()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .slopScreenBackground()
                .navigationTitle("Change Time")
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
                                await $error.capture("Couldn't change the time") {
                                    try await save(DefaultWorkoutTimesSection.hhmm(from: date))
                                    dismiss()
                                }
                            }
                        }
                        .disabled(isSaving)
                    }
                }
                .errorAlert($error)
        }
        .presentationDetents([.height(320)])
    }
}
