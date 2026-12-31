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
            Group {
                if let workout = live.workout {
                    if workout.isOver {
                        barContent(workout, at: .now)
                    } else {
                        TimelineView(.periodic(from: .now, by: workout.isCounting ? 1 : 5)) { context in
                            barContent(workout, at: context.date)
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Opens the workout on your Apple Watch")
    }

    private func barContent(_ workout: LiveWorkout, at date: Date) -> some View {
        let activity = workout.activity(at: date)
        return HStack(spacing: 10) {
            Image(systemName: activity.symbol).foregroundStyle(.tint)
            Text(activity.title(in: workout)).bodyFont(15, weight: .semibold).lineLimit(1)
            Spacer(minLength: 8)
            LiveTicking(workout: workout) { Text(activity.clock(at: $0)).monoFont(15) }
            if !workout.isLost(at: date), let heartRate = activity.heartRate {
                Label("\(Int(heartRate.rounded()))", systemImage: "heart.fill").monoFont(15)
                    .labelStyle(HeartLabelStyle())
            }
        }
        .foregroundStyle(SlopTheme.ink)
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
    @State private var page = LivePage.step
    private var live: LiveWorkoutStore { .shared }

    var body: some View {
        Group {
            if let workout = live.workout {
                if workout.isOver {
                    screenContent(workout, at: .now)
                } else {
                    TimelineView(.periodic(from: .now, by: workout.isCounting ? 1 : 5)) { context in
                        screenContent(workout, at: context.date)
                    }
                }
            }
        }
        .persistentSystemOverlays(.hidden)
    }

    private func screenContent(_ workout: LiveWorkout, at date: Date) -> some View {
        let isLost = workout.isLost(at: date)
        let activity = workout.activity(at: date)
        return VStack(spacing: 0) {
            header(workout, activity: activity, isLost: isLost)
            switch activity {
            case .run(let engine):
                if workout.isOver { LiveRunSummary(engine: engine) } else {
                    LivePages(page: $page, hasOverview: engine.hasReps) {
                        LiveRunView(engine: engine, workout: workout, isLost: isLost)
                    } overview: {
                        LiveRepsView(engine: engine)
                    }
                }
            case .strength(let engine):
                if workout.isOver { LiveStrengthSummary(engine: engine) } else {
                    LivePages(page: $page, hasOverview: engine.setCount > 0) {
                        LiveStrengthView(engine: engine, workout: workout, isLost: isLost)
                    } overview: {
                        LiveExercisesView(engine: engine)
                    }
                }
            }
        }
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

private enum LivePage { case step, overview }

/// The step, and to its right the whole workout, as on the watch. Unlike there it stays on the page the
/// athlete chose when the step changes: a phone on the floor is harder to reach.
private struct LivePages<Step: View, Overview: View>: View {
    @Binding var page: LivePage
    var hasOverview: Bool
    @ViewBuilder var step: Step
    @ViewBuilder var overview: Overview
    @Environment(\.verticalSizeClass) private var height

    var body: some View {
        let isShort = height == .compact
        TabView(selection: $page) {
            step.padding(.bottom, hasOverview ? (isShort ? 16 : 32) : 0).tag(LivePage.step)
            if hasOverview { overview.tag(LivePage.overview) }
        }
        // The dots are the only sign that there's another page.
        .tabViewStyle(.page(indexDisplayMode: hasOverview ? .always : .never))
        // On its side the phone has no height to spare, so the dots go beside the home indicator.
        .ignoresSafeArea(edges: isShort && hasOverview ? .bottom : [])
    }
}

/// The page to the right of the step.
struct LiveOverview<Content: View>: View {
    var title: LocalizedStringKey
    @ViewBuilder var content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(title).displayFont(28, weight: .semibold).accessibilityAddTraits(.isHeader)
                content
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
            .padding(.bottom, 32)
        }
    }
}
