import SwiftUI

/// The app's shell: a native `TabView`, whose tabs become a sidebar on iPad. With an AI coach it has its
/// roadmap and chat. Without one, the athlete's own workouts have a tab.
struct MainTabView: View {
    enum Section: String, Hashable {
        case workouts, training, roadmap, chat, races, settings

        /// The first is where the app opens.
        static func shown(hasCoach: Bool) -> [Section] {
            hasCoach ? [.training, .roadmap, .chat, .races, .settings] : [.workouts, .training, .races, .settings]
        }

        var title: String {
            switch self {
            case .workouts: String(localized: "Workouts")
            case .training: String(localized: "Training")
            case .roadmap: String(localized: "Roadmap")
            case .chat: String(localized: "Chat")
            case .races: String(localized: "Races")
            case .settings: String(localized: "Settings")
            }
        }

        /// Asset-catalog icon shared with the web nav; generated from `shared/navIcons.ts`
        /// by `npm run icons:ios`.
        var image: String { "NavIcon-\(rawValue)" }
    }

    @Environment(AppSession.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    /// Nil until the athlete picks one.
    @SceneStorage("selectedTab") private var selectedTab: Section?
    @SceneStorage("settingsPage") private var settingsPage: SettingsView.Page = .profile
    @State private var wasBackgrounded = false
    /// The athlete's own workouts: a tab without a coach, and opened from Training with one.
    @State private var workoutPath: [WorkoutRoute] = []
    @State private var trainingPath: [WorkoutRoute] = []
    @Environment(AppModel.self) private var model
    private var registrar: PushRegistrar { .shared }

    private var sections: [Section] { Section.shown(hasCoach: session.hasCoach) }
    private var selection: Section {
        get { selectedTab.flatMap { sections.contains($0) ? $0 : nil } ?? sections[0] }
        nonmutating set { selectedTab = newValue }
    }
    private var selectionBinding: Binding<Section> { Binding { selection } set: { selection = $0 } }

    var body: some View {
        @Bindable var model = model
        TabView(selection: selectionBinding) {
            ForEach(sections, id: \.self) { section in
                Tab(section.title, image: section.image, value: section) {
                    content(for: section)
                }
                // A blank label draws a plain dot.
                .badge(unreadLabel(section) == nil ? nil : Text(verbatim: " "))
                .accessibilityValue(unreadLabel(section) ?? "", isEnabled: unreadLabel(section) != nil)
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabViewSidebarHeader { inSidebar(SidebarBrand()) }
        // Follows the last tab, Settings, so its pages read as that row expanding.
        .tabViewSidebarFooter {
            // Hidden, not left out, on other tabs: the sidebar doesn't make room for what shows up later.
            inSidebar(SidebarSettingsPages(page: $settingsPage))
                .opacity(selection == .settings ? 1 : 0)
                .disabled(selection != .settings)
                .accessibilityHidden(selection != .settings)
        }
        .tabViewSidebarBottomBar { inSidebar(SidebarStatus { selection = .races }) }
        .showsLiveWorkout()
        .focusedSceneValue(\.section, selectionBinding)
        .focusedSceneValue(session)
        .task {
            await session.refreshAll()
            if !session.isLocal { await session.push.resumeIfEnabled() }
            await session.checkStorage()
        }
        .task(id: session.hasCoach) { if session.hasCoach { await session.coach.refreshSessions() } }
        .onChange(of: session.showShoeSettings) { _, show in
            if show { selection = .settings }
        }
        .onChange(of: registrar.pendingRoute, initial: true) { _, route in
            guard let route else { return }
            registrar.pendingRoute = nil
            open(route)
        }
        .onChange(of: registrar.foregroundDelivery.count) { _, _ in
            // A new plan, review, assessment or reply was just written: show it without a pull-to-refresh.
            switch registrar.foregroundDelivery.category {
            case "test": break
            case "chat": Task { if session.hasCoach { await session.coach.refreshSessions() } }
            default: Task { await session.refreshAll() }
            }
        }
        .onChange(of: scenePhase) { _, new in
            if new == .background { wasBackgrounded = true }
            if new == .active, wasBackgrounded {
                wasBackgrounded = false
                Task {
                    async let chat: Void? = session.hasCoach ? try? session.coach.refresh() : nil
                    await session.refreshAll()
                    _ = await chat
                    await session.watch.recheck()
                    await session.health.syncIfStale()
                }
            }
        }
        .fullScreenCover(isPresented: Binding(
            // Shown on a fresh server until setup is finished or skipped.
            get: { !session.isLocal && session.settings?.onboardingCompleted == false },
            set: { _ in }
        )) {
            if let athlete = session.settings?.athlete {
                OnboardingView(athlete: athlete) { generatePlan in
                    selection = .training
                    if generatePlan { Task { await session.runReview() } }
                }
                .clearsWindowControls()
            }
        }
        .alert(
            "Update needed",
            isPresented: Binding(
                get: { session.compatibilityError != nil },
                set: { if !$0 { session.compatibilityError = nil } }
            ),
            actions: { Button("OK", role: .cancel) {} },
            message: { Text(session.compatibilityError ?? "") }
        )
        .alert(
            "Training on this \(UIDevice.current.model)",
            isPresented: Binding(
                get: { session.localProblem != nil },
                set: { if !$0 { session.localProblem = nil } }
            ),
            actions: { Button("OK", role: .cancel) {} },
            message: { Text(session.localProblem ?? "") }
        )
        .sheet(isPresented: $model.showsConnect, onDismiss: { model.cancelMove() }) {
            ConnectView()
                .interactiveDismissDisabled(model.isConnectBusy)
                .overlay(alignment: .topTrailing) {
                    Button("Close", systemImage: "xmark") { model.showsConnect = false }
                        .labelStyle(.iconOnly)
                        .buttonStyle(GhostButtonStyle())
                        .disabled(model.isConnectBusy)
                        .padding(12)
                }
        }
        .onChange(of: model.pendingPairing, initial: true) { _, payload in
            // `ConnectView` takes it from there.
            if session.isLocal, payload != nil { model.showsConnect = true }
        }
    }

    /// UIKit measures the sidebar's own views outside this environment when the iPad turns while a screen hides the
    /// tab bar, and a view that then misses its session crashes the app.
    private func inSidebar(_ content: some View) -> some View {
        content
            .environment(session)
            .environment(\.slop, SlopTheme(session.theme))
            .tint(session.theme.accent)
    }

    /// What a section's dot stands for; nil without one.
    private func unreadLabel(_ section: Section) -> String? {
        switch section {
        case .training where !session.unread.reportIds.isEmpty: String(localized: "New review")
        case .roadmap where !session.unread.assessmentIds.isEmpty: String(localized: "New assessment")
        case .chat where session.coach.hasUnread: String(localized: "New reply")
        default: nil
        }
    }

    /// Opens what a tapped notification points at; the web route it carries maps to a tab.
    private func open(_ route: NotificationRoute) {
        switch route {
        case .training(let date):
            selection = .training
            if let date { session.trainingFocus = .day(date) }
        case .reviews:
            selection = .training
            session.trainingFocus = .latestReview
        // Without a coach, `selection` shows the first tab instead.
        case .roadmap(let assessmentID):
            selection = .roadmap
            session.roadmapFocusAssessmentID = assessmentID
        case .races:
            selection = .races
        case .chat(let sessionID):
            selection = .chat
            session.coach.requestedSessionID = sessionID
        case .notificationSettings:
            selection = .settings
            session.showNotificationSettings = true
        }
        if selection == .training { trainingPath = [] }
        // The data behind the notification (a new plan or review) may not be loaded yet.
        Task { await session.refreshAll() }
    }

    @ViewBuilder
    private func content(for section: Section) -> some View {
        switch section {
        case .workouts:
            NavigationStack(path: $workoutPath) {
                WorkoutsView(path: $workoutPath).workoutDestinations(path: $workoutPath)
            }
        case .training:
            NavigationStack(path: $trainingPath) {
                TrainingView(path: $trainingPath)
                    .clearsWindowControls()
                    .toolbarVisibility(.hidden, for: .navigationBar)
                    .workoutDestinations(path: $trainingPath)
            }
        case .roadmap: RoadmapView().clearsWindowControls()
        // Has a navigation stack, whose pages clear them themselves.
        case .chat: CoachView()
        case .races: RacesView().clearsWindowControls()
        case .settings: SettingsView(page: $settingsPage).clearsWindowControls()
        }
    }
}
