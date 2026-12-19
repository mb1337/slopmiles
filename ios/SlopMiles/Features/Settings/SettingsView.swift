import SwiftUI

/// Settings, laid out like the web's: a tab strip, then open sections with display headings.
/// Everything saves to the server, so the web app follows. Strava authorization stays in the
/// web app (MOBILE_API.md).
struct SettingsView: View {
    enum Page: String, CaseIterable, Identifiable {
        case profile, coach, notifications, connection
        var id: Self { self }

        var title: String {
            switch self {
            case .profile: String(localized: "Profile & Theme")
            case .coach: String(localized: "Coach")
            case .notifications: String(localized: "Notifications")
            case .connection: String(localized: "Connection")
            }
        }
    }

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var page: Page = .profile

    static let shoeRotationAnchor = "shoe-rotation-section"

    var body: some View {
        VStack(spacing: 0) {
            tabStrip
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 28) {
                        switch page {
                        case .profile: ProfilePage()
                        case .coach: CoachPage()
                        case .notifications:
                            NotificationsPage(onOpenProfile: { page = .profile }, onOpenCoach: { page = .coach })
                        case .connection: ConnectionPage()
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.top, 24)
                    .padding(.bottom, 32)
                }
                .refreshable {
                    async let settings: Void = session.loadSettings()
                    async let health: Void = session.health.refreshStatus()
                    async let shoes: Void = session.loadShoes()
                    _ = await (settings, health, shoes)
                    if page == .notifications { try? await session.push.load() }
                }
                .onChange(of: session.showShoeSettings, initial: true) { _, show in
                    guard show else { return }
                    session.showShoeSettings = false
                    page = .profile
                    Task {
                        // Let the tab switch and the Profile page lay out first.
                        try? await Task.sleep(for: .milliseconds(350))
                        withAnimation { proxy.scrollTo(Self.shoeRotationAnchor, anchor: .top) }
                    }
                }
            }
        }
        .slopScreenBackground()
        .onChange(of: session.showNotificationSettings, initial: true) { _, show in
            guard show else { return }
            session.showNotificationSettings = false
            page = .notifications
        }
    }

    private var tabStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 24) {
                ForEach(Page.allCases) { item in
                    let active = page == item
                    Button {
                        page = item
                    } label: {
                        Text(item.title)
                            .bodyFont(14, weight: .bold)
                            .foregroundStyle(active ? SlopTheme.ink : SlopTheme.muted)
                            .padding(.vertical, 12)
                            .overlay(alignment: .bottom) {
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
            .padding(.horizontal, 16)
        }
        .background(theme.ground)
        .overlay(alignment: .bottom) { Hairline() }
    }
}

// MARK: - Shared pieces

/// A section with a hairline above and a display heading (`border-t pt-7` + `h2.font-display`).
struct SettingsSection<Content: View, Accessory: View>: View {
    let title: String
    var subtitle: String?
    var showsRule = true
    @ViewBuilder var accessory: Accessory
    @ViewBuilder var content: Content

    init(_ title: String, subtitle: String? = nil, showsRule: Bool = true,
         @ViewBuilder accessory: () -> Accessory = { EmptyView() },
         @ViewBuilder content: () -> Content) {
        self.title = title
        self.subtitle = subtitle
        self.showsRule = showsRule
        self.accessory = accessory()
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .firstTextBaseline) {
                SectionHeading(title: title, subtitle: subtitle)
                accessory
            }
            content
        }
        .padding(.top, showsRule ? 28 : 0)
        .overlay(alignment: .top) { if showsRule { Hairline() } }
    }
}

/// A read-only value shown in the web's input styling.
struct ReadOnlyField: View {
    let label: String
    let value: String
    var multiline = false

    var body: some View {
        FieldLabel(label) {
            Text(value)
                .foregroundStyle(SlopTheme.body)
                .frame(maxWidth: .infinity, alignment: .leading)
                .lineLimit(multiline ? nil : 1)
                .slopField()
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Profile & Theme

private struct ProfilePage: View {
    @Environment(AppSession.self) private var session
    @State private var error: ErrorMessage?
    @State private var shoeSheet: ShoeSheetTarget?

    private enum ShoeSheetTarget: Identifiable {
        case add
        case edit(Shoe)

        var id: String {
            switch self {
            case .add: "add"
            case .edit(let shoe): "edit-\(shoe.id)"
            }
        }

        var shoe: Shoe? {
            switch self {
            case .add: nil
            case .edit(let shoe): shoe
            }
        }
    }

    var body: some View {
        if let settings = session.settings {
            VStack(alignment: .leading, spacing: 28) {
                TrainingProfileSection(athlete: settings.athlete, schedule: settings.schedule)
                VdotSection(vdot: settings.currentVdot)
                DefaultWorkoutTimesSection(times: settings.defaultWorkoutTimes ?? [:])
                ShoesSection(
                    onAddShoe: { shoeSheet = .add },
                    onEditShoe: { shoe in shoeSheet = .edit(shoe) }
                )
                .id(SettingsView.shoeRotationAnchor)
                themeSection(settings)
            }
            .sheet(item: $shoeSheet) { target in
                ShoeEditorSheet(shoe: target.shoe)
            }
            .errorAlert($error)
        } else {
            LoadingView(title: "Loading settings…")
                .frame(minHeight: 240)
        }
    }

    private func themeSection(_ settings: AppSettings) -> some View {
        let mode = Binding<AppearancePreference>(
            get: { AppearancePreference(rawValue: settings.themeMode ?? "") ?? .system },
            set: { next in
                Task { await $error.capture("Couldn't save appearance") { try await session.setAppearance(next) } }
            }
        )
        return SettingsSection(String(localized: "Theme")) {
            Picker("Appearance mode", selection: mode) {
                Text("System").tag(AppearancePreference.system)
                Text("Light").tag(AppearancePreference.light)
                Text("Dark").tag(AppearancePreference.dark)
            }
            .pickerStyle(.segmented)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 3), spacing: 10) {
                ForEach(ThemeColorID.allCases, id: \.self) { color in
                    ThemeSwatch(color: color, isActive: settings.themeColor == color) {
                        Task { await $error.capture("Couldn't change theme") { try await session.setThemeColor(color) } }
                    }
                }
            }
        }
    }
}

private struct ThemeSwatch: View {
    let color: ThemeColorID
    let isActive: Bool
    let onSelect: () -> Void

    @Environment(\.slop) private var current

    var body: some View {
        let palette = SlopTheme(color)
        Button(action: onSelect) {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Image(color.mascot)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 32, height: 32)
                        .background(palette.highlight)
                        .clipShape(.rect(cornerRadius: 8))
                    Spacer()
                    if isActive {
                        Image(systemName: "checkmark")
                            .font(.system(size: 9, weight: .heavy))
                            .foregroundStyle(.white)
                            .frame(width: 18, height: 18)
                            .background(palette.accentSolid, in: .circle)
                    }
                }
                Text(color.displayName)
                    .displayFont(12)
                    .foregroundStyle(SlopTheme.ink)
                    .lineLimit(1)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(isActive ? current.ground : current.panel.opacity(0.7), in: .rect(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(isActive ? palette.accent : SlopTheme.border, lineWidth: isActive ? 2 : 1)
            )
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(color.displayName)
        .accessibilityAddTraits(isActive ? .isSelected : [])
    }
}

// MARK: - Coach

private struct CoachPage: View {
    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            if let settings = session.settings {
                AutoReviewSection(settings: settings)
                AIProviderSection(settings: settings)
                CoachMemoriesSection()
            } else {
                LoadingView(title: "Loading settings…")
                    .frame(minHeight: 240)
            }
        }
    }
}

// MARK: - Connection

private struct ConnectionPage: View {
    @Environment(AppModel.self) private var model
    @Environment(AppSession.self) private var session
    @Environment(\.openURL) private var openURL

    @State private var confirmingSignOut = false
    @State private var authSession: AuthSessionSummary?

    /// The server runs with `AUTH_DISABLED=true`, so there's no token to revoke.
    private var signInDisabled: Bool { session.client.token == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            AppleHealthSection()
            AppleWatchSection()

            if let settings = session.settings {
                StravaSection(settings: settings)
            }

            SettingsSection(String(localized: "This Device")) {
                ReadOnlyField(label: String(localized: "Server"), value: session.client.baseURL.absoluteString)
                if let authSession {
                    HStack(spacing: 12) {
                        ReadOnlyField(label: String(localized: "Device"), value: authSession.label)
                        ReadOnlyField(label: String(localized: "Paired"), value: DateFormatting.relative(authSession.createdAt))
                    }
                } else if signInDisabled {
                    ReadOnlyField(label: String(localized: "Sign-in"), value: String(localized: "Disabled on server"))
                }
                HStack(spacing: 8) {
                    Button {
                        openURL(session.client.baseURL)
                    } label: {
                        Label("Open Web App", systemImage: "safari").labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())

                    Button {
                        confirmingSignOut = true
                    } label: {
                        Label(signInDisabled ? "Disconnect" : "Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                            .labelStyle(TightLabelStyle())
                            .foregroundStyle(Hue.rose.strongText)
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
            }

            if !signInDisabled {
                SignedInDevicesSection()
            }

            DeleteAllDataSection()

            Text("SlopMiles for iOS \(Bundle.main.appVersion) · API v\(APIClient.apiVersion)")
                .monoFont(11, weight: .medium)
                .foregroundStyle(SlopTheme.faint)
                .frame(maxWidth: .infinity)
        }
        .confirmationDialog(
            signInDisabled
                ? "Disconnect from \(session.client.baseURL.host() ?? "this server")?"
                : "Sign out of \(session.client.baseURL.host() ?? "this server")?",
            isPresented: $confirmingSignOut,
            titleVisibility: .visible
        ) {
            Button(signInDisabled ? "Disconnect" : "Sign Out", role: .destructive) {
                Task { await model.signOut() }
            }
        } message: {
            Text(signInDisabled
                ? "This phone forgets the server. Sign-in is off there, so you only need its address to connect again."
                : "This revokes the app's token on the server. You'll need a new login code to pair again.")
        }
        .task {
            authSession = try? await session.call { try await $0.authStatus() }.session
        }
    }
}

// MARK: - Apple Health

struct AppleHealthSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var confirmingDisable = false
    @State private var confirmingDelete = false
    @State private var isWorking = false
    @State private var isEnablingLocally = false

    private var health: HealthSyncController { session.health }

    var body: some View {
        SettingsSection(
            String(localized: "Apple Health"),
            subtitle: String(localized: "Use your Apple Watch workouts, heart rate, running form, sleep and recovery instead of Strava. Your coach gets tools for all of it."),
            showsRule: false
        ) {
            if !health.isAvailable {
                Text("Health data isn't available on this device.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                Toggle(isOn: Binding(
                    get: { Self.toggleIsOn(isEnabled: health.isEnabled, isEnabling: health.isEnabling || isEnablingLocally) },
                    set: { on in
                        if on {
                            isEnablingLocally = true
                            run("Couldn't turn on Apple Health") {
                                defer { isEnablingLocally = false }
                                try await health.enable()
                            }
                        } else {
                            confirmingDisable = true
                        }
                    }
                )) {
                    Text("Use Apple Health")
                        .bodyFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                }
                .tint(theme.accent)
                .disabled(isWorking || health.isEnabling)

                if health.isEnabled || health.isSyncing {
                    statusRow
                }
                if health.isEnabled || health.status?.hasData == true {
                    details
                }
            }
        }
        .task { await health.refreshStatus() }
        .confirmationDialog("Stop using Apple Health?", isPresented: $confirmingDisable, titleVisibility: .visible) {
            Button("Stop Using Apple Health", role: .destructive) {
                run("Couldn't turn off Apple Health") { try await health.disable() }
            }
        } message: {
            Text(session.settings?.demoDataAvailable == true
                ? String(localized: "SlopMiles switches back to Strava, or demo data if Strava isn't connected. Uploaded Apple Health data stays on your server.")
                : String(localized: "SlopMiles switches back to Strava. Uploaded Apple Health data stays on your server."))
        }
        .confirmationDialog("Remove uploaded Apple Health data?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Remove Data", role: .destructive) {
                run("Couldn't remove Apple Health data") { try await health.deleteUploadedData() }
            }
        } message: {
            Text("This removes all uploaded Apple Health data from your server and stops syncing on this phone. Plans and written reviews stay. Nothing is deleted from Apple Health.")
        }
        .errorAlert($error)
    }

    private var isActive: Bool { session.settings?.dataSource == "apple_health" }

    @ViewBuilder
    private var statusRow: some View {
        HStack(spacing: 10) {
            Circle()
                .fill(health.lastError != nil ? Hue.rose.solid : isActive ? Hue.emerald.solid : Hue.amber.solid)
                .frame(width: 8, height: 8)
            statusTextView
                .bodyFont(14, weight: .semibold)
            Spacer(minLength: 0)
            if health.isSyncing { ProgressView().controlSize(.small) }
        }
        if let progress = health.progress {
            Text(progress)
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
        } else if let lastError = health.lastError {
            Text(lastError)
                .bodyFont(12)
                .foregroundStyle(Hue.rose.strongText)
        }
    }

    @ViewBuilder
    private var statusTextView: some View {
        if health.isSyncing && (health.lastSyncedAt == nil || health.isEnabling) {
            Text("Uploading your history…")
        } else if !isActive {
            Text("Uploading, but \(session.dataSourceLabel) is the active source")
        } else if let date = health.lastSyncedAt {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Text(Self.activeStatusText(lastSyncedAt: date, relativeTo: context.date))
            }
        } else {
            Text("Active")
        }
    }

    static func toggleIsOn(isEnabled: Bool, isEnabling: Bool) -> Bool {
        isEnabled || isEnabling
    }

    static func activeStatusText(lastSyncedAt date: Date, relativeTo now: Date = .now) -> String {
        String(localized: "Active · synced \(DateFormatting.relative(date, relativeTo: now))")
    }

    @ViewBuilder
    private var details: some View {
        if let status = health.status, status.hasData {
            HStack(spacing: 12) {
                ReadOnlyField(label: String(localized: "Workouts"), value: "\(status.workoutsCount)")
                ReadOnlyField(label: String(localized: "Runs"), value: "\(status.runsCount)")
                ReadOnlyField(label: String(localized: "Days"), value: "\(status.dailyMetricsCount)")
            }
        }
        FlowLayout(spacing: 8, lineSpacing: 8) {
            if health.isEnabled && !isActive {
                Button {
                    run("Couldn't switch to Apple Health") { try await health.activate() }
                } label: {
                    Label("Use for Runs", systemImage: "heart.text.square").labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
            }
            if health.isEnabled {
                Button {
                    run("Couldn't sync Apple Health") { try await health.sync(reason: .manual) }
                } label: {
                    Label("Sync Now", systemImage: "arrow.trianglehead.2.clockwise").labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(health.isSyncing)
            }

            Button {
                confirmingDelete = true
            } label: {
                Label("Remove Uploaded Data", systemImage: "trash")
                    .labelStyle(TightLabelStyle())
                    .foregroundStyle(Hue.rose.strongText)
            }
            .buttonStyle(OutlineButtonStyle())
        }
        .disabled(isWorking || health.isEnabling)
    }

    private func run(_ title: LocalizedStringResource, _ action: @escaping () async throws -> Void) {
        isWorking = true
        Task {
            defer { isWorking = false }
            await $error.capture(title) { try await action() }
        }
    }
}

// MARK: - Apple Watch

struct AppleWatchSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    /// Where the switch was just moved, until that's done.
    @State private var pending: Bool?

    private var watch: WatchWorkoutController { session.watch }

    var body: some View {
        SettingsSection(
            String(localized: "Apple Watch"),
            subtitle: String(localized: "Puts your upcoming runs and structured strength workouts in the watch's Workout app, with each step and its target. They follow your plan as it changes.")
        ) {
            if !watch.isSupported {
                Text("This device can't schedule workouts for Apple Watch.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                Toggle(isOn: Binding(
                    get: { pending ?? watch.isEnabled },
                    set: { on in
                        pending = on
                        Task {
                            defer { pending = nil }
                            await $error.capture("Couldn't send workouts to Apple Watch") {
                                if on { try await watch.enable() } else { await watch.disable() }
                            }
                        }
                    }
                )) {
                    Text("Send Workouts to Apple Watch")
                        .bodyFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                }
                .tint(theme.accent)
                .disabled(pending != nil)

                if watch.isEnabled { status }
            }
        }
        .task { await watch.recheck() }
        .errorAlert($error)
    }

    @ViewBuilder
    private var status: some View {
        let problem = watch.isAllowed
            ? watch.lastError
            : String(localized: "SlopMiles isn't allowed to schedule workouts. In the Watch app on this iPhone, open Workout and allow SlopMiles.")
        let count = watch.scheduledCount
        HStack(spacing: 10) {
            Circle()
                .fill(problem != nil ? Hue.rose.solid : count > 0 ? Hue.emerald.solid : Hue.amber.solid)
                .frame(width: 8, height: 8)
            Text(count == 0 ? "No upcoming workouts scheduled" : count == 1 ? "1 upcoming workout scheduled" : "\(count) upcoming workouts scheduled")
                .bodyFont(14, weight: .semibold)
        }
        if let problem {
            Text(problem)
                .bodyFont(12)
                .foregroundStyle(Hue.rose.strongText)
        }
    }
}

extension Bundle {
    var appVersion: String {
        let version = infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let build = infoDictionary?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
    }
}

extension Array {
    subscript(safe index: Int) -> Element? {
        indices.contains(index) ? self[index] : nil
    }
}
