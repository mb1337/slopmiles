import SwiftUI

/// Builds a workout or changes one. A steady run takes a type and a length; the rest is there for those
/// who want it.
struct WorkoutEditorView: View {
    /// The one being changed. Nil for a new one.
    var savedID: String?
    @Binding var path: [WorkoutRoute]
    private var title: String?
    /// Where the workout goes, instead of the library, and the button that sends it there.
    private var finishTitle: String?
    /// Keep the workout type fixed (e.g. when editing an added strength workout).
    private var lockType = false
    /// For a second run, which can't be strength.
    private var runsOnly = false
    private var onCancel: (() -> Void)?
    private var onFinish: ((WorkoutTemplate) async throws -> Void)?
    @State private var isFinishing = false

    @Environment(WorkoutLibrary.self) private var library
    @Environment(AppSession.self) private var session: AppSession?
    @Environment(\.units) private var units
    @State private var draft: WorkoutTemplate
    /// What the draft was before the athlete touched it, so a change of type can still swap in other steps.
    @State private var untouched: WorkoutTemplate
    /// Once expanded into warmup/repeats/cooldown, stay in the multi-step editor even if Warmup is turned off.
    @State private var isStructured: Bool
    @State private var editing: StepPlace?
    @State private var confirmsLeaving = false
    @State private var error: ErrorMessage?
    @FocusState private var isNaming: Bool
    /// With room, what the workout is sits beside its steps.
    @State private var isSplit: Bool
    @ScaledMetric(relativeTo: .body) private var setupWidth = WorkoutPageWidth.aside
    @Environment(\.slop) private var theme
    private let original: WorkoutTemplate

    init(
        workout: WorkoutTemplate, savedID: String? = nil, path: Binding<[WorkoutRoute]>, title: String? = nil,
        finishTitle: String? = nil, lockType: Bool = false, runsOnly: Bool = false, onCancel: (() -> Void)? = nil,
        onFinish: ((WorkoutTemplate) async throws -> Void)? = nil
    ) {
        let draft = workout.expanded
        self.runsOnly = runsOnly
        (self.title, self.finishTitle, self.lockType, self.onCancel, self.onFinish) = (title, finishTitle, lockType, onCancel, onFinish)
        (self.savedID, _path, original) = (savedID, path, draft)
        _draft = State(initialValue: draft)
        _untouched = State(initialValue: draft)
        _isStructured = State(initialValue: !Self.isSingleRunStep(draft))
        // A guess until it's measured. What finishes elsewhere is in a sheet, which is narrow.
        _isSplit = State(initialValue: onFinish == nil && UIDevice.current.userInterfaceIdiom == .pad)
    }

    private static func isSingleRunStep(_ workout: WorkoutTemplate) -> Bool {
        guard let structure = workout.structure, structure.warmup == nil, structure.cooldown == nil,
              structure.blocks.count == 1, structure.blocks[0].repeat == 1, structure.blocks[0].steps.count == 1,
              structure.blocks[0].description == nil
        else { return false }
        return true
    }

    var body: some View {
        ScrollView {
            let columns = isSplit
                ? AnyLayout(HStackLayout(alignment: .top, spacing: WorkoutPageWidth.columnSpacing))
                : AnyLayout(VStackLayout(alignment: .leading, spacing: 24))
            columns {
                VStack(alignment: .leading, spacing: 24) {
                    if !lockType { FieldLabel(String(localized: "Type")) { typeChips } }
                    if !draft.isStrength { FieldLabel(String(localized: "Where")) { placeChips } }
                    if isSplit { nameField }
                }
                .frame(width: isSplit ? setupWidth : nil, alignment: .leading)
                VStack(alignment: .leading, spacing: 24) {
                    if !isStructured, let step = onlyStep { steadyRun(step) } else { steps }
                    if !isSplit { nameField }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 16)
            .modifier(pageWidth)
        }
        .scrollDismissesKeyboard(.interactively)
        .slopScreenBackground()
        .safeAreaInset(edge: .bottom, spacing: 0) { buttons }
        .measuresSplit($isSplit)
        .navigationTitle(title ?? (savedID == nil ? String(localized: "New Workout") : String(localized: "Edit Workout")))
        .navigationBarTitleDisplayMode(.inline)
        .navigationBarBackButtonHidden()
        .toolbar(.hidden, for: .tabBar)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button("Cancel") { if draft == original { leave() } else { confirmsLeaving = true } }
                    .confirmationDialog("Discard your changes?", isPresented: $confirmsLeaving, titleVisibility: .visible) {
                        Button("Discard Changes", role: .destructive) { leave() }
                    }
            }
        }
        .sheet(item: $editing) { place in
            if draft.isStrength {
                StrengthStepSheet(
                    step: strengthStep(at: place), title: place.title, isPart: place.isPart, onDelete: deletion(of: place)
                ) { set($0, at: place) }
            } else {
                RunStepSheet(
                    step: runStep(at: place), title: place.title, isTreadmill: draft.isTreadmill, isPart: place.isPart,
                    onDelete: deletion(of: place)
                ) { set($0, at: place) }
            }
        }
        .errorAlert($error)
        .onChange(of: draft.structure) {
            // "6 × 800 m" is only right for as long as the steps are, so it's named after them again.
            if draft.title == original.title, original.isNamedAfterSteps { draft.title = "" }
        }
    }

    private var pageWidth: WorkoutPageWidth { WorkoutPageWidth(isSplit: isSplit, aside: setupWidth) }

    private var nameField: some View {
        FieldLabel(String(localized: "Name")) {
            TextField(draft.automaticTitle(units: units.units), text: $draft.title)
                .textInputAutocapitalization(.words)
                .focused($isNaming)
                .slopField(focused: isNaming)
        }
    }

    private func leave() {
        if let onCancel { onCancel() } else if !path.isEmpty { path.removeLast() }
    }

    // MARK: Type and place

    private var typeChips: some View {
        FlowLayout(spacing: 6, lineSpacing: 6) {
            ForEach(WorkoutTemplate.types.filter { !runsOnly || $0 != .strength }, id: \.self) { type in
                Chip(type.label, isOn: draft.workoutType == type, hue: type.hue) { choose(type) }
            }
        }
    }

    private func choose(_ type: WorkoutType) {
        guard !lockType, type != draft.workoutType else { return }
        let isUntouched = draft.structure == untouched.structure && draft.strengthStructure == untouched.strengthStructure
        let needsOther = (type == .strength) != draft.isStrength
        draft.workoutType = type
        draft.targetHrZone = nil
        if type == .strength { (draft.treadmill, draft.track, draft.courseId) = (nil, nil, nil) }
        // Steps the athlete has set stay, where they still make sense.
        if isUntouched || needsOther {
            draft.useDefaultSteps()
            isStructured = !Self.isSingleRunStep(draft)
        }
        if isUntouched { untouched = draft }
    }

    private var placeChips: some View {
        FlowLayout(spacing: 6, lineSpacing: 6) {
            let isAnywhere = !draft.isTreadmill && draft.track != true && session?.course(of: draft) == nil
            Chip(String(localized: "Anywhere"), isOn: isAnywhere) { move(treadmill: false) }
            Chip(String(localized: "Treadmill"), isOn: draft.isTreadmill) { move(treadmill: true) }
            Chip(String(localized: "Track"), isOn: draft.track == true) {
                move(treadmill: false)
                draft.track = true
            }
            ForEach((session?.courses ?? []).filter { !$0.isTrack }) { course in
                Chip(course.name, isOn: draft.courseId == course.id) {
                    move(treadmill: false)
                    draft.courseId = course.id
                }
            }
        }
    }

    private func move(treadmill: Bool) {
        let isUntouched = draft.structure == untouched.structure
        draft.setTreadmill(treadmill)
        (draft.track, draft.courseId) = (nil, nil)
        if isUntouched { untouched = draft }
    }

    // MARK: Steps

    /// The step of a run that has no other, which gets its length set right here.
    private var onlyStep: Binding<WorkoutStep>? {
        guard let structure = draft.structure, structure.warmup == nil, structure.cooldown == nil, structure.blocks.count == 1,
              structure.blocks[0].repeat == 1, structure.blocks[0].steps.count == 1 else { return nil }
        return Binding(
            get: { draft.structure?.blocks.first?.steps.first ?? WorkoutStep() },
            set: { draft.structure?.blocks[0].steps[0] = $0 }
        )
    }

    /// How long a run of one step is, and what else it can have.
    @ViewBuilder private func steadyRun(_ step: Binding<WorkoutStep>) -> some View {
        FieldLabel(String(localized: "Length")) {
            StepGoalEditor(step: step, isTreadmill: draft.isTreadmill, presets: .run)
        }
        FieldLabel(String(localized: "Target")) {
            let target = detail(of: step.wrappedValue)
            StepRow(title: target ?? String(localized: "None"), isQuiet: target == nil) { editing = .step(block: 0, index: 0) }
                .slopOutlined()
        }
        Button("Add Warmup, Repeats or Cooldown", systemImage: "plus") {
            withAnimation {
                isStructured = true
                draft.structure?.warmup = WorkoutStep(durationSeconds: 600)
            }
        }
        .labelStyle(TightLabelStyle())
        .buttonStyle(OutlineButtonStyle())
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text("Steps").bodyFont(13, weight: .bold).foregroundStyle(SlopTheme.ink)
                Spacer()
                // Beside the steps, the bar below has it.
                if !isSplit, let minutes = session.resolved(draft.simplified).estimatedMinutes {
                    Text("About \(UnitFormatter.minutes(minutes))").bodyFont(13).foregroundStyle(SlopTheme.muted)
                }
            }
            VStack(alignment: .leading, spacing: 12) {
                part(.warmup, title: String(localized: "Warmup"))
                if draft.isStrength {
                    ForEach((draft.strengthStructure?.blocks ?? []).indices, id: \.self) { index in
                        block(index, repeats: Binding(
                            get: { draft.strengthStructure?.blocks[safe: index]?.repeat ?? 1 },
                            set: { draft.strengthStructure?.blocks[index].repeat = $0 }
                        ), description: Binding(
                            get: { draft.strengthStructure?.blocks[safe: index]?.description },
                            set: { draft.strengthStructure?.blocks[index].description = $0 }
                        ), steps: Binding(
                            get: { draft.strengthStructure?.blocks[safe: index]?.steps ?? [] },
                            set: { draft.strengthStructure?.blocks[index].steps = $0 }
                        ))
                    }
                } else {
                    ForEach((draft.structure?.blocks ?? []).indices, id: \.self) { index in
                        block(index, repeats: Binding(
                            get: { draft.structure?.blocks[safe: index]?.repeat ?? 1 },
                            set: { draft.structure?.blocks[index].repeat = $0 }
                        ), description: Binding(
                            get: { draft.structure?.blocks[safe: index]?.description },
                            set: { draft.structure?.blocks[index].description = $0 }
                        ), steps: Binding(
                            get: { draft.structure?.blocks[safe: index]?.steps ?? [] },
                            set: { draft.structure?.blocks[index].steps = $0 }
                        ))
                    }
                }
                Button("Add Another Part", systemImage: "plus") {
                    withAnimation {
                        if draft.isStrength {
                            draft.strengthStructure?.blocks.append(.init(repeat: 3, steps: [.newExercise, .newRest]))
                        } else {
                            draft.structure?.blocks.append(.init(repeat: 1, steps: [WorkoutStep(durationSeconds: 300, purpose: "work")]))
                        }
                    }
                }
                .labelStyle(TightLabelStyle())
                .buttonStyle(OutlineButtonStyle())
                part(.cooldown, title: String(localized: "Cooldown"))
                if draft.isStrength { activityPicker }
            }
        }
    }

    private var activityPicker: some View {
        HStack(spacing: 4) {
            Text("Saved in Health as").bodyFont(15, weight: .bold)
            Spacer(minLength: 0)
            Picker("Saved in Health as", selection: Binding(
                get: { draft.strengthStructure?.activity ?? .traditional }, set: { draft.strengthStructure?.activity = $0 }
            )) {
                Text("Functional").tag(StrengthActivityType.functional)
                Text("Traditional").tag(StrengthActivityType.traditional)
                Text("Core").tag(StrengthActivityType.core)
            }
            .pickerStyle(.menu)
            .labelsHidden()
        }
        .padding(.leading, 14).padding(.trailing, 2)
        .frame(minHeight: 48)
        .slopOutlined()
    }

    /// The warm-up or cooldown, which can be left out.
    private func part(_ place: StepPlace, title: String) -> some View {
        let isOn = Binding(
            get: { hasStep(at: place) },
            set: { on in
                withAnimation {
                    if on {
                        if draft.isStrength { set(StrengthStep(durationSeconds: 300), at: place) }
                        else { set(WorkoutStep(durationSeconds: 600), at: place) }
                    } else { remove(place) }
                }
            }
        )
        return VStack(spacing: 0) {
            Toggle(title, isOn: isOn).bodyFont(15, weight: .bold).padding(.horizontal, 14).padding(.vertical, 8)
            if isOn.wrappedValue {
                Hairline()
                if draft.isStrength { row(strengthStep(at: place), at: place) } else { row(runStep(at: place), at: place) }
            }
        }
        .slopOutlined()
    }

    private func block<Step: EditableStep>(
        _ index: Int, repeats: Binding<Int>, description: Binding<String?>, steps: Binding<[Step]>
    ) -> some View {
        let blockCount = draft.isStrength ? draft.strengthStructure?.blocks.count ?? 0 : draft.structure?.blocks.count ?? 0
        return VStack(alignment: .leading, spacing: 0) {
            Stepper(value: repeats, in: 1...50) {
                Text(repeats.wrappedValue == 1 ? String(localized: "Once") : String(localized: "\(repeats.wrappedValue) times"))
                    .bodyFont(15, weight: .bold)
            }
            .accessibilityLabel("Repeats")
            .accessibilityValue("\(repeats.wrappedValue)")
            .padding(.horizontal, 14).padding(.vertical, 8)
            if let text = description.wrappedValue {
                // What the coach wrote about the set, to change or clear.
                Hairline()
                TextField("Description", text: Binding(get: { text }, set: { description.wrappedValue = $0 }), axis: .vertical)
                    .bodyFont(14)
                    .lineLimit(1...5)
                    .padding(.horizontal, 14).padding(.vertical, 10)
            }
            ForEach(Array(steps.wrappedValue.enumerated()), id: \.offset) { position, step in
                Hairline()
                row(step, at: .step(block: index, index: position))
                    .contextMenu {
                        Button("Duplicate", systemImage: "plus.square.on.square") { steps.wrappedValue.insert(step, at: position) }
                        if position > 0 {
                            Button("Move Up", systemImage: "arrow.up") { steps.wrappedValue.swapAt(position, position - 1) }
                        }
                        if position < steps.wrappedValue.count - 1 {
                            Button("Move Down", systemImage: "arrow.down") { steps.wrappedValue.swapAt(position, position + 1) }
                        }
                        if steps.wrappedValue.count > 1 {
                            Button("Delete", systemImage: "trash", role: .destructive) { steps.wrappedValue.remove(at: position) }
                        }
                    }
            }
            if let optional = draft.structure?.blocks[safe: index]?.optional, !draft.isStrength {
                Hairline()
                HStack {
                    Text("+\(optional.repeat) if \(optional.condition)").bodyFont(14).foregroundStyle(SlopTheme.secondary)
                    Spacer()
                    Button("Remove", systemImage: "xmark") { draft.structure?.blocks[index].optional = nil }
                        .labelStyle(.iconOnly).buttonStyle(GhostButtonStyle())
                }
                .padding(.leading, 14)
            }
            Hairline()
            HStack(spacing: 0) {
                Button(Step.addWork, systemImage: "plus") { withAnimation { steps.wrappedValue.append(.newWork) } }
                Button(Step.addRest, systemImage: "plus") { withAnimation { steps.wrappedValue.append(.newRest) } }
                Spacer(minLength: 0)
                if blockCount > 1 {
                    Button("Delete Part", systemImage: "trash") {
                        withAnimation {
                            if draft.isStrength { draft.strengthStructure?.blocks.remove(at: index) }
                            else { draft.structure?.blocks.remove(at: index) }
                        }
                    }
                    .labelStyle(.iconOnly)
                }
            }
            .labelStyle(TightLabelStyle())
            .buttonStyle(GhostButtonStyle(minHeight: 44))
            .padding(.horizontal, 4)
        }
        .slopOutlined()
    }

    /// Colored when it's what the workout is for, and gray when it's easy.
    private func row<Step: EditableStep>(_ step: Step, at place: StepPlace) -> some View {
        let isRest = !place.isPart && step.purpose == "recovery"
        return StepRow(
            title: step.title(units: units), detail: detail(of: step), kind: isRest ? Step.addRest : nil,
            tint: place.isPart || isRest ? SlopTheme.faint : draft.workoutType.tint, isQuiet: isRest
        ) { editing = place }
    }

    /// With what the athlete's zones are now.
    private func detail(of step: some EditableStep) -> String? {
        guard let run = step as? WorkoutStep else { return step.detail(units: units, isTreadmill: draft.isTreadmill) }
        return run.resolved(for: session?.athleteZones).detail(units: units, isTreadmill: draft.isTreadmill)
    }

    // MARK: Reaching a step

    private func hasStep(at place: StepPlace) -> Bool {
        switch place {
        case .warmup: draft.isStrength ? draft.strengthStructure?.warmup != nil : draft.structure?.warmup != nil
        case .cooldown: draft.isStrength ? draft.strengthStructure?.cooldown != nil : draft.structure?.cooldown != nil
        case .step: true
        }
    }

    private func runStep(at place: StepPlace) -> WorkoutStep {
        switch place {
        case .warmup: draft.structure?.warmup ?? WorkoutStep()
        case .cooldown: draft.structure?.cooldown ?? WorkoutStep()
        case .step(let block, let index): draft.structure?.blocks[safe: block]?.steps[safe: index] ?? WorkoutStep()
        }
    }

    private func strengthStep(at place: StepPlace) -> StrengthStep {
        switch place {
        case .warmup: draft.strengthStructure?.warmup ?? StrengthStep()
        case .cooldown: draft.strengthStructure?.cooldown ?? StrengthStep()
        case .step(let block, let index): draft.strengthStructure?.blocks[safe: block]?.steps[safe: index] ?? StrengthStep()
        }
    }

    private func set(_ step: WorkoutStep, at place: StepPlace) {
        switch place {
        case .warmup: draft.structure?.warmup = step
        case .cooldown: draft.structure?.cooldown = step
        case .step(let block, let index): draft.structure?.blocks[block].steps[index] = step
        }
    }

    private func set(_ step: StrengthStep, at place: StepPlace) {
        switch place {
        case .warmup: draft.strengthStructure?.warmup = step
        case .cooldown: draft.strengthStructure?.cooldown = step
        case .step(let block, let index): draft.strengthStructure?.blocks[block].steps[index] = step
        }
    }

    private func remove(_ place: StepPlace) {
        switch place {
        case .warmup:
            draft.structure?.warmup = nil
            draft.strengthStructure?.warmup = nil
        case .cooldown:
            draft.structure?.cooldown = nil
            draft.strengthStructure?.cooldown = nil
        case .step(let block, let index):
            if draft.isStrength { draft.strengthStructure?.blocks[block].steps.remove(at: index) }
            else { draft.structure?.blocks[block].steps.remove(at: index) }
        }
    }

    /// Nil for a block's last step, which can only go with its block.
    private func deletion(of place: StepPlace) -> (() -> Void)? {
        if case .step(let block, _) = place {
            let count = draft.isStrength
                ? draft.strengthStructure?.blocks[safe: block]?.steps.count : draft.structure?.blocks[safe: block]?.steps.count
            guard (count ?? 0) > 1 else { return nil }
        }
        return { withAnimation { remove(place) } }
    }

    // MARK: Done

    private var buttons: some View {
        HStack(spacing: WorkoutPageWidth.columnSpacing) {
            if isSplit { WorkoutHeadline(workout: named(draft.simplified)).frame(width: setupWidth, alignment: .leading) }
            finishButtons.frame(maxWidth: .infinity)
        }
        .padding(.vertical, 10)
        .modifier(pageWidth)
        .background(theme.ground)
        .overlay(alignment: .top) { Hairline() }
    }

    @ViewBuilder private var finishButtons: some View {
        if let onFinish, let finishTitle {
            Button(finishTitle) {
                guard let workout = finish() else { return }
                isFinishing = true
                Task {
                    defer { isFinishing = false }
                    await $error.capture("Couldn't change your plan") { try await onFinish(workout) }
                }
            }
            .buttonStyle(AccentButtonStyle())
            .disabled(isFinishing)
        } else if savedID == nil, WatchLink.isSupported {
            StartWorkoutButton(workout: draft, prepare: finish) {
                Button("Save", systemImage: "bookmark", action: save)
                    .buttonStyle(WorkoutButtonStyle(hue: draft.workoutType.hue, isSolid: false))
                    .fixedSize()
            }
        } else {
            Button("Save", action: save).buttonStyle(AccentButtonStyle())
        }
    }

    /// Called what the athlete named it, or else after its steps.
    private func named(_ workout: WorkoutTemplate) -> WorkoutTemplate {
        var workout = workout
        if workout.title.nonEmpty == nil { workout.title = draft.automaticTitle(units: units.units) }
        return workout
    }

    /// The draft as a workout, or nil after saying what's wrong with it.
    private func finish() -> WorkoutTemplate? {
        do { return try named(draft.simplified).validated() } catch {
            self.error = ErrorMessage("This workout isn't finished", error)
            return nil
        }
    }

    private func save() {
        guard let workout = finish() else { return }
        if let savedID {
            library.update(id: savedID, workout)
            leave()
        } else {
            // Back from the saved workout is the list, not the idea it began as.
            path = path.filter { $0 == .library } + [.detail(.saved(library.save(workout).id))]
        }
    }
}

/// Which step a sheet changes.
enum StepPlace: Identifiable, Hashable {
    case warmup, cooldown
    case step(block: Int, index: Int)

    var id: Self { self }
    /// The warm-up or cooldown, which is neither work nor rest.
    var isPart: Bool { if case .step = self { false } else { true } }
    var title: String {
        switch self {
        case .warmup: String(localized: "Warmup")
        case .cooldown: String(localized: "Cooldown")
        case .step: String(localized: "Step")
        }
    }
}

/// What both kinds of step need to be listed.
protocol EditableStep: Hashable {
    var purpose: String? { get }
    static var newWork: Self { get }
    static var newRest: Self { get }
    static var addWork: String { get }
    static var addRest: String { get }
    func title(units: UnitFormatter) -> String
    /// What else there is to know. Nil when the title says it all.
    func detail(units: UnitFormatter, isTreadmill: Bool) -> String?
}

extension WorkoutStep: EditableStep {
    static var newWork: WorkoutStep { WorkoutStep(durationSeconds: 180, purpose: "work") }
    static var newRest: WorkoutStep { WorkoutStep(durationSeconds: 90, purpose: "recovery") }
    static var addWork: String { String(localized: "Run") }
    static var addRest: String { String(localized: "Recovery") }

    func title(units: UnitFormatter) -> String { units.goal(of: self) ?? String(localized: "Until you end it") }

    /// "3:12–3:17 · Hard but controlled".
    func detail(units: UnitFormatter, isTreadmill: Bool) -> String? {
        [units.target(of: self, treadmill: isTreadmill), zoneRange == nil ? nil : zone?.name, cue?.nonEmpty]
            .compactMap(\.self).joined(separator: " · ").nonEmpty
    }
}

extension StrengthStep: EditableStep {
    static var newExercise: StrengthStep { newWork }
    static var newWork: StrengthStep { StrengthStep(name: String(localized: "Exercise"), reps: "10", purpose: "work") }
    static var newRest: StrengthStep { StrengthStep(durationSeconds: 60, purpose: "recovery") }
    static var addWork: String { String(localized: "Exercise") }
    static var addRest: String { String(localized: "Rest") }

    func title(units: UnitFormatter) -> String { name?.nonEmpty ?? amount(units: units) }
    func detail(units: UnitFormatter, isTreadmill: Bool) -> String? { name?.nonEmpty == nil ? nil : amount(units: units) }

    private func amount(units: UnitFormatter) -> String {
        reps?.nonEmpty.map { String(localized: "\($0) reps") }
            ?? units.goal(of: WorkoutStep(durationSeconds: durationSeconds)) ?? String(localized: "Until you end it")
    }
}

private struct StepRow: View {
    var title: String
    var detail: String?
    /// What it is, when that isn't plain from the workout.
    var kind: String?
    var tint: Color?
    var isQuiet = false
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                if let tint { RoundedRectangle(cornerRadius: 2).fill(tint).frame(width: 4).padding(.vertical, 10) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).bodyFont(15, weight: isQuiet ? .regular : .semibold)
                        .foregroundStyle(isQuiet ? SlopTheme.secondary : SlopTheme.ink)
                    if let detail { Text(detail).bodyFont(13).foregroundStyle(SlopTheme.muted) }
                }
                .multilineTextAlignment(.leading)
                .padding(.vertical, 8)
                Spacer(minLength: 0)
                if let kind { Text(kind).bodyFont(13).foregroundStyle(SlopTheme.muted) }
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .bold)).foregroundStyle(SlopTheme.faint)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .fixedSize(horizontal: false, vertical: true)
            .contentShape(.rect)
            .pointerHighlight(cornerRadius: 12)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Changes this step")
    }
}

/// A choice among a few, like the race distances.
struct Chip: View {
    var title: String
    var isOn: Bool
    var hue: Hue?
    var action: () -> Void
    @Environment(\.slop) private var theme

    init(_ title: String, isOn: Bool, hue: Hue? = nil, action: @escaping () -> Void) {
        (self.title, self.isOn, self.hue, self.action) = (title, isOn, hue, action)
    }

    var body: some View {
        Button(action: action) {
            // All of it takes taps, not just the words.
            Text(title)
                .bodyFont(14, weight: .semibold)
                .foregroundStyle(isOn ? hue?.text ?? theme.accent : SlopTheme.body)
                .padding(.horizontal, 12)
                .frame(minHeight: 40)
                .background(isOn ? hue?.pillBackground ?? theme.softTint : theme.panel, in: .rect(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(isOn ? (hue?.text ?? theme.accent).opacity(0.4) : SlopTheme.borderStrong))
                .contentShape(.rect(cornerRadius: 10))
                .pointerHighlight(cornerRadius: 10)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
