import SwiftUI

// MARK: - Training profile

/// The editable training profile (SettingsView.tsx "Training Profile" + "Strength & Stability").
/// Saves like the web app: typing after a short pause or when you leave the field, pickers and
/// steppers right away (`PUT /api/settings { athlete }`).
struct TrainingProfileSection: View {
    let athlete: AthleteProfile
    /// The week start is stored as the review day (`schedule.dayOfWeek`): the coach always
    /// reviews the night before a new week starts.
    let schedule: ScheduleConfig

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var draft: AthleteProfile
    /// Set when the last save failed; saves are otherwise silent.
    @State private var saveError: String?
    @State private var pendingSave: Task<Void, Never>?
    @State private var setupError: ErrorMessage?
    @State private var scheduleError: ErrorMessage?
    @FocusState private var focus: Field?

    private enum Field { case name, goal, location, philosophy, injuries, equipment, strengthNotes }

    static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    static let equipment = [
        "Dumbbells", "Kettlebells", "Resistance Bands", "Barbell", "Pull-up Bar",
        "Slant Board", "Plyo Box", "Foam Roller", "Full Gym", "Bodyweight Only",
    ]

    init(athlete: AthleteProfile, schedule: ScheduleConfig) {
        self.athlete = athlete
        self.schedule = schedule
        _draft = State(initialValue: athlete)
    }

    private var isDirty: Bool { draft.trimmingName != athlete.trimmingName }

    var body: some View {
        SettingsSection(String(localized: "Training Profile"), showsRule: false) {
            HStack(spacing: 4) {
                if let saveError { retryButton(saveError) }
                Button {
                    Task {
                        if isDirty { await save() }
                        await $setupError.capture("Couldn't open guided setup") {
                            try await session.updateSettings(SettingsPatch(onboardingCompleted: false))
                        }
                    }
                } label: {
                    Label("Guided Setup", systemImage: "sparkles").labelStyle(TightLabelStyle())
                }
                .buttonStyle(GhostButtonStyle(color: theme.accent))
            }
        } content: {
            FieldLabel(String(localized: "Name")) {
                TextField("Your name", text: $draft.name)
                    .textContentType(.name)
                    .focused($focus, equals: .name)
                    .slopField(focused: focus == .name)
            }
            FieldLabel(String(localized: "General Goal")) {
                TextField("Build aerobic base, stay un-injured…", text: text(\.goalEvent), axis: .vertical)
                    .lineLimit(1...3)
                    .focused($focus, equals: .goal)
                    .slopField(focused: focus == .goal)
            }
            HStack(alignment: .top, spacing: 12) {
                FieldLabel(String(localized: "Run Days / Week")) {
                    Picker("Run Days / Week", selection: $draft.runDaysPerWeek) {
                        Text("Flexible").tag(Int?.none)
                        ForEach(2...7, id: \.self) { n in
                            Text("\(n) days").tag(Int?.some(n))
                        }
                    }
                    .menuPickerField()
                }
                FieldLabel(String(localized: "Long Run Day")) {
                    Picker("Long Run Day", selection: text(\.preferredLongRunDay)) {
                        Text("No preference").tag("")
                        ForEach(Array(Self.weekdays.enumerated()), id: \.offset) { index, day in
                            Text(Calendar.current.weekdaySymbols[index]).tag(day)
                        }
                    }
                    .menuPickerField()
                }
            }
            FieldLabel(String(localized: "Week Starts")) {
                Picker("Week Starts", selection: weekStartBinding) {
                    ForEach(0..<7, id: \.self) { index in
                        Text(Calendar.current.weekdaySymbols[index]).tag(index)
                    }
                }
                .menuPickerField()
                Text("Your coach reviews the week \(Calendar.current.weekdaySymbols[schedule.dayOfWeek]) night.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
            FieldLabel(String(localized: "Units")) {
                Picker("Units", selection: $draft.units) {
                    Text("Miles (mi & min/mi)").tag(UnitPreference.mi)
                    Text("Kilometers (km & min/km)").tag(UnitPreference.km)
                }
                .pickerStyle(.segmented)
            }
            FieldLabel(String(localized: "Where You Run")) {
                TextField("Denver, CO", text: text(\.location))
                    .textContentType(.addressCityAndState)
                    .focused($focus, equals: .location)
                    .slopField(focused: focus == .location)
                Text("Your coach searches the web for the forecast here when planning your week. Leave blank to plan without weather.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
            FieldLabel(String(localized: "Coaching Style & Philosophy")) {
                TextField("Polarized 80/20, time-on-feet progression, direct and data-focused…", text: text(\.coachingPhilosophy), axis: .vertical)
                    .lineLimit(3...10)
                    .focused($focus, equals: .philosophy)
                    .slopField(focused: focus == .philosophy, minHeight: 88)
            }
            FieldLabel(String(localized: "Injuries & Constraints")) {
                TextField("Achilles flares above 50 mi, no runs before 6 AM…", text: text(\.injuriesOrConstraints), axis: .vertical)
                    .lineLimit(2...8)
                    .focused($focus, equals: .injuries)
                    .slopField(focused: focus == .injuries, minHeight: 72)
            }

            strength

        }
        .onChange(of: draft) { _, _ in
            // Like the web app: typing saves after a pause, everything else right away.
            scheduleSave(after: focus == nil ? .milliseconds(400) : .seconds(1.2))
        }
        .onChange(of: focus) { old, _ in
            if old == .name { draft.name = draft.trimmingName.name }
            if old != nil { scheduleSave(after: .zero) }
        }
        .onChange(of: athlete) { old, new in
            // Follow server-side changes unless there are unsaved edits.
            guard draft.trimmingName == old.trimmingName else { return }
            let typedName = draft.name
            draft = new
            // Keep the space between two names while it's being typed.
            if focus == .name, new.trimmingName.name == old.trimmingName.name { draft.name = typedName }
        }
        .onDisappear {
            if isDirty { scheduleSave(after: .zero) }
        }
        .errorAlert($setupError)
        .errorAlert($scheduleError)
    }

    private func retryButton(_ message: String) -> some View {
        Button {
            scheduleSave(after: .zero)
        } label: {
            Text("Save failed · Retry")
                .bodyFont(12, weight: .bold)
                .foregroundStyle(Hue.rose.strongText)
        }
        .buttonStyle(.plain)
        .accessibilityHint(message)
    }

    private var strength: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Strength & Stability", systemImage: "dumbbell")
                .labelStyle(TightLabelStyle())
                .displayFont(15)
                .foregroundStyle(Hue.violet.text)
            FieldLabel(String(localized: "Sessions / Week")) {
                Stepper(value: Binding(
                    get: { draft.strengthDaysPerWeek ?? 0 },
                    set: { draft.strengthDaysPerWeek = $0 }
                ), in: 0...7) {
                    Text("\(draft.strengthDaysPerWeek ?? 0)")
                        .monoFont(16)
                }
                .slopField()
            }
            FieldLabel(String(localized: "Equipment")) {
                TextField("Dumbbells, kettlebell, bands…", text: text(\.strengthEquipment), axis: .vertical)
                    .lineLimit(1...3)
                    .focused($focus, equals: .equipment)
                    .slopField(focused: focus == .equipment)
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(Self.equipment, id: \.self) { item in
                        let has = SuggestionText.contains(item, in: draft.strengthEquipment)
                        Button {
                            draft.strengthEquipment = SuggestionText.toggle(item, in: draft.strengthEquipment, separator: ", ")
                        } label: {
                            Text(has ? "✓ \(item)" : "+ \(item)")
                                .bodyFont(11, weight: .bold)
                                .foregroundStyle(has ? .white : SlopTheme.body)
                                .padding(.horizontal, 9)
                                .frame(minHeight: 28)
                                .background(has ? theme.accentSolid : theme.panel, in: .rect(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(has ? .clear : SlopTheme.border))
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(has ? .isSelected : [])
                    }
                }
                .padding(.top, 2)
            }
            FieldLabel(String(localized: "Strength Notes")) {
                TextField("20 min post-run sessions, glute medius, eccentric calf raises…", text: text(\.strengthNotes), axis: .vertical)
                    .lineLimit(2...6)
                    .focused($focus, equals: .strengthNotes)
                    .slopField(focused: focus == .strengthNotes, minHeight: 72)
            }
        }
        .padding(.leading, 14)
        .overlay(alignment: .leading) {
            Rectangle().fill(Hue.violet.solid.opacity(0.7)).frame(width: 2)
        }
        .padding(.top, 8)
    }

    private var weekStartBinding: Binding<Int> {
        Binding(
            get: { (schedule.dayOfWeek + 1) % 7 },
            set: { start in
                Task {
                    guard var next = session.settings?.schedule else { return }
                    let reviewDay = (start + 6) % 7
                    guard next.dayOfWeek != reviewDay else { return }
                    next.dayOfWeek = reviewDay
                    await $scheduleError.capture("Couldn't save the week start") {
                        try await session.updateSettings(SettingsPatch(schedule: next))
                    }
                }
            }
        )
    }

    private func text(_ keyPath: WritableKeyPath<AthleteProfile, String?>) -> Binding<String> {
        Binding(get: { draft[keyPath: keyPath] ?? "" }, set: { draft[keyPath: keyPath] = $0 })
    }

    private func scheduleSave(after delay: Duration) {
        pendingSave?.cancel()
        pendingSave = Task {
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await save()
        }
    }

    private func save() async {
        guard isDirty else { return }
        do {
            try await session.updateSettings(SettingsPatch(athlete: draft.trimmingName))
            saveError = nil
        } catch {
            saveError = error.localizedDescription
        }
    }
}

// MARK: - VDOT

/// The athlete's current VDOT, which the coach uses for training paces (VdotSettingsCard.tsx).
struct VdotSection: View {
    let vdot: VdotRecord?

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var isEditing = false
    @State private var value = ""
    @State private var detail = ""
    @State private var effortDate = Date.now
    @State private var isBusy = false
    @State private var confirmingClear = false
    @State private var error: ErrorMessage?

    static let range = 20.0...90.0

    private var parsedValue: Double? {
        let normalized = value.replacingOccurrences(of: ",", with: ".")
        guard let number = Double(normalized), Self.range.contains(number) else { return nil }
        return (number * 10).rounded() / 10
    }

    var body: some View {
        SettingsSection(
            String(localized: "Fitness (VDOT)"),
            subtitle: String(localized: "Anchors your training paces. Your coach updates it when races or workouts show your fitness changed.")
        ) {
            if !isEditing {
                Button(vdot == nil ? "Set VDOT" : "Edit") { startEditing() }
                    .buttonStyle(GhostButtonStyle(color: theme.accent))
            }
        } content: {
            if isEditing {
                editor
            } else if let vdot {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(vdot.value.formatted(.number.precision(.fractionLength(1))))
                            .monoFont(28)
                        Text(vdot.detail)
                            .bodyFont(13)
                            .foregroundStyle(SlopTheme.body)
                            .lineLimit(2)
                        Spacer(minLength: 0)
                    }
                    Text("Effort on \(DateFormatting.monthDay(vdot.effortDate)) · set by \(vdot.setBy == "coach" ? String(localized: "your coach") : String(localized: "you"))")
                        .bodyFont(11, weight: .medium)
                        .foregroundStyle(SlopTheme.muted)
                }
            } else {
                Text("No VDOT yet. The coach sets one from a race or time trial and uses it for target paces, or you can enter one now.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
        .confirmationDialog("Clear your VDOT?", isPresented: $confirmingClear, titleVisibility: .visible) {
            Button("Clear VDOT", role: .destructive) { Task { await clear() } }
        } message: {
            Text("Your coach falls back to effort-based paces until a new VDOT is set.")
        }
        .errorAlert($error)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 12) {
                FieldLabel("VDOT") {
                    TextField("48.5", text: $value)
                        .keyboardType(.decimalPad)
                        .monoFont(16, weight: .regular)
                        .slopField()
                }
                .frame(maxWidth: 110)
                FieldLabel(String(localized: "Effort Date")) {
                    DatePicker("Effort Date", selection: $effortDate, in: ...Date.now, displayedComponents: .date)
                        .labelsHidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .slopField()
                }
            }
            if !value.isEmpty, parsedValue == nil {
                Text("Enter a VDOT between 20 and 90.")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.rose.strongText)
            }
            FieldLabel(String(localized: "Based On")) {
                TextField("Turkey Trot 5K in 19:57", text: $detail)
                    .slopField()
            }
            FlowLayout(spacing: 8, lineSpacing: 8) {
                Button {
                    Task { await save() }
                } label: {
                    HStack(spacing: 6) {
                        if isBusy { ProgressView().tint(.white) }
                        Text("Save VDOT")
                    }
                }
                .buttonStyle(AccentButtonStyle(fullWidth: false))
                .disabled(isBusy || parsedValue == nil)
                Button("Cancel") { isEditing = false }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isBusy)
                if vdot != nil {
                    Button {
                        confirmingClear = true
                    } label: {
                        Text("Clear").foregroundStyle(Hue.rose.strongText)
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isBusy)
                }
            }
        }
    }

    private func startEditing() {
        value = vdot.map { $0.value.formatted(.number.precision(.fractionLength(1)).grouping(.never)) } ?? ""
        detail = vdot?.detail ?? ""
        effortDate = vdot.flatMap { DateFormatting.parseDay($0.effortDate) } ?? .now
        isEditing = true
    }

    private func save() async {
        guard let parsedValue else { return }
        isBusy = true
        defer { isBusy = false }
        await $error.capture("Couldn't save VDOT") {
            try await session.saveVdot(
                value: parsedValue,
                detail: detail.nonEmpty,
                effortDate: DateFormatting.dayString(from: effortDate)
            )
            isEditing = false
        }
    }

    private func clear() async {
        isBusy = true
        defer { isBusy = false }
        await $error.capture("Couldn't clear VDOT") {
            try await session.clearVdot()
            isEditing = false
        }
    }
}

// MARK: - Default workout times

/// When new and upcoming workouts are scheduled on each weekday (DefaultWorkoutTimesEditor.tsx).
/// Days are grouped into one row per distinct time: changing a row's time moves all of its days,
/// and tapping a dimmed day moves that day to the row's time. Saving also moves upcoming workouts
/// whose time wasn't customized on the day.
struct DefaultWorkoutTimesSection: View {
    let times: [String: String]

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    /// Optimistic edits shown until their save settles.
    @State private var overrides: [WeekdayKey: String] = [:]
    /// Rows the user added that have no days yet (local only until a day moves in).
    @State private var newRows: [NewRow] = []
    @State private var nextNewRowID = 0
    /// Where each row sits on screen, so the row you just touched doesn't jump.
    @State private var slotOrder: [String] = []
    /// Saves run in order, so a slow earlier response can't overwrite a later edit.
    @State private var saveQueue: Task<Void, Never>?
    @State private var error: ErrorMessage?

    private struct NewRow: Equatable {
        var id: String
        var time: String
    }

    private struct Row: Identifiable {
        /// Derived rows are keyed by their first weekday, which stays put while the time changes.
        var id: String
        /// Ordering key: `t:<time>` for derived rows, the new row's id otherwise.
        var slot: String
        var time: String
        var days: [WeekdayKey]
        var isNew: Bool
    }

    private var effectiveTimes: [WeekdayKey: String] {
        WorkoutTimeGroups.normalized(times).merging(overrides) { $1 }
    }

    private var rows: [Row] {
        var candidates = WorkoutTimeGroups.grouped(effectiveTimes).map {
            Row(id: $0.days[0].rawValue, slot: "t:\($0.time)", time: $0.time, days: $0.days, isNew: false)
        }
        candidates += newRows.map { Row(id: $0.id, slot: $0.id, time: $0.time, days: [], isNew: true) }
        return Self.orderRows(candidates, by: slotOrder)
    }

    /// Orders `candidates` by `slotOrder`, deduplicating slots so merged times never duplicate rows.
    static func orderRows<T>(_ candidates: [T], by slotOrder: [String], slot: (T) -> String) -> [T] {
        var seen: Set<String> = []
        var ordered: [T] = []
        for key in slotOrder where seen.insert(key).inserted {
            if let match = candidates.first(where: { slot($0) == key }) {
                ordered.append(match)
            }
        }
        for row in candidates where seen.insert(slot(row)).inserted {
            ordered.append(row)
        }
        return ordered
    }

    private static func orderRows(_ candidates: [Row], by slotOrder: [String]) -> [Row] {
        orderRows(candidates, by: slotOrder, slot: \.slot)
    }

    static func renameSlot(_ from: String, to: String, in slotOrder: [String]) -> [String] {
        var seen: Set<String> = []
        var result: [String] = []
        for slot in slotOrder {
            let mapped = slot == from ? to : slot
            if seen.insert(mapped).inserted {
                result.append(mapped)
            }
        }
        return result
    }

    var body: some View {
        let rows = rows
        SettingsSection(
            String(localized: "Default Workout Times"),
            subtitle: String(localized: "New and upcoming workouts use these local times per weekday unless customized on an individual day.")
        ) {
            VStack(spacing: 8) {
                ForEach(rows) { rowView($0) }
            }
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text(hint(rows))
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button(action: addRow) {
                    Label("Add time", systemImage: "plus")
                }
                .buttonStyle(GhostButtonStyle(color: theme.accent))
                .disabled(rows.count >= 7)
            }
        }
        .errorAlert($error)
    }

    private func hint(_ rows: [Row]) -> String {
        if rows.count > 1 { return String(localized: "Tap a dimmed day to move it to that row’s time.") }
        let time = DateFormatting.clockTime(rows.first?.time ?? "07:00")
        return String(localized: "Every day at \(time). Add a time to give some days a different one.")
    }

    private func rowView(_ row: Row) -> some View {
        let clock = DateFormatting.clockTime(row.time)
        let summary = WorkoutTimeGroups.describe(row.days)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                RowTimePicker(
                    label: row.isNew ? String(localized: "Time for new row") : String(localized: "Time for \(summary)"),
                    time: row.time,
                    debounces: !row.isNew
                ) { await setTime($0, of: row) }
                Spacer(minLength: 0)
                if row.isNew {
                    Button {
                        newRows.removeAll { $0.id == row.id }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(SlopTheme.muted)
                            .frame(width: 32, height: 32)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Remove new time")
                }
            }
            HStack(spacing: 4) {
                ForEach(WeekdayKey.allCases) { day in
                    dayChip(day, in: row, clock: clock)
                }
            }
        }
        .padding(8)
        .background(theme.panel.opacity(0.6), in: .rect(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.border))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(row.isNew ? String(localized: "New time") : String(localized: "\(summary) at \(clock)"))
    }

    private func dayChip(_ day: WeekdayKey, in row: Row, clock: String) -> some View {
        let inRow = row.days.contains(day)
        let shape = RoundedRectangle(cornerRadius: 8)
        return Button {
            if !inRow { moveDay(day, to: row) }
        } label: {
            Text(day.shortName)
                .bodyFont(11, weight: .bold)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .foregroundStyle(inRow ? Color.white : SlopTheme.faint)
                .frame(maxWidth: .infinity, minHeight: 32)
                .background(inRow ? theme.accentSolid : .clear, in: shape)
                .overlay {
                    if !inRow {
                        shape.strokeBorder(SlopTheme.borderStrong, style: StrokeStyle(lineWidth: 1, dash: [3, 2]))
                    }
                }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(inRow
            ? String(localized: "\(day.fullName), \(clock)")
            : String(localized: "Move \(day.fullName) to \(clock)"))
        .accessibilityAddTraits(inRow ? .isSelected : [])
    }

    // MARK: Editing

    private func addRow() {
        let used = Set(rows.map(\.time))
        newRows.append(NewRow(id: "new-\(nextNewRowID)", time: WorkoutTimeGroups.unusedTime(used)))
        nextNewRowID += 1
    }

    private func moveDay(_ day: WeekdayKey, to row: Row) {
        holdSlotOrder()
        if row.isNew {
            renameSlot(row.slot, to: "t:\(row.time)")
            newRows.removeAll { $0.id == row.id }
        }
        Task { await save([day: row.time]) }
    }

    private func setTime(_ time: String, of row: Row) async {
        if row.isNew {
            if let index = newRows.firstIndex(where: { $0.id == row.id }) { newRows[index].time = time }
            return
        }
        // Only update days still assigned to this row's time so a flushed picker edit on
        // disappear never reverts a weekday that was just moved to another row.
        let days = row.days.filter { effectiveTimes[$0] == row.time }
        guard !days.isEmpty else { return }
        holdSlotOrder()
        renameSlot(row.slot, to: "t:\(time)")
        await save(Dictionary(uniqueKeysWithValues: days.map { ($0, time) }))
    }

    private func holdSlotOrder() {
        slotOrder = rows.map(\.slot)
    }

    private func renameSlot(_ from: String, to: String) {
        slotOrder = Self.renameSlot(from, to: to, in: slotOrder)
    }

    private func save(_ patch: [WeekdayKey: String]) async {
        overrides.merge(patch) { $1 }
        let previous = saveQueue
        let body = Dictionary(uniqueKeysWithValues: patch.map { ($0.key.rawValue, $0.value) })
        let task = Task {
            await previous?.value
            await $error.capture("Couldn't save the workout time") {
                try await session.updateSettings(SettingsPatch(defaultWorkoutTimes: body))
            }
        }
        saveQueue = task
        await task.value
        for (day, time) in patch where overrides[day] == time { overrides[day] = nil }
    }

    static func date(from hhmm: String?) -> Date {
        let parts = (hhmm ?? "07:00").split(separator: ":").compactMap { Int($0) }
        let hour = parts.first ?? 7
        let minute = parts.count > 1 ? parts[1] : 0
        return Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: .now) ?? .now
    }

    static func hhmm(from date: Date) -> String {
        let components = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", components.hour ?? 0, components.minute ?? 0)
    }
}

/// A time that saves itself. Spinning the wheels changes the shown time at once but saves only
/// once they settle, so the times passed over on the way aren't saved. `onCommit` should run
/// saves in order and return when its own is done.
struct RowTimePicker: View {
    let label: String
    let time: String
    var debounces = true
    /// Changing this drops an edit that hasn't been saved yet.
    var discardToken = 0
    let onCommit: (String) async -> Void

    @State private var draft: String?
    @State private var pending: Task<Void, Never>?
    /// Saves under way. `time` may still be the old value until they finish.
    @State private var saving = 0

    var body: some View {
        DatePicker(
            label,
            selection: Binding(
                get: { DefaultWorkoutTimesSection.date(from: draft ?? time) },
                set: { change(to: DefaultWorkoutTimesSection.hhmm(from: $0)) }
            ),
            displayedComponents: .hourAndMinute
        )
        .labelsHidden()
        .onChange(of: discardToken) { _, _ in
            pending?.cancel()
            pending = nil
            draft = nil
        }
        .onDisappear {
            // Save an unfinished edit if the row goes away mid-wait.
            guard let draft, pending != nil else { return }
            pending?.cancel()
            if draft != time || saving > 0 { Task { [onCommit] in await onCommit(draft) } }
        }
    }

    private func change(to next: String) {
        // Returning to `time` is still a change if an earlier edit is on its way to the server.
        let needsSave = next != time || saving > 0
        draft = next
        pending?.cancel()
        pending = Task {
            if debounces {
                try? await Task.sleep(for: .milliseconds(700))
                guard !Task.isCancelled else { return }
            }
            pending = nil
            if needsSave {
                saving += 1
                await onCommit(next)
                saving -= 1
            }
            // Drop the draft unless the user has kept editing since this save started.
            if draft == next { draft = nil }
        }
    }
}

// MARK: - Shared

extension View {
    /// A menu picker styled like the web's `<select class="slop-input">`.
    func menuPickerField() -> some View {
        modifier(MenuPickerField())
    }
}

private struct MenuPickerField: ViewModifier {
    func body(content: Content) -> some View {
        content
            .pickerStyle(.menu)
            .labelsHidden()
            .tint(SlopTheme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .slopField()
    }
}
