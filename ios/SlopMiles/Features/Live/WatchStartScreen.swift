import SwiftUI

/// Starts a planned workout on Apple Watch.
struct WatchStartButton: View {
    let plan: WatchPlan
    let hue: Hue
    /// Quieter while something else comes first.
    var isSolid = true

    @Environment(\.isSplit) private var isSplit

    /// Nil when it can't be started: no watch with the app, no steps, already done, or a workout is going on.
    static func plan(for workout: PlannedWorkout, isStrength: Bool) -> WatchPlan? {
        guard LiveWorkoutStore.shared.workout == nil,
              let plan = WatchLink.shared.plan(for: workout, isStrength: isStrength), !plan.isDone else { return nil }
        return plan
    }

    var body: some View {
        Button { WatchStarter.shared.open(plan) } label: {
            Label("Start on Apple Watch", systemImage: "applewatch")
        }
        .buttonStyle(WorkoutButtonStyle(hue: hue, isSolid: isSolid, isFullWidth: !isSplit))
        .accessibilityHint("Gets your watch ready. Nothing is recorded until you start.")
    }
}

/// The watch getting a workout ready, and the button that starts it. Nothing is recorded before that,
/// and neither heart rate nor GPS has to be found first.
struct WatchStartScreen: View {
    @Environment(\.verticalSizeClass) private var height
    @Environment(\.units) private var units
    /// Nil without a server, where there are no shoes.
    @Environment(AppSession.self) private var session: AppSession?
    private var starter: WatchStarter { .shared }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            if let plan = starter.plan {
                let isLost = starter.isLost(at: context.date)
                VStack(alignment: .leading, spacing: 0) {
                    header(plan, isLost: isLost)
                    Spacer(minLength: 12)
                    // Sideways there's only room for the shoes beside the heart rate.
                    HStack(spacing: 24) {
                        main(isLost: isLost).frame(maxWidth: .infinity, alignment: .leading)
                        if height == .compact {
                            VStack(spacing: 12) {
                                belts(isLost: isLost)
                                shoes(isLost: isLost)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                    Spacer(minLength: 12)
                    if height != .compact {
                        belts(isLost: isLost).padding(.bottom, 16)
                        shoes(isLost: isLost).padding(.bottom, 16)
                    }
                    button(isLost: isLost)
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 16)
            }
        }
    }

    /// What to set the belt to where the plan doesn't say. Start goes with these.
    @ViewBuilder
    private func belts(isLost: Bool) -> some View {
        if starter.phase == .ready, !starter.belts.isEmpty {
            let rows = VStack(spacing: 8) { ForEach(starter.belts) { BeltRow(belt: $0, units: units) } }
            VStack(alignment: .leading, spacing: 8) {
                Text("Belt Speed").bodyFont(15, weight: .medium).foregroundStyle(.secondary)
                // A workout can have more steps than there's room for.
                ViewThatFits(in: .vertical) {
                    rows
                    ScrollView { rows }
                }
            }
            .disabled(starter.isStarting || isLost)
            .opacity(isLost ? 0.5 : 1)
        }
    }

    /// Which shoe the run is in, as on Training. It can also be picked on the watch, or left out.
    @ViewBuilder
    private func shoes(isLost: Bool) -> some View {
        let shoes = (session?.shoes ?? []).filter { !$0.retired }
        if let session, starter.phase == .ready, starter.readiness.takesShoe == true, !shoes.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                if starter.hasMissedShoe {
                    Text("Your watch didn't get the shoe. Try again, or pick it on the watch.")
                        .bodyFont(15).foregroundStyle(.orange)
                }
                ShoeChips(shoes: shoes, selectedID: starter.readiness.shoe?.id) { shoe in
                    let picked = shoe.flatMap { WatchLink.shoes([$0], naming: session.shoeNaming).first }
                    Task { await starter.wear(picked) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .sensoryFeedback(.selection, trigger: starter.readiness.shoe?.id)
                .disabled(starter.isStarting || isLost)
                .opacity(isLost ? 0.5 : 1)
            }
        }
    }

    private func header(_ plan: WatchPlan, isLost: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 1) {
                Text(plan.title).displayFont(22).lineLimit(2)
                if isLost {
                    Label("Watch not connected", systemImage: "applewatch.slash")
                        .bodyFont(13, weight: .medium).foregroundStyle(.orange)
                } else if starter.phase == .ready, let place = starter.readiness.place {
                    Text(place).bodyFont(13).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            Button("Cancel", systemImage: "xmark") { starter.cancel() }
                .labelStyle(.iconOnly)
                .buttonStyle(LivePillStyle(isRound: true))
        }
        .padding(.top, 8)
    }

    @ViewBuilder
    private func main(isLost: Bool) -> some View {
        switch starter.phase {
        case .opening: waiting(String(localized: "Opening SlopMiles on your watch…"))
        case .settingUp:
            waiting(
                String(localized: "Getting your watch ready…"),
                note: String(localized: "If your watch asks for access to Health or your location, allow it there.")
            )
        case .ready: ready.opacity(isLost ? 0.4 : 1)
        case .failed(let failure):
            VStack(alignment: .leading, spacing: 8) {
                Text("Couldn't Start").displayFont(28)
                Text(explain(failure)).bodyFont(17).foregroundStyle(.secondary)
            }
        }
    }

    private func waiting(_ title: String, note: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            ProgressView().controlSize(.large)
            Text(title).displayFont(24, weight: .semibold)
            if let note { Text(note).bodyFont(15).foregroundStyle(.secondary) }
        }
    }

    private var ready: some View {
        VStack(alignment: .leading, spacing: 8) {
            LiveHeartRate(
                value: starter.readiness.heartRate, size: height == .compact ? 88 : 120,
                color: starter.readiness.heartRate == nil ? .secondary : .primary
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Heart rate")
            .accessibilityValue(starter.readiness.heartRate.map { "\(Int($0.rounded()))" } ?? String(localized: "Not found yet"))
            if starter.readiness.heartRate == nil {
                Text("Finding heart rate…").bodyFont(17).foregroundStyle(.secondary)
            }
            switch starter.readiness.gps {
            case nil: EmptyView()
            case .finding: Text("Finding GPS…").bodyFont(17).foregroundStyle(.secondary)
            case .ready: Text("GPS ready").bodyFont(17, weight: .medium).foregroundStyle(.green)
            case .denied:
                Text("Location is off, so there's no route. Turn it on for SlopMiles in the watch's Settings.")
                    .bodyFont(17).foregroundStyle(.orange)
            }
            if starter.readiness.isRouteOff == true, starter.readiness.gps != .denied {
                Text("Health can't save your route. On your watch, turn on Workout Routes in Settings → Health → Apps → SlopMiles.")
                    .bodyFont(17).foregroundStyle(.orange)
            }
        }
    }

    @ViewBuilder
    private func button(isLost: Bool) -> some View {
        switch starter.phase {
        case .opening, .settingUp: EmptyView()
        case .ready:
            VStack(alignment: .leading, spacing: 10) {
                if starter.hasMissedStart {
                    Text("Your watch didn't answer. Try again, or start on the watch.")
                        .bodyFont(15).foregroundStyle(.orange)
                }
                mainButton(starter.isStarting ? "Starting…" : "Start", image: "play.fill") { Task { await starter.start() } }
                    .disabled(starter.isStarting || starter.isSendingShoe || isLost)
                    .opacity(starter.isStarting || isLost ? 0.5 : 1)
            }
        case .failed: mainButton("Try Again", image: "arrow.clockwise") { starter.retry() }
        }
    }

    private func mainButton(_ title: LocalizedStringKey, image: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: image).bodyFont(20, weight: .semibold).frame(maxWidth: .infinity, minHeight: 64)
        }
        .buttonStyle(LiveMainButtonStyle())
    }

    private func explain(_ failure: WatchStarter.Failure) -> String {
        switch failure {
        case .unreachable:
            String(localized: "Your watch didn't answer. Check that it's on your wrist, unlocked and near this iPhone, or open SlopMiles on it.")
        case .busy: String(localized: "SlopMiles on your watch is busy with another workout. Finish or save that one first.")
        case .outdated: String(localized: "SlopMiles on your watch needs an update. You can still start this workout on the watch.")
        case .watch(let reason): reason
        }
    }
}

/// "Warm up · 10 min", with its speed between − and +. Holding one repeats it.
private struct BeltRow: View {
    var belt: BeltChoice
    var units: UnitFormatter

    var body: some View {
        HStack(spacing: 10) {
            Text(belt.name).bodyFont(17).lineLimit(2).minimumScaleFactor(0.8)
            Spacer(minLength: 4)
            button("Slower", image: "minus", by: -0.1)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(RunFormat.speed(belt.speed, units: units.units)).displayFont(24, weight: .semibold).monospacedDigit()
                Text(units.units == .mi ? "mph" : "km/h").bodyFont(13).foregroundStyle(.secondary)
            }
            .fixedSize()
            .frame(minWidth: 84)
            button("Faster", image: "plus", by: 0.1)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(belt.name)
    }

    private func button(_ title: LocalizedStringKey, image: String, by change: Double) -> some View {
        Button { WatchStarter.shared.setBelt(belt, to: units.belt(belt.speed, changedBy: change)) } label: {
            Label(title, systemImage: image).labelStyle(.iconOnly).font(.body.weight(.bold)).frame(width: 48, height: 44)
        }
        .buttonStyle(LiveControlStyle())
        .buttonRepeatBehavior(.enabled)
    }
}

extension UnitFormatter {
    /// A belt's speed in meters per second, changed in mph or km/h within the same range as the watch's crown.
    func belt(_ speed: Double, changedBy change: Double) -> Double {
        let range = units == .mi ? 1.0...20 : 1.5...32
        return min(max(((speed / speedUnitMps + change) * 10).rounded() / 10, range.lowerBound), range.upperBound) * speedUnitMps
    }
}
