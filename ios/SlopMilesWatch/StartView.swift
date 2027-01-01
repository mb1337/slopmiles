import SwiftUI

/// Today's workouts, where to run them, and the button that starts one.
struct StartView: View {
    @Environment(RunSession.self) private var run
    @Environment(PhoneLink.self) private var phone
    @Environment(TrackStore.self) private var tracks
    @Environment(LocationFeed.self) private var location
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now
    @State private var idleGPSStop: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            List {
                let today = phone.todaysPlans(now: now)
                let later = phone.laterPlans(now: now)
                ForEach(today) { plan in
                    NavigationLink(value: plan) { PlanRow(plan: plan) }
                        .swipeActions { SkipButton(plan: plan) }
                }
                let saved = phone.saved
                if today.isEmpty, !later.isEmpty || saved.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Nothing planned today").font(.headline)
                        if later.isEmpty {
                            Text("Open SlopMiles on your iPhone to send your workouts.").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                if today.isEmpty, later.isEmpty {
                    // Without a plan, the athlete's own workouts are what the app is for.
                    if !saved.isEmpty {
                        Section("Workouts") {
                            ForEach(saved) { plan in
                                NavigationLink(value: plan) { PlanRow(plan: plan) }
                            }
                        }
                    }
                } else if !saved.isEmpty {
                    NavigationLink { SavedView() } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("My Workouts").font(.headline)
                            Text(saved.count == 1 ? "1 workout" : "\(saved.count) workouts").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                if let next = later.first {
                    NavigationLink { LaterView() } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Coming Up").font(.headline)
                            Text("\(PhoneLink.dayName(next.date, now: now)): \(next.title)").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                Section("Quick Start") {
                    Button { Task { await run.prepare(plan: nil, units: phone.units) } } label: {
                        Label {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("Easy Run")
                                GPSStatus()
                                RouteWarning()
                            }
                        } icon: { Image(systemName: "figure.run") }
                    }
                    Button { Task { await run.prepare(plan: nil, units: phone.units, on: .treadmill) } } label: {
                        Label("Easy Treadmill", systemImage: "figure.run.treadmill")
                    }
                }
            }
            .navigationTitle {
                HStack(spacing: 5) {
                    Image("Mascot-\((phone.book?.theme ?? .tangerine).rawValue)")
                        .resizable()
                        .scaledToFit()
                        .frame(width: 20, height: 20)
                        .clipShape(.rect(cornerRadius: 20 * 0.24, style: .continuous))
                        .accessibilityHidden(true)
                    Text("SlopMiles").foregroundStyle(Color.slop)
                }
            }
            .navigationDestination(for: WatchPlan.self) { WatchPlanView(plan: $0) }
        }
        // Pre-warm GPS while active so an outdoor run locks quickly, keeping a 30 s grace window across
        // brief wrist-down (`.inactive`) without draining battery indefinitely when idle.
        .onChange(of: scenePhase, initial: true) { _, scene in
            idleGPSStop?.cancel()
            idleGPSStop = nil
            if scene == .active {
                now = .now
                location.start()
            } else if scene == .inactive, run.phase == .idle {
                idleGPSStop = Task {
                    try? await Task.sleep(for: .seconds(30))
                    guard !Task.isCancelled, run.phase == .idle else { return }
                    location.stop()
                }
            } else if scene == .background, run.phase == .idle {
                location.stop()
            }
        }
        .onDisappear {
            idleGPSStop?.cancel()
            idleGPSStop = nil
        }
        .alert(run.errorTitle, isPresented: Binding(get: { run.error != nil }, set: { if !$0 { run.error = nil } })) {
        } message: { Text(run.error ?? "") }
    }
}

/// The workouts after today, for when the athlete wants to do one early.
private struct LaterView: View {
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        List(phone.laterPlans()) { plan in
            NavigationLink { WatchPlanView(plan: plan) } label: { PlanRow(plan: plan, showsDay: true) }
        }
        .themedTitle(Text("Coming Up"))
    }
}

/// The athlete's own workouts, on a day that also has a plan.
private struct SavedView: View {
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        List(phone.saved) { plan in
            NavigationLink { WatchPlanView(plan: plan) } label: { PlanRow(plan: plan) }
        }
        .themedTitle(Text("My Workouts"))
    }
}

/// Whether GPS is ready, and what to do when it's off.
struct GPSStatus: View {
    @Environment(LocationFeed.self) private var location

    var body: some View {
        Text(location.isDenied ? "Location is off, so there's no route. Turn it on for SlopMiles in the watch's Settings."
            : location.isReady ? "GPS ready" : "Finding GPS…")
            .font(.footnote)
            .foregroundStyle(location.isDenied ? .orange : location.isReady ? .green : .secondary)
    }
}

/// Says so when Health won't save the route. Without GPS there is none, which `GPSStatus` says.
struct RouteWarning: View {
    /// One line, where the Start button has to stay in view.
    var isShort = false
    @Environment(RunSession.self) private var run
    @Environment(LocationFeed.self) private var location

    var body: some View {
        if run.isRouteOff, !location.isDenied {
            Text(isShort ? "Health can't save your route"
                : "Health can't save your route. Turn on Workout Routes in Settings → Health → Apps → SlopMiles.")
                .font(.footnote).foregroundStyle(.orange)
                .lineLimit(isShort ? 1 : nil).minimumScaleFactor(isShort ? 0.7 : 1)
        }
    }
}

private struct WatchPlanView: View {
    var plan: WatchPlan

    var body: some View {
        switch plan {
        case .run(let plan): PlanView(plan: plan)
        case .strength(let plan): StrengthPlanView(plan: plan)
        }
    }
}

private struct PlanRow: View {
    var plan: WatchPlan
    var showsDay = false
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(plan.title).font(.headline)
                Text(facts).font(.footnote).foregroundStyle(.secondary)
            }
            if phone.isDone(plan) {
                Spacer()
                Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).accessibilityLabel("Done")
            } else if phone.isSkipped(plan) {
                Spacer()
                Image(systemName: "forward.end.fill").foregroundStyle(.secondary).accessibilityLabel("Skipped")
            }
        }
    }

    private var facts: String {
        let facts: [String?] = switch plan {
        case .run(let plan): [
            plan.minutes > 0 ? RunFormat.minutes(plan.minutes)
                : plan.meters > 0 ? UnitFormatter(units: phone.units).distance(meters: plan.meters) : nil,
            plan.isTreadmill ? String(localized: "Treadmill") : plan.isTrack ? String(localized: "Track") : plan.course?.name,
            plan.optionalRepeats > 0 ? String(localized: "+\(plan.optionalRepeats) optional") : nil,
        ]
        case .strength(let plan): [
            plan.minutes.map(RunFormat.minutes),
            setCount(of: plan),
        ]
        }
        return ([showsDay ? PhoneLink.dayName(plan.date) : nil] + facts).compactMap(\.self).joined(separator: " · ")
    }

    private func setCount(of plan: StrengthPlan) -> String {
        let count = plan.setCount
        return count == 1 ? String(localized: "1 set") : String(localized: "\(count) sets")
    }
}

/// Skips a planned workout, or plans it again.
private struct SkipButton: View {
    var plan: WatchPlan
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        if phone.isSkipped(plan) {
            Button("Undo Skip", systemImage: "arrow.uturn.backward") { phone.setSkipped(plan, false) }
        } else if phone.canSkip(plan) {
            Button("Skip Workout", systemImage: "forward.end.fill") { phone.setSkipped(plan, true) }
        }
    }
}

/// Why this may not be the workout to start now.
private struct PlanNote: View {
    var plan: WatchPlan
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        if let note { Text(note).font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear) }
    }

    private var note: String? {
        if phone.isDone(plan) {
            if case .run = plan { return String(localized: "You've already done this run") }
            return String(localized: "You've already done this workout")
        }
        if phone.isSkipped(plan) { return String(localized: "You skipped this workout") }
        guard plan.date > PhoneLink.day(of: .now) else { return nil }
        return String(localized: "Planned: \(PhoneLink.dayName(plan.date))")
    }
}

/// One planned strength workout and its steps.
struct StrengthPlanView: View {
    var plan: StrengthPlan
    @Environment(RunSession.self) private var run

    var body: some View {
        List {
            Button { Task { await run.prepare(strength: plan.toStart) } } label: {
                Label("Get Ready", systemImage: "dumbbell.fill").frame(maxWidth: .infinity)
            }
            .listItemTint(.slop)
            .handGestureShortcut(.primaryAction)
            PlanNote(plan: .strength(plan))
            Section("Steps") {
                ForEach(Array(StrengthFormat.lines(of: plan.structure).enumerated()), id: \.offset) { _, line in
                    Text(line).font(.footnote)
                }
            }
            SkipButton(plan: .strength(plan))
        }
        .themedTitle(Text(plan.title))
    }
}

/// One planned run: its steps, and road, track, course or treadmill.
struct PlanView: View {
    enum Place: Hashable { case road, track, course, treadmill }

    var plan: RunPlan
    @Environment(RunSession.self) private var run
    @Environment(PhoneLink.self) private var phone
    @Environment(TrackStore.self) private var tracks
    @Environment(LocationFeed.self) private var location
    @State private var chosen: Place?

    /// Where the runner is, until they say otherwise.
    private var place: Place {
        if let chosen { return chosen }
        if plan.isTreadmill { return .treadmill }
        if plan.course != nil { return .course }
        return plan.suitsTrack && (track != nil || !tracks.tracks.isEmpty) ? .track : .road
    }

    private var track: Track? { tracks.track(for: plan, near: location.recentPoint) }
    private var canAutoTrack: Bool { !plan.isTreadmill && track == nil && plan.suitsTrack && !tracks.tracks.isEmpty }

    var body: some View {
        @Bindable var tracks = tracks
        List {
            Button {
                let selected: RunSession.Surface? = if chosen == nil || (chosen == .track && track == nil) { nil } else { surface }
                Task { await run.prepare(plan: plan.toStart, units: phone.units, on: selected) }
            } label: {
                Label("Get Ready", systemImage: "figure.run").frame(maxWidth: .infinity)
            }
            .listItemTint(.slop)
            .handGestureShortcut(.primaryAction)

            PlanNote(plan: .run(plan))
            if place != .treadmill {
                VStack(alignment: .leading, spacing: 4) {
                    GPSStatus()
                    RouteWarning()
                }
                .listRowBackground(Color.clear)
            }

            if plan.isTrack, track == nil, place != .road {
                Text(tracks.tracks.isEmpty
                    ? "Planned on a track. Save yours in SlopMiles on your iPhone, under Settings, and its lines set your distance right."
                    : "Planned on a track. Your watch switches to a saved track when you get there.")
                    .font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
            }
            if !plan.isTreadmill, track != nil || plan.course != nil || canAutoTrack {
                Picker("Where", selection: Binding(get: { place }, set: { chosen = $0 })) {
                    Text("Road").tag(Place.road)
                    if let track { Text(track.name).tag(Place.track) }
                    else if canAutoTrack { Text("Track when there").tag(Place.track) }
                    if let course = plan.course { Text(course.name).tag(Place.course) }
                }
            }
            // Also for a track the warm-up goes to, since there's no picking a lane during the run.
            if place == .track {
                Stepper(value: $tracks.lane, in: 1...8) {
                    // A stepper's own text size is too big for this.
                    Text("Lane \(tracks.lane)").font(.headline).lineLimit(1).fixedSize()
                }
                .accessibilityHint(track?.name ?? "")
            }

            Section("Steps") {
                ForEach(Array(RunFormat.lines(of: plan, units: phone.units).enumerated()), id: \.offset) { _, line in Text(line).font(.footnote) }
            }
            SkipButton(plan: .run(plan))
        }
        .themedTitle(Text(plan.title))
    }

    private var surface: RunSession.Surface {
        switch place {
        case .treadmill: .treadmill
        case .track: track.map { .track($0, lane: tracks.lane) } ?? .road
        case .course: plan.course.map { .course($0) } ?? .road
        case .road: .road
        }
    }
}

/// One of the athlete's own workouts is started as a new one every time, so it's never already done.
private extension RunPlan {
    var toStart: RunPlan {
        guard adHoc != nil, case .run(let plan) = WatchPlan.run(self).fresh(on: PhoneLink.day(of: .now)) else { return self }
        return plan
    }
}

private extension StrengthPlan {
    var toStart: StrengthPlan {
        guard isAdHoc == true, case .strength(let plan) = WatchPlan.strength(self).fresh(on: PhoneLink.day(of: .now)) else { return self }
        return plan
    }
}
