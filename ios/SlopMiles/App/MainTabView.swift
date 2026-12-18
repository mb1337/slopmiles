import SwiftUI

/// The signed-in shell: a shared slim header above a native five-tab `TabView`.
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
    @State private var wasBackgrounded = false
    private var registrar: PushRegistrar { .shared }

    var body: some View {
        VStack(spacing: 0) {
            AppHeader { selection = .training }

            TabView(selection: $selection) {
                ForEach(Section.allCases, id: \.self) { section in
                    Tab(section.title, image: section.image, value: section) {
                        content(for: section)
                    }
                }
            }
        }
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
        case .training: TrainingView()
        case .roadmap: RoadmapView()
        case .chat: CoachView()
        case .races: RacesView()
        case .settings: SettingsView()
        }
    }
}

// MARK: - Header

private struct AppHeader: View {
    let onLogoTap: () -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.colorScheme) private var colorScheme
    @State private var error: ErrorMessage?

    var body: some View {
        HStack(spacing: 6) {
            Button(action: onLogoTap) {
                HStack(spacing: 8) {
                    MascotTile(size: 32)
                    Text("\(Text("Slop").foregroundStyle(SlopTheme.ink))\(Text("Miles").foregroundStyle(theme.accent))")
                        .displayFont(18)
                }
            }
            .buttonStyle(.plain)
            .accessibilityLabel("SlopMiles, go to Training")

            Spacer(minLength: 8)

            Button {
                let next: AppearancePreference = colorScheme == .dark ? .light : .dark
                Task { await $error.capture("Couldn't save appearance") { try await session.setAppearance(next) } }
            } label: {
                Image(systemName: colorScheme == .dark ? "sun.max" : "moon")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(SlopTheme.body)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(colorScheme == .dark ? "Switch to light mode" : "Switch to dark mode")

            SyncPill(error: $error)
        }
        .padding(.horizontal, 16)
        .frame(height: 54)
        .background {
            theme.ground.opacity(0.95)
                .background(.ultraThinMaterial)
                .ignoresSafeArea(edges: .top)
        }
        .overlay(alignment: .bottom) { Hairline() }
        .errorAlert($error)
    }
}

/// `[● 11m ago ⟳]`: the time since the last Strava or Apple Health sync; tapping syncs now.
private struct SyncPill: View {
    /// The header's alert, only written here: the dot follows the session's own errors.
    @Binding var error: ErrorMessage?
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    var body: some View {
        Button {
            Task { await $error.capture("Couldn't sync runs") { try await session.syncRuns() } }
        } label: {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                HStack(spacing: 6) {
                    Circle()
                        .fill(dotColor)
                        .frame(width: 8, height: 8)
                    Text(label(now: context.date))
                        .bodyFont(11, weight: .bold)
                        .foregroundStyle(SlopTheme.body)
                    Image(systemName: "arrow.trianglehead.2.clockwise")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(theme.accent)
                        .symbolEffect(.rotate, options: .repeat(.continuous), isActive: session.isSyncingRuns || session.health.isSyncing)
                }
                .padding(.horizontal, 10)
                .frame(minHeight: 40)
                .background(theme.panel, in: .rect(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(SlopTheme.borderStrong))
            }
        }
        .buttonStyle(.plain)
        .disabled(session.isSyncingRuns || session.health.isSyncing)
        .accessibilityLabel("Sync \(session.dataSourceLabel) runs")
    }

    private func label(now: Date) -> String {
        if session.isSyncingRuns || session.health.isSyncing { return String(localized: "Syncing…") }
        let lastSync: Date? = session.usesAppleHealth
            ? session.health.lastSyncedAt
            : session.lastRunSync.flatMap(DateFormatting.parseTimestamp)
        guard let date = lastSync else {
            return String(localized: "Sync")
        }
        let seconds = max(0, now.timeIntervalSince(date))
        if seconds < 45 { return String(localized: "just now") }
        let minutes = Int(seconds / 60)
        if minutes < 60 { return String(localized: "\(minutes)m ago") }
        let hours = minutes / 60
        if hours < 24 { return String(localized: "\(hours)h ago") }
        return date.formatted(.dateTime.month(.abbreviated).day().hour().minute())
    }

    /// `syncStatusDot`: accent while syncing, rose after a failed sync or load (even once its alert
    /// is dismissed), otherwise emerald.
    private var dotColor: Color {
        if session.isSyncingRuns || session.health.isSyncing { return theme.accent }
        return session.hasSyncProblem ? Hue.rose.solid : Hue.emerald.solid
    }
}
