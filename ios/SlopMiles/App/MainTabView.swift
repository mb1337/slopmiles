import SwiftUI

/// The signed-in shell, laid out like the mobile web app: a slim header with the logo,
/// dark-mode toggle and sync pill, and a five-tab bottom bar with the web's custom icons.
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

        var icon: NavIcon.Kind {
            switch self {
            case .training: .training
            case .roadmap: .roadmap
            case .chat: .chat
            case .races: .races
            case .settings: .settings
            }
        }
    }

    @Environment(AppSession.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @SceneStorage("selectedTab") private var selection: Section = .training
    @State private var isKeyboardVisible = false
    @State private var wasBackgrounded = false

    var body: some View {
        TabView(selection: $selection) {
            ForEach(Section.allCases, id: \.self) { section in
                Tab(value: section) {
                    // TabView doesn't pass its own safe-area insets to its tabs, so each tab
                    // carries the shared header and bottom bar.
                    content(for: section)
                        .safeAreaInset(edge: .top, spacing: 0) {
                            AppHeader { selection = .training }
                        }
                        .safeAreaInset(edge: .bottom, spacing: 0) {
                            if !isKeyboardVisible {
                                BottomNavBar(selection: $selection)
                                    .transition(.move(edge: .bottom).combined(with: .opacity))
                            }
                        }
                        .toolbarVisibility(.hidden, for: .tabBar)
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            withAnimation(.easeOut(duration: 0.2)) { isKeyboardVisible = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            withAnimation(.easeOut(duration: 0.2)) { isKeyboardVisible = false }
        }
        .task { await session.refreshAll() }
        .onChange(of: scenePhase) { _, new in
            if new == .background { wasBackgrounded = true }
            if new == .active, wasBackgrounded {
                wasBackgrounded = false
                Task {
                    await session.refreshAll()
                    await session.health.syncIfStale()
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
                        .fill(dotColor(now: context.date))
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

    /// `syncStatusDot`: accent while syncing, rose after a failed sync, otherwise emerald.
    private func dotColor(now: Date) -> Color {
        if session.isSyncingRuns || session.health.isSyncing { return theme.accent }
        return error == nil ? Hue.emerald.solid : Hue.rose.solid
    }
}

// MARK: - Bottom bar

private struct BottomNavBar: View {
    @Binding var selection: MainTabView.Section
    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 0) {
            ForEach(MainTabView.Section.allCases, id: \.self) { section in
                let active = selection == section
                Button {
                    selection = section
                } label: {
                    VStack(spacing: 2) {
                        NavIcon(kind: section.icon, active: active)
                        Text(section.title)
                            .bodyFont(10, weight: .bold)
                            .lineLimit(1)
                    }
                    .foregroundStyle(active ? theme.accent : SlopTheme.secondary)
                    .frame(maxWidth: .infinity, minHeight: 56)
                    .overlay(alignment: .top) {
                        Rectangle()
                            .fill(active ? theme.accent : .clear)
                            .frame(height: 2)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
        .padding(.horizontal, 6)
        .background {
            theme.ground.opacity(0.95)
                .background(.ultraThinMaterial)
                .ignoresSafeArea(edges: .bottom)
        }
        .overlay(alignment: .top) { Hairline() }
    }
}
