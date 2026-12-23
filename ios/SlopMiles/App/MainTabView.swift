import SwiftUI

/// The signed-in shell: a native five-tab `TabView`, whose tabs become a sidebar on iPad.
struct MainTabView: View {
    enum Section: String, Hashable, CaseIterable {
        case training, roadmap, chat, races, settings

        var title: String {
            switch self {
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
    @SceneStorage("selectedTab") private var selection: Section = .training
    @SceneStorage("settingsPage") private var settingsPage: SettingsView.Page = .profile
    @State private var wasBackgrounded = false
    private var registrar: PushRegistrar { .shared }

    var body: some View {
        TabView(selection: $selection) {
            ForEach(Section.allCases, id: \.self) { section in
                Tab(section.title, image: section.image, value: section) {
                    content(for: section)
                }
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabViewSidebarHeader { SidebarBrand() }
        // Follows the last tab, Settings, so its pages read as that row expanding.
        .tabViewSidebarFooter {
            if selection == .settings { SidebarSettingsPages(page: $settingsPage) }
        }
        .tabViewSidebarBottomBar { SidebarStatus { selection = .races } }
        .focusedSceneValue(\.section, $selection)
        .focusedSceneValue(session)
        .task {
            await session.refreshAll()
            await session.push.resumeIfEnabled()
        }
        .onChange(of: session.showShoeSettings) { _, show in
            if show { selection = .settings }
        }
        .onChange(of: registrar.pendingRoute, initial: true) { _, route in
            guard let route else { return }
            registrar.pendingRoute = nil
            open(route)
        }
        .onChange(of: registrar.foregroundDelivery.count) { _, _ in
            // A new plan, review or assessment was just written: show it without a pull-to-refresh.
            if registrar.foregroundDelivery.category != "test" {
                Task { await session.refreshAll() }
            }
        }
        .onChange(of: scenePhase) { _, new in
            if new == .background { wasBackgrounded = true }
            if new == .active, wasBackgrounded {
                wasBackgrounded = false
                Task {
                    async let chat: Void? = try? session.coach.refresh()
                    await session.refreshAll()
                    _ = await chat
                    await session.watch.recheck()
                    await session.health.syncIfStale()
                }
            }
        }
        .fullScreenCover(isPresented: Binding(
            // Shown on a fresh server until setup is finished or skipped.
            get: { session.settings?.onboardingCompleted == false },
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
        case .roadmap(let assessmentID):
            selection = .roadmap
            session.roadmapFocusAssessmentID = assessmentID
        case .races:
            selection = .races
        case .notificationSettings:
            selection = .settings
            session.showNotificationSettings = true
        }
        // The data behind the notification (a new plan or review) may not be loaded yet.
        Task { await session.refreshAll() }
    }

    @ViewBuilder
    private func content(for section: Section) -> some View {
        switch section {
        case .training: TrainingView().clearsWindowControls()
        case .roadmap: RoadmapView().clearsWindowControls()
        // Has a navigation stack, whose pages clear them themselves.
        case .chat: CoachView()
        case .races: RacesView().clearsWindowControls()
        case .settings: SettingsView(page: $settingsPage).clearsWindowControls()
        }
    }
}
