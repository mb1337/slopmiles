import SwiftUI

/// Today's run, where to run it, and the button that starts it.
struct StartView: View {
    @Environment(RunSession.self) private var run
    @Environment(PhoneLink.self) private var phone
    @Environment(TrackStore.self) private var tracks
    @Environment(LocationFeed.self) private var location
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now

    var body: some View {
        NavigationStack {
            List {
                let today = phone.todaysPlans(now: now)
                let later = phone.laterPlans(now: now)
                ForEach(today) { plan in
                    NavigationLink(value: plan) { PlanRow(plan: plan) }
                }
                if today.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("No run planned today").font(.headline)
                        if later.isEmpty {
                            Text("Open SlopMiles on your iPhone to send your plan.").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                    .listRowBackground(Color.clear)
                }
                if let next = later.first {
                    NavigationLink { LaterView() } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Coming Up").font(.headline)
                            Text("\(PhoneLink.dayName(next.date, now: now)): \(next.title)").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                Button { Task { await run.start(plan: nil, units: phone.units, surface: Self.surface(for: nil)) } } label: {
                    Label {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Easy Run")
                            GPSStatus()
                        }
                    } icon: { Image(systemName: "figure.run") }
                }
                Button { Task { await run.start(plan: nil, units: phone.units, surface: .treadmill) } } label: {
                    Label("Easy Treadmill", systemImage: "figure.run.treadmill")
                }
            }
            .navigationTitle("SlopMiles")
            .navigationDestination(for: RunPlan.self) { PlanView(plan: $0) }
        }
        // So GPS is ready by the time the run starts. Don't stop on `.inactive` (wrist down), or
        // the pre-run GPS lock gets interrupted.
        .onChange(of: scenePhase, initial: true) { _, scene in
            if scene == .active {
                now = .now
                location.start()
            } else if scene == .background, run.phase == .idle {
                location.stop()
            }
        }
        .alert(run.errorTitle, isPresented: Binding(get: { run.error != nil }, set: { if !$0 { run.error = nil } })) {
        } message: { Text(run.error ?? "") }
    }

    /// On the treadmill or course when the plan is, on a saved track when it's planned there or has
    /// reps to split and the runner is standing at one, else on the road.
    static func surface(for plan: RunPlan?) -> RunSession.Surface {
        if plan?.isTreadmill == true { return .treadmill }
        if let course = plan?.course { return .course(course) }
        guard let plan, plan.isTrack || plan.usesTrackDistances,
              let track = TrackStore.shared.track(for: plan, near: LocationFeed.shared.recent?.point) else { return .road }
        return .track(track, lane: TrackStore.shared.lane)
    }
}

/// The runs after today, for when the athlete wants to do one early.
private struct LaterView: View {
    @Environment(PhoneLink.self) private var phone

    var body: some View {
        List(phone.laterPlans()) { plan in
            NavigationLink { PlanView(plan: plan) } label: { PlanRow(plan: plan, showsDay: true) }
        }
        .navigationTitle("Coming Up")
    }
}

/// Whether GPS is ready, and what to do when it's off.
private struct GPSStatus: View {
    @Environment(LocationFeed.self) private var location

    var body: some View {
        Text(location.isDenied ? "Location is off, so there's no route. Turn it on for SlopMiles in the watch's Settings."
            : location.isReady ? "GPS ready" : "Finding GPS…")
            .font(.footnote)
            .foregroundStyle(location.isDenied ? .orange : location.isReady ? .green : .secondary)
    }
}

private struct PlanRow: View {
    var plan: RunPlan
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
            }
        }
    }

    private var facts: String {
        [
            showsDay ? PhoneLink.dayName(plan.date) : nil,
            plan.minutes > 0 ? RunFormat.minutes(plan.minutes) : nil,
            plan.isTreadmill ? String(localized: "Treadmill") : plan.isTrack ? String(localized: "Track") : plan.course?.name,
            plan.optionalRepeats > 0 ? String(localized: "+\(plan.optionalRepeats) optional") : nil,
        ].compactMap(\.self).joined(separator: " · ")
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
        return (plan.isTrack || plan.usesTrackDistances) && track != nil ? .track : .road
    }

    private var track: Track? { tracks.track(for: plan, near: location.recent?.point) }

    var body: some View {
        @Bindable var tracks = tracks
        List {
            Button {
                Task { await run.start(plan: plan, units: phone.units, surface: surface) }
            } label: {
                Label("Start", systemImage: "play.fill").frame(maxWidth: .infinity)
            }
            .listItemTint(.slop)
            .handGestureShortcut(.primaryAction)

            if let note {
                Text(note).font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
            }
            if place != .treadmill { GPSStatus().listRowBackground(Color.clear) }

            if plan.isTrack, track == nil {
                Text(tracks.tracks.isEmpty
                    ? "Planned on a track. Save yours in SlopMiles on your iPhone, under Settings, and its lines set your distance right."
                    : "Planned on a track. None of your saved tracks is nearby yet.")
                    .font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
            }
            if !plan.isTreadmill, track != nil || plan.course != nil {
                Picker("Where", selection: Binding(get: { place }, set: { chosen = $0 })) {
                    Text("Road").tag(Place.road)
                    if let track { Text(track.name).tag(Place.track) }
                    if let course = plan.course { Text(course.name).tag(Place.course) }
                }
                if place == .track, let track {
                    Stepper(value: $tracks.lane, in: 1...8) {
                        // A stepper's own text size is too big for this.
                        Text("Lane \(tracks.lane)").font(.headline).lineLimit(1).fixedSize()
                    }
                    .accessibilityHint(track.name)
                }
            }

            Section("Steps") {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in Text(line).font(.footnote) }
            }
        }
        .navigationTitle(plan.title)
    }

    /// Why this may not be the run to start now.
    private var note: String? {
        if phone.isDone(plan) { return String(localized: "You've already done this run") }
        guard plan.date > PhoneLink.day(of: .now) else { return nil }
        return String(localized: "Planned: \(PhoneLink.dayName(plan.date))")
    }

    private var surface: RunSession.Surface {
        switch place {
        case .treadmill: .treadmill
        case .track: track.map { .track($0, lane: tracks.lane) } ?? .road
        case .course: plan.course.map { .course($0) } ?? .road
        case .road: .road
        }
    }

    /// The plan with repeats together: "4 × 1200 m in 4:48–4:54".
    private var lines: [String] {
        let units = phone.units
        func text(_ step: RunStep) -> String { RunFormat.summary(of: step, units: units, isTreadmill: plan.isTreadmill) }
        guard let structure = plan.structure else {
            return [text(RunStep.steps(for: plan, units: units)[0]), plan.heartRateCue].compactMap(\.self)
        }
        var lines: [String] = []
        if let warmup = structure.warmup { lines.append(text(RunStep(kind: .warmup, target: warmup, row: ""))) }
        for (index, block) in structure.blocks.enumerated() {
            for step in RunStep.steps(of: block, index: index, iteration: 0, units: units) {
                let times = block.repeat > 1 && step.kind == .work ? "\(block.repeat) × " : ""
                lines.append(times + text(step))
            }
            if let optional = block.optional {
                lines.append(String(localized: "+\(optional.repeat) if \(optional.condition)"))
            }
        }
        if let cooldown = structure.cooldown { lines.append(text(RunStep(kind: .cooldown, target: cooldown, row: ""))) }
        return lines
    }
}
