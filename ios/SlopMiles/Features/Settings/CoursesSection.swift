import CoreLocation
import SwiftUI

/// The athlete's tracks and measured courses, for the coach to plan runs by distance on (CoursesSection.tsx).
struct CoursesSection: View {
    let courses: [MeasuredCourse]

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @State private var editor: Editor?
    @State private var pendingDelete: MeasuredCourse?
    @State private var error: ErrorMessage?

    private struct Editor: Identifiable {
        /// Nil adds one.
        var course: MeasuredCourse?
        var id: String { course?.id ?? "new" }
    }

    var body: some View {
        SettingsSection(
            String(localized: "Tracks & Courses"),
            subtitle: session.hasCoach
                ? String(localized: "Your coach plans runs by distance only on a track or a course you measured. All other runs go by time.")
                : String(localized: "Tracks and routes you measured. The watch gets distances right on them.")
        ) {
            Button { editor = Editor() } label: {
                Label("Add", systemImage: "plus").labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: theme.accent))
        } content: {
            if courses.isEmpty {
                Text("No tracks or courses yet.").bodyFont(14).foregroundStyle(SlopTheme.muted)
            } else {
                VStack(spacing: 0) {
                    ForEach(courses) { course in
                        row(course)
                        if course.id != courses.last?.id { Hairline() }
                    }
                }
            }
        }
        .sheet(item: $editor) { CourseEditorSheet(course: $0.course) }
        .errorAlert($error)
    }

    private func row(_ course: MeasuredCourse) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(course.name).bodyFont(15, weight: .bold).foregroundStyle(SlopTheme.ink)
                Text(course.summary(units: units.units)).monoFont(12, weight: .regular).foregroundStyle(SlopTheme.body)
                if let notes = course.notes?.nonEmpty {
                    Text(notes).bodyFont(12).foregroundStyle(SlopTheme.muted).lineLimit(2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            Menu {
                Button("Edit", systemImage: "pencil") { editor = Editor(course: course) }
                Button("Delete", systemImage: "trash", role: .destructive) { pendingDelete = course }
            } label: {
                Image(systemName: "ellipsis").frame(width: 44, height: 44).contentShape(.rect)
            }
            .foregroundStyle(SlopTheme.muted)
            .accessibilityLabel("Options for \(course.name)")
            .confirmationDialog(
                "Delete \(course.name)?",
                isPresented: Binding(get: { pendingDelete?.id == course.id }, set: { if !$0 { pendingDelete = nil } }),
                titleVisibility: .visible
            ) {
                Button(course.isTrack ? "Delete Track" : "Delete Course", role: .destructive) {
                    Task { await $error.capture(course.isTrack ? "Couldn't delete track" : "Couldn't delete course") { try await session.deleteCourse(course) } }
                }
            } message: {
                Text(course.isTrack
                    ? session.hasCoach ? "Your watch won't find its lines any more. Your coach can still plan runs on a track."
                        : "Your watch won't find its lines any more. You can still plan runs on a track."
                    : session.hasCoach ? "Your coach won't plan new runs on it. Runs already planned there stay as they are."
                    : "You can't plan new runs on it. Runs already planned there stay as they are.")
            }
        }
        .padding(.vertical, 8)
    }
}

/// Adds or edits a track or course. Its points are saved by standing on them, or typed in.
struct CourseEditorSheet: View {
    let course: MeasuredCourse?

    private enum LengthUnit: String, CaseIterable {
        case mi, km, m
        var meters: Double {
            switch self {
            case .mi: 1609.344
            case .km: 1000
            case .m: 1
            }
        }
    }

    private struct SplitDraft: Identifiable {
        let id = UUID()
        var distance = ""
        var point = ""
    }

    /// The point being measured.
    private enum Spot: Hashable { case start, half, end, split(UUID) }

    @Environment(AppSession.self) private var session
    @Environment(\.units) private var units
    @Environment(\.slop) private var theme
    @Environment(\.dismiss) private var dismiss
    @State private var isTrack = false
    @State private var name = ""
    @State private var unit = LengthUnit.mi
    @State private var distance = ""
    @State private var isLoop = false
    @State private var start = ""
    /// The 200 m line of a track.
    @State private var half = ""
    @State private var end = ""
    @State private var splits: [SplitDraft] = []
    @State private var notes = ""
    @State private var measuring: Spot?
    @State private var measureTask: Task<Void, Never>?
    @State private var finder = PointFinder()
    @State private var initialSnapshot = ""
    @State private var isReady = false
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    private var formSnapshot: String {
        let splitText = splits.map { "\($0.distance)|\($0.point)" }.joined(separator: ";")
        return "\(isTrack)|\(name)|\(unit.rawValue)|\(distance)|\(isLoop)|\(start)|\(half)|\(end)|\(splitText)|\(notes)"
    }

    private var hasUnsavedChanges: Bool { isReady && formSnapshot != initialSnapshot }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if course == nil {
                        Picker("What to add", selection: $isTrack) {
                            Text("Measured Course").tag(false)
                            Text("400 m Track").tag(true)
                        }
                        .pickerStyle(.segmented)
                        .labelsHidden()
                        .disabled(measuring != nil)
                    }
                    FieldLabel(String(localized: "Name")) {
                        TextField(isTrack ? "High school track" : "River path mile", text: $name).textInputAutocapitalization(.words).slopField()
                    }
                    if !isTrack { distanceField }

                    Text("Stand on each point and tap its location button, or type its latitude and longitude.")
                        .bodyFont(13).foregroundStyle(SlopTheme.muted)
                    if isTrack { trackLines } else { coursePoints }

                    FieldLabel(session.hasCoach ? String(localized: "Notes for Your Coach") : String(localized: "Notes")) {
                        TextField(isTrack ? "Open to the public after 6 PM…" : "Flat and paved, busy on weekends…", text: $notes, axis: .vertical)
                            .lineLimit(2...6)
                            .slopField(minHeight: 72)
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .slopScreenBackground()
            .navigationTitle(isTrack ? (course == nil ? "Add Track" : "Edit Track") : course == nil ? "Add Course" : "Edit Course")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.disabled(isSaving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button { Task { await save() } } label: {
                        if isSaving { ProgressView() } else { Text(course == nil ? "Add" : "Save").bold() }
                    }
                    .disabled(isSaving || measuring != nil || name.nonEmpty == nil)
                }
            }
        }
        // Points already saved took a walk to get.
        .interactiveDismissDisabled(isSaving || measuring != nil || hasUnsavedChanges)
        .onAppear(perform: hydrate)
        .onDisappear {
            measureTask?.cancel()
            measureTask = nil
            finder.stop()
        }
        .errorAlert($error)
    }

    private var distanceField: some View {
        FieldLabel(String(localized: "Measured Distance")) {
            HStack(spacing: 10) {
                TextField(unit == .m ? "1000" : "1", text: $distance).keyboardType(.decimalPad).slopField()
                Picker("Unit", selection: Binding(get: { unit }, set: changeUnit)) {
                    ForEach(LengthUnit.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented)
                .frame(width: 150)
            }
        }
    }

    @ViewBuilder private var trackLines: some View {
        FieldLabel(String(localized: "Start Line")) { pointField(.start, text: $start, name: String(localized: "start line")) }
        FieldLabel(String(localized: "200 m Line")) { pointField(.half, text: $half, name: String(localized: "200 m line")) }
        if let start = Coordinate(text: start), let half = Coordinate(text: half) {
            let track = Track(name: name, start: start, half: half)
            if !track.looksStandard {
                Text("These lines are \(Int(track.gap.rounded())) m apart. On a 400 m track it's about 112 m, so check both points.")
                    .bodyFont(13).foregroundStyle(.orange)
            }
        }
    }

    @ViewBuilder private var coursePoints: some View {
        FieldLabel(isLoop ? String(localized: "Start and End") : String(localized: "Start")) {
            pointField(.start, text: $start, name: String(localized: "start"))
        }
        Toggle("It's a loop that ends where it starts", isOn: $isLoop).bodyFont(14)
        if !isLoop {
            FieldLabel(String(localized: "End")) { pointField(.end, text: $end, name: String(localized: "end")) }
        }

        FieldLabel(String(localized: "Split Marks (optional)")) {
            VStack(alignment: .leading, spacing: 10) {
                ForEach($splits) { $split in
                    HStack(spacing: 8) {
                        TextField(unit == .m ? "400" : "0.25", text: $split.distance)
                            .keyboardType(.decimalPad)
                            .slopField()
                            .frame(width: 84)
                            .accessibilityLabel("Split distance from the start, \(unit.rawValue)")
                        pointField(.split(split.id), text: $split.point, name: String(localized: "split"))
                        Button("Remove split", systemImage: "xmark") { splits.removeAll { $0.id == split.id } }
                            .labelStyle(.iconOnly)
                            .foregroundStyle(SlopTheme.muted)
                            .disabled(measuring != nil)
                    }
                }
                Button { splits.append(SplitDraft()) } label: {
                    Label("Add Split", systemImage: "plus").labelStyle(TightLabelStyle(iconColor: theme.accent))
                }
                .buttonStyle(OutlineButtonStyle(compact: true))
            }
        }
    }

    private func pointField(_ spot: Spot, text: Binding<String>, name: String) -> some View {
        HStack(spacing: 8) {
            TextField("41.88032, -87.62345", text: text)
                .keyboardType(.numbersAndPunctuation)
                .autocorrectionDisabled()
                .slopField()
            Button {
                if measuring == spot {
                    measureTask?.cancel()
                    measureTask = nil
                    finder.stop()
                    measuring = nil
                } else {
                    measureTask?.cancel()
                    measureTask = Task { await measure(spot, into: text) }
                }
            } label: {
                Group {
                    if measuring == spot { ProgressView() } else { Image(systemName: "location.fill") }
                }
                .frame(width: 44, height: 44)
                .contentShape(.rect)
            }
            .foregroundStyle(theme.accent)
            .disabled(measuring != nil && measuring != spot)
            .accessibilityLabel(measuring == spot ? "Cancel locating \(name)" : "Use my location for the \(name)")
        }
    }

    private func measure(_ spot: Spot, into text: Binding<String>) async {
        measuring = spot
        defer {
            if measuring == spot { measuring = nil }
            measureTask = nil
        }
        do {
            text.wrappedValue = try await finder.find().text
        } catch is CancellationError {
            return
        } catch {
            self.error = ErrorMessage("Couldn't save this point", error)
        }
    }

    private func meters(_ text: String) -> Double? {
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return nil }
        let normalized: String
        if trimmed.firstMatch(of: /^\d{1,3}(,\d{3})+(\.\d+)?$/) != nil {
            normalized = trimmed.replacingOccurrences(of: ",", with: "")
        } else if trimmed.contains(".") {
            normalized = trimmed
        } else {
            normalized = trimmed.replacingOccurrences(of: ",", with: ".")
        }
        guard let value = Double(normalized), value.isFinite, value > 0 else { return nil }
        let meters = value * unit.meters
        return meters.isFinite && meters > 0 ? meters : nil
    }

    private static func text(_ meters: Double, in unit: LengthUnit) -> String {
        let scale = unit == .m ? 10.0 : 1000
        let value = (meters / unit.meters * scale).rounded() / scale
        guard value.isFinite else { return "" }
        if value == value.rounded(), value >= 0, value < Double(Int.max) { return String(Int(value)) }
        return String(value)
    }

    private func changeUnit(_ next: LengthUnit) {
        if let meters = meters(distance) { distance = Self.text(meters, in: next) }
        for index in splits.indices {
            if let meters = meters(splits[index].distance) { splits[index].distance = Self.text(meters, in: next) }
        }
        unit = next
    }

    private func hydrate() {
        guard !isReady else { return }
        isReady = true
        defer { initialSnapshot = formSnapshot }
        unit = units.units == .mi ? .mi : .km
        guard let course else { return }
        isTrack = course.isTrack
        half = course.savedTrack?.half.text ?? ""
        // A round number of quarter miles or kilometers, or else meters.
        let quarters = course.distanceMeters / unit.meters * 4
        if abs(quarters - quarters.rounded()) / 4 * unit.meters >= 1 { unit = .m }
        name = course.name
        distance = Self.text(course.distanceMeters, in: unit)
        isLoop = course.course.isLoop
        start = course.start.text
        end = course.end.text
        splits = course.splits.map { SplitDraft(distance: Self.text($0.meters, in: unit), point: $0.point.text) }
        notes = course.notes ?? ""
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        await $error.capture(isTrack ? "Couldn't save track" : "Couldn't save course") {
            if isTrack {
                guard let start = Coordinate(text: start), let half = Coordinate(text: half) else { throw CourseError.noLine }
                try await session.saveCourse(CourseDraft(track: Track(name: name, start: start, half: half), notes: notes), id: course?.id)
                return dismiss()
            }
            guard let length = meters(distance) else { throw CourseError.noDistance }
            guard let start = Coordinate(text: start) else { throw CourseError.noPoint }
            guard let end = isLoop ? start : Coordinate(text: end) else { throw CourseError.noPoint }
            let splits = try splits.map { split in
                guard let at = meters(split.distance), let point = Coordinate(text: split.point) else { throw CourseError.badSplit }
                return Course.Split(meters: at, latitude: point.latitude, longitude: point.longitude)
            }
            // The server checks that the points and distances fit each other.
            try await session.saveCourse(
                CourseDraft(name: name, distanceMeters: length, start: start, end: end, splits: splits, notes: notes), id: course?.id
            )
            dismiss()
        }
    }
}

private enum CourseError: LocalizedError {
    case noDistance, noPoint, noLine, badSplit, denied, noFix

    var errorDescription: String? {
        switch self {
        case .noDistance: String(localized: "Enter the distance you measured.")
        case .noPoint: String(localized: "Set the start and end points.")
        case .noLine: String(localized: "Set the start line and the 200 m line.")
        case .badSplit: String(localized: "Every split needs its distance from the start and a point.")
        case .denied: String(localized: "Turn on Location for SlopMiles in Settings, with Precise Location.")
        case .noFix: String(localized: "GPS isn't sure enough yet. Wait a little in the open and try again.")
        }
    }
}

/// Finds where the phone is by averaging fixes while the athlete stands still.
@Observable
private final class PointFinder: NSObject, CLLocationManagerDelegate {
    @ObservationIgnored private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.activityType = .fitness
    }

    func find() async throws -> Coordinate {
        if manager.authorizationStatus == .notDetermined {
            manager.requestWhenInUseAuthorization()
            while manager.authorizationStatus == .notDetermined { try await Task.sleep(for: .milliseconds(300)) }
        }
        guard [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus),
              manager.accuracyAuthorization == .fullAccuracy else { throw CourseError.denied }
        manager.startUpdatingLocation()
        defer { stop() }
        var fixes: [Coordinate] = []
        var seen = Date.now
        // Ten seconds of good fixes, with a while to get the first.
        for _ in 0..<50 where fixes.count < 10 {
            try await Task.sleep(for: .milliseconds(500))
            guard let fix = manager.location, fix.timestamp > seen, (0...15).contains(fix.horizontalAccuracy) else { continue }
            seen = fix.timestamp
            fixes.append(Coordinate(latitude: fix.coordinate.latitude, longitude: fix.coordinate.longitude))
        }
        guard fixes.count >= 4, let point = Coordinate.average(fixes) else { throw CourseError.noFix }
        return point
    }

    func stop() { manager.stopUpdatingLocation() }

    nonisolated func locationManager(_: CLLocationManager, didUpdateLocations _: [CLLocation]) {}
    nonisolated func locationManager(_: CLLocationManager, didFailWithError _: any Error) {}
}
