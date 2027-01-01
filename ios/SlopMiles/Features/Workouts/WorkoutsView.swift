import SwiftUI
import UniformTypeIdentifiers

/// Where the screens below the workouts list go.
enum WorkoutRoute: Hashable {
    /// The list itself, from Training.
    case library
    case detail(WorkoutSource)
    /// A new workout, or a change of a saved one.
    case editor(WorkoutTemplate, savedID: String?)
}

/// Which workout a screen shows. A saved one is looked up, so it's always the latest.
enum WorkoutSource: Hashable {
    case saved(String)
    case recent(RecentWorkout)
    case starter(WorkoutTemplate)
}

extension View {
    /// Goes on every stack that has `WorkoutsView` in it.
    func workoutDestinations(path: Binding<[WorkoutRoute]>) -> some View {
        navigationDestination(for: WorkoutRoute.self) { route in
            switch route {
            case .library: WorkoutsView(path: path)
            case .detail(let source): WorkoutDetailView(source: source, path: path)
            case .editor(let workout, let savedID): WorkoutEditorView(workout: workout, savedID: savedID, path: path)
            }
        }
    }
}

/// Keeps a workout's page, and a bar below it, to the same centered width: its steps, with room beside what the
/// workout is.
struct WorkoutPageWidth: ViewModifier {
    static let aside: CGFloat = 300
    static let columnSpacing: CGFloat = 32

    var isSplit: Bool
    /// How wide what's beside the steps is, which larger text makes wider.
    var aside: CGFloat

    func body(content: Content) -> some View {
        content
            .frame(maxWidth: isSplit ? aside + Self.columnSpacing + 640 : 640)
            .padding(.horizontal, isSplit ? 32 : 16)
            .frame(maxWidth: .infinity)
    }
}

/// The athlete's own workouts: saved, started lately, and a few to begin with.
struct WorkoutsView: View {
    @Binding var path: [WorkoutRoute]
    @Environment(WorkoutLibrary.self) private var library
    @Environment(AppModel.self) private var model
    @Environment(\.slop) private var theme
    @State private var isImporting = false
    @State private var error: ErrorMessage?
    /// With room, the athlete's own workouts sit beside the ideas.
    @State private var isSplit = UIDevice.current.userInterfaceIdiom == .pad

    var body: some View {
        ScrollView {
            let columns = isSplit
                ? AnyLayout(HStackLayout(alignment: .top, spacing: WorkoutPageWidth.columnSpacing))
                : AnyLayout(VStackLayout(alignment: .leading, spacing: 28))
            columns {
                own.frame(maxWidth: .infinity, alignment: .leading)
                ideas.frame(maxWidth: .infinity, alignment: .leading)
            }
            .readableWidth(isSplit ? 640 * 2 + WorkoutPageWidth.columnSpacing : .infinity)
            // In line with the title above.
            .padding(.horizontal, isSplit ? 20 : 16)
            .padding(.vertical, 16)
        }
        .measuresSplit($isSplit)
        .slopScreenBackground()
        .navigationTitle("Workouts")
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button("Import", systemImage: "square.and.arrow.down") { isImporting = true }
                    .accessibilityHint("Opens a workout or week that someone sent you")
            }
        }
        .fileImporter(isPresented: $isImporting, allowedContentTypes: [.json]) { result in
            switch result {
            case .success(let url): model.openedFile = url
            case .failure(let failure): error = ErrorMessage("Couldn't open the file", failure)
            }
        }
        .errorAlert($error)
        .alert("Workouts", isPresented: Binding(get: { library.problem != nil }, set: { if !$0 { library.problem = nil } })) {
        } message: { Text(library.problem ?? "") }
    }

    private var own: some View {
        VStack(alignment: .leading, spacing: 28) {
            Button { path.append(.editor(.new(.easy), savedID: nil)) } label: {
                Label("Build a Workout", systemImage: "plus")
            }
            .buttonStyle(AccentButtonStyle())

            if !library.saved.isEmpty {
                WorkoutListSection(String(localized: "Saved")) {
                    ForEach(library.saved) { row($0.workout, .saved($0.id)) }
                }
            }
            if !library.recent.isEmpty {
                WorkoutListSection(String(localized: "Recent")) {
                    ForEach(library.recent) { row($0.workout, .recent($0)) }
                }
            }
            if isSplit, library.saved.isEmpty, library.recent.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    SectionHeading(title: String(localized: "Saved"))
                    Text("Workouts you save show up here.").bodyFont(14).foregroundStyle(SlopTheme.muted)
                }
            }
        }
    }

    private var ideas: some View {
        VStack(alignment: .leading, spacing: 28) {
            WorkoutListSection(String(localized: "Ideas"), subtitle: String(localized: "Start one as it is, or make it your own.")) {
                ForEach(WorkoutTemplate.starters, id: \.self) { row($0, .starter($0)) }
            }
            if case .local = model.phase {
                Button("I have a SlopMiles server") { model.showsConnect = true }
                    .buttonStyle(GhostButtonStyle(color: SlopTheme.muted))
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private func row(_ workout: WorkoutTemplate, _ source: WorkoutSource) -> some View {
        NavigationLink(value: WorkoutRoute.detail(source)) { WorkoutRow(workout: workout) }
            .buttonStyle(.plain)
    }
}

/// A heading over an outlined list.
struct WorkoutListSection<Rows: View>: View {
    var title: String
    var subtitle: String?
    @ViewBuilder var rows: Rows

    init(_ title: String, subtitle: String? = nil, @ViewBuilder rows: () -> Rows) {
        (self.title, self.subtitle, self.rows) = (title, subtitle, rows())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeading(title: title, subtitle: subtitle)
            VStack(spacing: 0) {
                Group(subviews: rows) { subviews in
                    ForEach(subviews) { subview in
                        if subview.id != subviews.first?.id { Hairline() }
                        subview
                    }
                }
            }
            .slopOutlined()
        }
    }
}

struct WorkoutRow: View {
    var workout: WorkoutTemplate
    /// What a tap does. Nil for a row that only shows the workout.
    var symbol: String? = "chevron.right"

    var body: some View {
        HStack(spacing: 12) {
            WorkoutHeadline(workout: workout)
            Spacer(minLength: 0)
            if let symbol {
                Image(systemName: symbol).font(.system(size: 12, weight: .bold)).foregroundStyle(SlopTheme.faint)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .contentShape(.rect)
        .pointerHighlight(cornerRadius: 12)
        .accessibilityElement(children: .combine)
    }
}

/// A workout's name, its type and how much there is to do.
struct WorkoutHeadline: View {
    var workout: WorkoutTemplate
    @Environment(\.units) private var units
    @Environment(AppSession.self) private var session: AppSession?

    var body: some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 2).fill(workout.workoutType.tint).frame(width: 4, height: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(workout.title).bodyFont(15, weight: .bold).foregroundStyle(SlopTheme.ink)
                    .multilineTextAlignment(.leading)
                let facts = session.resolved(workout).facts(units: units, courseName: session?.courseName(of: workout))
                Text("\(Text(workout.workoutType.label).bold().foregroundStyle(workout.workoutType.hue.text)) \(facts.map { "· \($0)" }.joined(separator: " "))")
                    .bodyFont(12).foregroundStyle(SlopTheme.muted)
            }
        }
    }
}

extension AppSession {
    func course(of workout: WorkoutTemplate) -> Course? {
        workout.courseId.flatMap { id in courses?.first { $0.id == id && !$0.isTrack }?.course }
    }

    func courseName(of workout: WorkoutTemplate) -> String? { course(of: workout)?.name }
}

extension AppSession? {
    /// With what the athlete's zones are now.
    func resolved(_ workout: WorkoutTemplate) -> WorkoutTemplate {
        self.map { workout.resolved(for: $0.athleteZones) } ?? workout
    }
}

/// One workout and its steps, and the button that starts it.
struct WorkoutDetailView: View {
    var source: WorkoutSource
    @Binding var path: [WorkoutRoute]
    @Environment(WorkoutLibrary.self) private var library
    @Environment(AppSession.self) private var session: AppSession?
    @Environment(\.units) private var units
    @State private var confirmsDelete = false
    @State private var isPlanning = false
    /// Saved from here, for the checkmark.
    @State private var hasSaved = false
    /// With room, what the workout is sits beside its steps, as in the editor.
    @State private var isSplit = UIDevice.current.userInterfaceIdiom == .pad
    @ScaledMetric(relativeTo: .body) private var asideWidth = WorkoutPageWidth.aside

    private var savedID: String? { if case .saved(let id) = source { id } else { nil } }
    private var workout: WorkoutTemplate? {
        switch source {
        case .saved(let id): library.saved(id: id)?.workout
        case .recent(let recent): recent.workout
        case .starter(let workout): workout
        }
    }

    var body: some View {
        // Nil for a moment while the screen closes after a delete, or when another device deleted it.
        if let workout {
            ScrollView {
                let columns = isSplit
                    ? AnyLayout(HStackLayout(alignment: .top, spacing: WorkoutPageWidth.columnSpacing))
                    : AnyLayout(VStackLayout(alignment: .leading, spacing: 24))
                columns {
                    VStack(alignment: .leading, spacing: 24) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(workout.title).displayFont(26).accessibilityAddTraits(.isHeader)
                            let facts = session.resolved(workout).facts(units: units, courseName: session?.courseName(of: workout))
                            Text("\(Text(workout.workoutType.label).bold().foregroundStyle(workout.workoutType.hue.text)) \(facts.map { "· \($0)" }.joined(separator: " "))")
                                .bodyFont(14).foregroundStyle(SlopTheme.muted)
                        }
                        if WatchLink.isSupported {
                            StartWorkoutButton(workout: workout, savedID: savedID) { EmptyView() }
                        } else if canPlan {
                            addToDayButton.buttonStyle(AccentButtonStyle())
                        }
                        if isSplit { actions(workout) }
                    }
                    .frame(width: isSplit ? asideWidth : nil, alignment: .leading)
                    VStack(alignment: .leading, spacing: 24) {
                        WorkoutSteps(workout: workout)
                        if !isSplit { actions(workout) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.vertical, 16)
                .modifier(WorkoutPageWidth(isSplit: isSplit, aside: asideWidth))
            }
            .measuresSplit($isSplit)
            .slopScreenBackground()
            .sheet(isPresented: $isPlanning) { AddToDaySheet(workout: workout, savedID: savedID) }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    ShareLink(item: WorkoutFile(workout), preview: SharePreview(workout.title))
                }
            }
        } else {
            MascotEmptyState(String(localized: "This workout was deleted")).slopScreenBackground()
        }
    }

    private var canPlan: Bool { session?.canEditPlan == true }

    private var addToDayButton: some View {
        Button("Add to a Day", systemImage: "calendar.badge.plus") { isPlanning = true }
    }

    private func actions(_ workout: WorkoutTemplate) -> some View {
        FlowLayout(spacing: 8, lineSpacing: 8) {
            // Without a watch to start it on, it's the main button above.
            if canPlan, WatchLink.isSupported { addToDayButton }
            if let savedID {
                Button("Edit", systemImage: "pencil") { path.append(.editor(workout, savedID: savedID)) }
                Button("Duplicate", systemImage: "plus.square.on.square") {
                    var copy = workout
                    copy.title = String(String(localized: "\(workout.title) copy").prefix(WorkoutTemplate.Limits.title))
                    let saved = library.save(copy)
                    path.append(.detail(.saved(saved.id)))
                }
                Button("Delete", systemImage: "trash", role: .destructive) { confirmsDelete = true }
                    .confirmationDialog("Delete “\(workout.title)”?", isPresented: $confirmsDelete, titleVisibility: .visible) {
                        Button("Delete", role: .destructive) {
                            path.removeAll { $0 == .detail(source) }
                            library.delete(id: savedID)
                        }
                    }
            } else {
                Button(hasSaved ? "Saved" : "Save", systemImage: hasSaved ? "checkmark" : "bookmark") {
                    library.save(workout)
                    hasSaved = true
                }
                .disabled(hasSaved)
                .sensoryFeedback(.success, trigger: hasSaved)
                Button("Change", systemImage: "pencil") { path.append(.editor(workout, savedID: nil)) }
                if case .recent(let recent) = source {
                    Button("Remove", systemImage: "trash", role: .destructive) {
                        path.removeAll { $0 == .detail(source) }
                        library.deleteRecent(id: recent.id)
                    }
                }
            }
        }
        .labelStyle(TightLabelStyle())
        .buttonStyle(OutlineButtonStyle())
    }
}

/// The steps in the order they're done, and how to do each exercise.
struct WorkoutSteps: View {
    var workout: WorkoutTemplate
    @Environment(AppSession.self) private var session: AppSession?
    @Environment(\.units) private var units

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionHeading(title: String(localized: "Steps"))
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(session.resolved(workout).lines(units: units.units).enumerated()), id: \.offset) { index, line in
                    if index > 0 { Hairline() }
                    Text(line).bodyFont(15).foregroundStyle(SlopTheme.body).padding(.vertical, 10)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .slopOutlined()
            ForEach(Array(descriptions.enumerated()), id: \.offset) { _, exercise in
                Text("\(Text(exercise.name).bold().foregroundStyle(SlopTheme.ink)): \(exercise.text)")
                    .bodyFont(13).foregroundStyle(SlopTheme.secondary)
            }
        }
    }

    private var descriptions: [(name: String, text: String)] {
        (workout.strengthStructure?.blocks ?? []).flatMap(\.steps).compactMap { step in
            guard let name = step.name, let text = step.description?.nonEmpty else { return nil }
            return (name, text)
        }
    }
}

/// Starts a workout by itself on the watch, or says what's missing to do that.
struct StartWorkoutButton<Leading: View>: View {
    var workout: WorkoutTemplate
    var savedID: String?
    /// Checks and finishes the workout first. Nil when it can't be started as it is.
    var prepare: (() -> WorkoutTemplate?)?
    /// Another button, before it.
    @ViewBuilder var leading: Leading
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(WorkoutLibrary.self) private var library
    @Environment(AppSession.self) private var session: AppSession?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            let row = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
            row {
                leading
                Button {
                    guard let workout = prepare.map({ $0() }) ?? workout else { return }
                    WatchStarter.shared.open(session.resolved(workout).watchPlan(
                        date: session?.today ?? DateFormatting.today(in: .current), course: session?.course(of: workout)
                    ))
                    library.markStarted(workout, savedID: savedID)
                } label: {
                    Label("Start on Apple Watch", systemImage: "applewatch")
                }
                .buttonStyle(WorkoutButtonStyle(hue: workout.workoutType.hue, isFullWidth: true))
                .disabled(obstacle != nil)
                .accessibilityHint("Gets your watch ready. Nothing is recorded until you start.")
            }
            if let obstacle { Text(obstacle).bodyFont(12).foregroundStyle(SlopTheme.muted) }
        }
    }

    private var obstacle: String? {
        if LiveWorkoutStore.shared.workout != nil { return String(localized: "Finish the workout that's going on first.") }
        return switch WatchLink.shared.status {
        case .noWatch: String(localized: "To start workouts, pair an Apple Watch with this iPhone.")
        case .notInstalled: String(localized: "Install SlopMiles on your watch from the Watch app on this iPhone to start workouts.")
        case .waiting, .sent: nil
        }
    }
}

/// What's in a workout file, before it's saved.
struct WorkoutImportSheet: View {
    var workout: WorkoutTemplate
    @Environment(WorkoutLibrary.self) private var library
    @Environment(AppSession.self) private var session: AppSession?
    @Environment(\.units) private var units
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(workout.title).displayFont(26)
                        Text(([workout.workoutType.label] + session.resolved(workout).facts(units: units)).joined(separator: " · "))
                            .bodyFont(14).foregroundStyle(SlopTheme.muted)
                    }
                    WorkoutSteps(workout: workout)
                    if hasTargets {
                        Text("Zones, such as Easy or Z2, use your own VDOT and heart rate. Other paces and heart rates are the sender's.")
                            .bodyFont(13).foregroundStyle(SlopTheme.secondary)
                    }
                }
                .padding(16)
            }
            .slopScreenBackground()
            .navigationTitle("Import Workout")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        library.save(workout)
                        dismiss()
                    }
                    .bold()
                }
            }
        }
    }

    private var hasTargets: Bool {
        guard let structure = workout.structure else { return workout.targetPaceDescription != nil || workout.targetHrZone != nil }
        return ([structure.warmup, structure.cooldown].compactMap(\.self) + structure.blocks.flatMap(\.steps))
            .contains { $0.minSpeedMps != nil || $0.minHeartrate != nil || $0.zone != nil }
    }
}
