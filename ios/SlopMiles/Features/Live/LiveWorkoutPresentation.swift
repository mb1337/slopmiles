import SwiftUI

extension View {
    /// Opens the workout going on on Apple Watch, with a bar to come back to it once it's closed, and
    /// before that the one being started there.
    func showsLiveWorkout() -> some View { modifier(LiveWorkoutPresentation()) }
}

private struct LiveWorkoutPresentation: ViewModifier {
    @Environment(\.scenePhase) private var scenePhase
    private var live: LiveWorkoutStore { .shared }

    func body(content: Content) -> some View {
        bar(content)
            .fullScreenCover(isPresented: Binding(
                get: { live.isShown || WatchStarter.shared.plan != nil },
                set: { if !$0 { live.isShown = false } }
            )) { WatchCover() }
            .onChange(of: scenePhase) { if scenePhase == .active { live.cleanupStaleActivity() } }
    }

    private var hasBar: Bool { live.workout != nil && !live.isShown }

    @ViewBuilder
    private func bar(_ content: Content) -> some View {
        if #available(iOS 26.1, *) {
            content.tabViewBottomAccessory(isEnabled: hasBar) { LiveWorkoutBar() }
        } else {
            // Without `isEnabled` the accessory would leave an empty bar.
            content.safeAreaInset(edge: .top, spacing: 0) {
                if hasBar {
                    LiveWorkoutBar()
                        .frame(height: 44)
                        .background(.bar)
                        .overlay(alignment: .bottom) { Divider() }
                }
            }
        }
    }
}

/// The start screen and the live one share a cover, so that one turns into the other.
private struct WatchCover: View {
    @Environment(\.scenePhase) private var scenePhase
    private var live: LiveWorkoutStore { .shared }

    /// Someone is about to look at it from a treadmill.
    private var staysAwake: Bool {
        guard scenePhase == .active else { return false }
        if live.isShown { return live.workout?.isOver == false }
        if case .failed = WatchStarter.shared.phase { return false }
        return WatchStarter.shared.plan != nil
    }

    var body: some View {
        Group {
            // Goes by the workout, which is still there while the cover slides away.
            if live.workout != nil { LiveWorkoutScreen() } else { WatchStartScreen() }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.black.ignoresSafeArea())
        // Dark whatever the app's own appearance is, like the watch. The first is for the status bar,
        // and the second has it right from the first frame.
        .preferredColorScheme(.dark)
        .environment(\.colorScheme, .dark)
        .onChange(of: staysAwake, initial: true) { UIApplication.shared.isIdleTimerDisabled = staysAwake }
        .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
    }
}

private struct LiveWorkoutBar: View {
    private var live: LiveWorkoutStore { .shared }

    var body: some View {
        Button { live.open() } label: {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                if let workout = live.workout {
                    let activity = workout.activity(at: context.date)
                    HStack(spacing: 10) {
                        Image(systemName: activity.symbol).foregroundStyle(.tint)
                        Text(activity.title(in: workout)).bodyFont(15, weight: .semibold).lineLimit(1)
                        Spacer(minLength: 8)
                        LiveTicking(workout: workout) { Text(activity.clock(at: $0)).monoFont(15) }
                        if !workout.isLost(at: context.date), let heartRate = activity.heartRate {
                            Label("\(Int(heartRate.rounded()))", systemImage: "heart.fill").monoFont(15)
                                .labelStyle(HeartLabelStyle())
                        }
                    }
                    .foregroundStyle(SlopTheme.ink)
                }
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the workout on your Apple Watch")
    }
}

private struct HeartLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            configuration.icon.font(.caption).foregroundStyle(.red)
            configuration.title
        }
    }
}

/// The workout, full screen, for a phone propped up on a treadmill. A kind of workout needs only its
/// own middle.
struct LiveWorkoutScreen: View {
    @Environment(\.slop) private var slop
    private var live: LiveWorkoutStore { .shared }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            if let workout = live.workout {
                let isLost = workout.isLost(at: context.date)
                let activity = workout.activity(at: context.date)
                VStack(spacing: 0) {
                    header(workout, activity: activity, isLost: isLost)
                    switch activity {
                    case .run(let engine):
                        if workout.isOver { LiveRunSummary(engine: engine) } else {
                            LiveRunView(engine: engine, workout: workout, isLost: isLost)
                        }
                    case .strength(let engine):
                        if workout.isOver { LiveStrengthSummary(engine: engine) } else {
                            LiveStrengthView(engine: engine, workout: workout, isLost: isLost)
                        }
                    }
                }
            }
        }
        .persistentSystemOverlays(.hidden)
    }

    private func header(_ workout: LiveWorkout, activity: LiveWorkout.Activity, isLost: Bool) -> some View {
        HStack(alignment: .center, spacing: 12) {
            let title = activity.title(in: workout)
            VStack(alignment: .leading, spacing: 1) {
                Text(title)
                    .displayFont(22)
                    .foregroundStyle(workout.isOver ? .primary : workout.state == .stopped ? .red : workout.clock.isPaused ? .yellow : slop.accent)
                if isLost {
                    Label("Watch not connected", systemImage: "applewatch.slash")
                        .bodyFont(13, weight: .medium).foregroundStyle(.orange)
                } else if workout.state == .stopped {
                    Text("Save the workout on your watch").bodyFont(13).foregroundStyle(.secondary)
                } else if let plan = workout.activity.planTitle, plan != title {
                    Text(plan).bodyFont(13).foregroundStyle(.secondary)
                }
            }
            .lineLimit(1).minimumScaleFactor(0.7)
            Spacer(minLength: 0)
            if workout.isOver || isLost {
                Button(workout.isOver ? "Done" : "Stop Showing") { live.close() }.buttonStyle(LivePillStyle())
            }
            if !workout.isOver {
                Button("Minimize", systemImage: "chevron.down") { live.isShown = false }
                    .labelStyle(.iconOnly)
                    .buttonStyle(LivePillStyle(isRound: true))
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
    }
}
