import CoreTransferable
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Choosing a day

/// The days that can be planned now, with what's on them.
struct PlanDayList: View {
    /// The day it's about, which can't be picked.
    var excluded: String?
    /// For a run, which can follow one that's done.
    var allowsSecondRun = false
    var onPick: (TrainingDay) -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    /// Two weeks from today, including days whose week hasn't been planned yet.
    private var days: [TrainingDay] {
        let existing = Dictionary(
            session.trainingWeeks.flatMap(\.days).map { ($0.date, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        return (0..<14).map { offset in
            let date = TrainingWeekBuilder.addDays(session.today, offset)
            if let day = existing[date] { return day }
            return TrainingDay(
                date: date,
                weekday: TrainingWeekBuilder.weekday(of: date),
                isToday: date == session.today,
                isPast: date < session.today,
                isFuture: date > session.today,
                workout: nil,
                workoutReportID: nil,
                runs: [],
                races: []
            )
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ForEach(days) { day in
                if day.id != days.first?.id { Hairline() }
                let isOff = day.date == excluded || (day.isPlanDone && !(allowsSecondRun && day.canAddSecondRun))
                Button { onPick(day) } label: {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(DateFormatting.weekdayMonthDay(day.date)).bodyFont(15, weight: .bold).foregroundStyle(SlopTheme.ink)
                            Text(caption(day)).bodyFont(12).foregroundStyle(SlopTheme.muted).multilineTextAlignment(.leading)
                        }
                        Spacer(minLength: 0)
                        if day.isToday { Text("Today").bodyFont(12, weight: .bold).foregroundStyle(theme.accent) }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .contentShape(.rect)
                    .opacity(isOff ? 0.45 : 1)
                }
                .buttonStyle(.plain)
                .disabled(isOff)
            }
        }
        .slopOutlined()
    }

    private func caption(_ day: TrainingDay) -> String {
        guard let workout = day.plannedWorkout else { return String(localized: "Nothing planned") }
        let title = workout.workoutType == .rest ? workout.normalizedStrengthAddon ?? workout.title : day.primaryTitle
        if day.isPlanDone { return String(localized: "\(title) · Done") }
        guard workout.workoutType != .rest, let strength = workout.normalizedStrengthAddon else { return title }
        return "\(title) + \(strength)"
    }
}

/// A sheet around a list of days.
private struct DaySheet<Header: View>: View {
    var title: LocalizedStringKey
    var excluded: String?
    var allowsSecondRun = false
    @ViewBuilder var header: Header
    var onPick: (TrainingDay) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    header
                    PlanDayList(excluded: excluded, allowsSecondRun: allowsSecondRun, onPick: onPick)
                }
                .readableWidth(640)
                .padding(16)
            }
            .slopScreenBackground()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

/// Puts a workout on a day.
struct AddToDaySheet: View {
    var workout: WorkoutTemplate
    var savedID: String?

    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var replacing: TrainingDay?
    @State private var error: ErrorMessage?

    var body: some View {
        DaySheet(title: "Add to a Day", allowsSecondRun: !workout.isStrength) {
            Text(workout.title).displayFont(20)
        } onPick: { day in
            // What's done stays, so there's nothing to ask.
            if day.isPlanDone { add(to: day, asSecondRun: true) } else if replaced(on: day) == nil { add(to: day) } else { replacing = day }
        }
        .confirmationDialog(
            "Replace “\(replacing.flatMap(replaced) ?? "")”?",
            isPresented: Binding(get: { replacing != nil }, set: { if !$0 { replacing = nil } }),
            titleVisibility: .visible, presenting: replacing
        ) { day in
            if !workout.isStrength, day.canAddSecondRun {
                Button("Add as Second Run") { add(to: day, asSecondRun: true) }
            }
            Button("Replace", role: .destructive) { add(to: day) }
        } message: { day in
            Text("It's planned for \(DateFormatting.weekdayMonthDay(day.date)).")
        }
        .errorAlert($error)
    }

    /// What it takes the place of. A run and strength fit on one day.
    private func replaced(on day: TrainingDay) -> String? {
        guard let planned = day.plannedWorkout else { return nil }
        if workout.isStrength {
            return planned.workoutType == .strength ? planned.title : planned.normalizedStrengthAddon
        }
        return [.strength, .rest].contains(planned.workoutType) ? nil : planned.title
    }

    private func add(to day: TrainingDay, asSecondRun: Bool = false) {
        Task {
            await $error.capture("Couldn't add the workout") {
                try await session.plan(workout, on: day.date, savedID: savedID, asSecondRun: asSecondRun)
                dismiss()
            }
        }
    }
}

/// Moves a day's workout. A day that has one gives it in return.
struct MoveWorkoutSheet: View {
    var day: TrainingDay
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var error: ErrorMessage?

    var body: some View {
        DaySheet(title: "Move Workout", excluded: day.date) {
            VStack(alignment: .leading, spacing: 4) {
                Text(day.primaryTitle).displayFont(20)
                Text("If the other day has a workout, the two trade places.").bodyFont(13).foregroundStyle(SlopTheme.muted)
            }
        } onPick: { target in
            Task {
                await $error.capture("Couldn't move the workout") {
                    try await session.changePlan([
                        .take(from: day.date, to: target.date),
                        target.plannedWorkout == nil ? .clear(day.date) : .take(from: target.date, to: day.date),
                    ])
                    dismiss()
                }
            }
        }
        .errorAlert($error)
    }
}

// MARK: - Choosing a workout

/// Picks or builds the workout for a day.
struct PickWorkoutSheet: View {
    var date: String
    /// To add to the day's run.
    var isStrength = false

    @Environment(AppSession.self) private var session
    @Environment(WorkoutLibrary.self) private var library
    @Environment(\.dismiss) private var dismiss
    @State private var path: [WorkoutRoute] = []
    @State private var error: ErrorMessage?

    private var dayName: String { DateFormatting.weekdayMonthDay(date) }

    var body: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    Button { path.append(.editor(.new(isStrength ? .strength : .easy), savedID: nil)) } label: {
                        Label("Build a Workout", systemImage: "plus")
                    }
                    .buttonStyle(AccentButtonStyle())
                    let saved = library.saved.filter { fits($0.workout) }
                    if !saved.isEmpty {
                        WorkoutListSection(String(localized: "Saved")) {
                            ForEach(saved) { item in row(item.workout) { add(item.workout, savedID: item.id) } }
                        }
                    }
                    let recent = library.recent.filter { fits($0.workout) }
                    if !recent.isEmpty {
                        WorkoutListSection(String(localized: "Recent")) {
                            ForEach(recent) { item in row(item.workout) { add(item.workout) } }
                        }
                    }
                    WorkoutListSection(String(localized: "Ideas")) {
                        ForEach(WorkoutTemplate.starters.filter(fits), id: \.self) { workout in row(workout) { add(workout) } }
                    }
                }
                .readableWidth(640)
                .padding(16)
            }
            .slopScreenBackground()
            .navigationTitle(dayName)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .navigationDestination(for: WorkoutRoute.self) { route in
                if case .editor(let workout, _) = route {
                    WorkoutEditorView(workout: workout, path: $path, finishTitle: String(localized: "Add to \(dayName)"), onFinish: { workout in
                        try await session.plan(workout, on: date)
                        dismiss()
                    })
                }
            }
            .errorAlert($error)
        }
    }

    private func fits(_ workout: WorkoutTemplate) -> Bool { !isStrength || workout.isStrength }

    private func row(_ workout: WorkoutTemplate, action: @escaping () -> Void) -> some View {
        Button(action: action) { WorkoutRow(workout: workout, symbol: "plus") }.buttonStyle(.plain)
    }

    private func add(_ workout: WorkoutTemplate, savedID: String? = nil) {
        Task {
            await $error.capture("Couldn't add the workout") {
                try await session.plan(workout, on: date, savedID: savedID)
                dismiss()
            }
        }
    }
}

/// Changes a planned workout, for its day only.
struct EditPlannedWorkoutSheet: View {
    var date: String
    var workout: PlannedWorkout
    var isAddedStrength: Bool
    var isSecondRun = false
    @Environment(AppSession.self) private var session
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let template = isAddedStrength ? workout.strengthTemplate : workout.template {
            NavigationStack {
                // Cancel empties the path of a pushed editor. This one is all the sheet has.
                WorkoutEditorView(
                    workout: template, path: Binding { [] } set: { _ in }, title: String(localized: "Edit Workout"),
                    finishTitle: String(localized: "Save"), lockType: isAddedStrength, runsOnly: isSecondRun, onCancel: { dismiss() }
                ) { edited in
                    try await session.changePlan([
                        isSecondRun ? PlanDayChange(date: date, secondRun: .set(edited), editing: workout.id)
                            : isAddedStrength ? PlanDayChange(date: date, strength: .set(edited))
                            : PlanDayChange(date: date, workout: edited, editing: workout.id),
                    ])
                    dismiss()
                }
            }
        }
    }
}

// MARK: - A whole week

/// A menu of what can be done with a week at once, ending with what changes or shares its plan.
struct WeekPlanMenu<Label: View, Items: View>: View {
    var week: TrainingWeek
    /// Other things to do with the week, listed first.
    private let items: Items
    private let label: Label
    @Environment(AppSession.self) private var session
    @State private var confirmsCopy = false
    @State private var confirmsClear = false
    @State private var isWorking = false
    @State private var error: ErrorMessage?

    init(week: TrainingWeek, @ViewBuilder items: () -> Items, @ViewBuilder label: () -> Label) {
        self.week = week
        self.items = items()
        self.label = label()
    }

    /// The days that can still change.
    private var openDays: [TrainingDay] { week.days.filter { !$0.isPast && !$0.isPlanDone } }
    private var isPlanned: Bool { openDays.contains { $0.plannedWorkout != nil } }

    /// Last week's workouts on this week's days.
    private var copies: [PlanDayChange] {
        openDays.compactMap { day in
            let source = TrainingWeekBuilder.addDays(day.date, -7)
            return session.day(source)?.plannedWorkout == nil ? nil : .take(from: source, to: day.date)
        }
    }

    var body: some View {
        let canEdit = session.canEditPlan
        let copies = canEdit ? copies : []
        let file = canEdit ? WeekFile(week) : nil
        let canClear = canEdit && isPlanned
        return Menu {
            items
            Section {
                if !copies.isEmpty {
                    Button("Copy the Week Before", systemImage: "calendar.badge.clock") {
                        if isPlanned { confirmsCopy = true } else { change(copies) }
                    }
                }
                if let file {
                    ShareLink(item: file, preview: SharePreview(file.title)) {
                        SwiftUI.Label("Share This Week", systemImage: "square.and.arrow.up")
                    }
                }
                if canClear {
                    Button("Clear This Week", systemImage: "trash", role: .destructive) { confirmsClear = true }
                }
            }
        } label: {
            label
        }
        .menuStyle(.button)
        .disabled(isWorking)
        .confirmationDialog("Copy the week before?", isPresented: $confirmsCopy, titleVisibility: .visible) {
            Button("Copy and Replace", role: .destructive) { change(copies) }
        } message: { Text("Workouts already on the same days are replaced.") }
        .confirmationDialog("Clear this week?", isPresented: $confirmsClear, titleVisibility: .visible) {
            Button("Clear Week", role: .destructive) {
                change(openDays.filter { $0.workout != nil }.map { .clear($0.date) })
            }
        } message: { Text("Removes the workouts you haven't done yet. Your runs stay.") }
        .errorAlert($error)
    }

    private func change(_ days: [PlanDayChange]) {
        isWorking = true
        Task {
            defer { isWorking = false }
            await $error.capture("Couldn't change the week") { try await session.changePlan(days) }
        }
    }
}

nonisolated extension WeekFile: Transferable {
    var title: String { String(localized: "Training Week") }

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .json) { try WorkoutFile.encode($0) }
            .suggestedFileName { "\($0.title).json" }
    }
}

/// What's in a week file, and which week it goes in.
struct WeekImportSheet: View {
    var file: WeekFile
    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.dismiss) private var dismiss
    @State private var weekID: String?
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    /// This week and the next, even when the coach is on and next week has no plan yet.
    private var weeks: [TrainingWeek] {
        let all = TrainingWeekBuilder.build(
            reports: session.reports,
            runs: session.runs,
            races: session.races,
            today: session.today,
            reviewDayOfWeek: session.settings?.schedule.dayOfWeek ?? 0,
            dataSource: session.settings?.dataSource,
            timeZone: session.timeZone,
            strength: session.adHocStrength,
            showsNextWeek: true
        )
        return Array(all.filter { $0.endDate >= session.today }.sorted { $0.startDate < $1.startDate }.prefix(2))
    }
    private var week: TrainingWeek? { weeks.first { $0.id == weekID } ?? weeks.last }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if let week {
                        Picker("Week", selection: Binding { week.id } set: { weekID = $0 }) {
                            ForEach(weeks) { week in
                                Text(week.isCurrentWeek ? String(localized: "This Week") : DateFormatting.weekRange(week.startDate, week.endDate)).tag(week.id)
                            }
                        }
                        .pickerStyle(.segmented)
                        note(for: week)
                    }
                    WorkoutListSection(String(localized: "Workouts")) {
                        ForEach(Array(file.days.enumerated()), id: \.offset) { _, day in
                            VStack(alignment: .leading, spacing: 0) {
                                Text(name(of: day)).bodyFont(12, weight: .bold).foregroundStyle(SlopTheme.muted)
                                    .padding(.horizontal, 14).padding(.top, 10)
                                ForEach([day.workout, day.strength, day.secondRun].compactMap(\.self), id: \.self) { WorkoutRow(workout: $0, symbol: nil) }
                            }
                        }
                    }
                    Text("Zones, such as Easy or Z2, use your own VDOT and heart rate. Other paces and heart rates are the sender's.")
                        .bodyFont(13).foregroundStyle(SlopTheme.secondary)
                }
                .readableWidth(640)
                .padding(16)
            }
            .slopScreenBackground()
            .navigationTitle("Import Week")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        guard let week else { return }
                        isSaving = true
                        Task {
                            defer { isSaving = false }
                            await $error.capture("Couldn't add the week") {
                                try await session.changePlan(file.changes(in: week))
                                session.trainingFocus = week.days.first { !$0.isPast }.map { .day($0.date) }
                                dismiss()
                            }
                        }
                    }
                    .bold()
                    .disabled(isSaving || week.map { file.changes(in: $0).isEmpty } ?? true)
                }
            }
            .errorAlert($error)
        }
    }

    @ViewBuilder
    private func note(for week: TrainingWeek) -> some View {
        let changed = Set(file.changes(in: week).map(\.date))
        let replaced = week.days.count { changed.contains($0.date) && $0.plannedWorkout != nil }
        VStack(alignment: .leading, spacing: 4) {
            if changed.count < file.days.count {
                Text("\(file.days.count - changed.count) of its \(file.days.count) days are over or done, and are left out.")
            }
            if replaced > 0 { Text("Replaces what's planned on \(replaced) of these days.") }
        }
        .bodyFont(13)
        .foregroundStyle(SlopTheme.secondary)
    }

    private func name(of day: WeekFile.Day) -> String {
        WeekFile.dayNames.firstIndex(of: day.day).map { Calendar.current.weekdaySymbols[$0] } ?? day.day
    }
}
