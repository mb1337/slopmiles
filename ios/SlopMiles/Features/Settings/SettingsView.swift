import SwiftUI

/// Settings, laid out like the web's: open sections with display headings, one page at a time, with
/// the pages listed under Settings in iPad's sidebar, and in a tab strip where there's none. Everything saves to the server, so the web app follows (MOBILE_API.md).
struct SettingsView: View {
    enum Page: String, CaseIterable, Identifiable {
        case profile, coach, notifications, connection
        var id: Self { self }

        func title(isLocal: Bool) -> String {
            switch self {
            case .profile: String(localized: "Profile")
            case .coach: isLocal ? String(localized: "AI Coach") : String(localized: "Coach")
            case .notifications: isLocal ? String(localized: "Reminders") : String(localized: "Notifications")
            case .connection: isLocal ? String(localized: "Health & Watch") : String(localized: "Connection")
            }
        }
    }

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.tabBarPlacement) private var tabBarPlacement
    @Binding var page: Page
    @State private var isSplit = UIDevice.current.userInterfaceIdiom == .pad

    static let shoeRotationAnchor = "shoe-rotation-section"

    var body: some View {
        VStack(spacing: 0) {
            if tabBarPlacement != .sidebar { tabStrip }
            pageContent
        }
        .measuresSplit($isSplit)
        .slopScreenBackground()
        .onChange(of: session.showNotificationSettings, initial: true) { _, show in
            guard show else { return }
            session.showNotificationSettings = false
            page = .notifications
        }
    }

    private var pageContent: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    switch page {
                    case .profile: ProfilePage()
                    case .coach: CoachPage()
                    case .notifications where session.isLocal: RemindersPage(onOpenProfile: { page = .profile })
                    case .notifications:
                        NotificationsPage(
                            onOpenProfile: { page = .profile },
                            onOpenCoach: { page = session.hasCoach ? .coach : .profile }
                        )
                    case .connection: ConnectionPage()
                    }
                }
                .readableWidth(isSplit ? 720 : .infinity)
                .padding(.horizontal, isSplit ? 32 : 16)
                .padding(.top, 24)
                .padding(.bottom, 32)
            }
            // Each page opens at its top.
            .id(page)
            .swipeableRows()
            .refreshable {
                async let settings: Void = session.loadSettings()
                async let health: Void = session.health.refreshStatus()
                async let shoes: Void = session.loadShoes()
                async let courses: Void = session.loadCourses()
                _ = await (settings, health, shoes, courses)
                if page == .notifications, !session.isLocal { try? await session.push.load() }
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

    private var tabStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 24) {
                ForEach(Page.allCases) { item in
                    let active = page == item
                    Button {
                        page = item
                    } label: {
                        Text(item.title(isLocal: session.isLocal))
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
            .padding(.horizontal, isSplit ? 32 : 16)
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
    /// Keeps the headings of sections side by side level when only one has a button.
    var headingHeight: CGFloat = 0
    @ViewBuilder var accessory: Accessory
    @ViewBuilder var content: Content

    init(_ title: String, subtitle: String? = nil, showsRule: Bool = true, headingHeight: CGFloat = 0,
         @ViewBuilder accessory: () -> Accessory = { EmptyView() },
         @ViewBuilder content: () -> Content) {
        self.title = title
        self.subtitle = subtitle
        self.showsRule = showsRule
        self.headingHeight = headingHeight
        self.accessory = accessory()
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .firstTextBaseline) {
                SectionHeading(title: title, subtitle: subtitle)
                accessory
            }
            .frame(minHeight: headingHeight)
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

// MARK: - Profile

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
                DefaultWorkoutTimesSection(times: settings.defaultWorkoutTimes ?? [:])
                ShoesSection(
                    onAddShoe: { shoeSheet = .add },
                    onEditShoe: { shoe in shoeSheet = .edit(shoe) }
                )
                .id(SettingsView.shoeRotationAnchor)
                if let courses = session.courses { CoursesSection(courses: courses) }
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
            ThemePicker(mode: mode, color: Binding(
                get: { settings.themeColor },
                set: { color in Task { await $error.capture("Couldn't change theme") { try await session.setThemeColor(color) } } }
            ))
        }
    }
}

/// Light or dark, and the accent color.
struct ThemePicker: View {
    @Binding var mode: AppearancePreference
    @Binding var color: ThemeColorID

    var body: some View {
        Picker("Appearance mode", selection: $mode) {
            Text("System").tag(AppearancePreference.system)
            Text("Light").tag(AppearancePreference.light)
            Text("Dark").tag(AppearancePreference.dark)
        }
        .pickerStyle(.segmented)
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 3), spacing: 10) {
            ForEach(ThemeColorID.allCases, id: \.self) { choice in
                ThemeSwatch(color: choice, isActive: color == choice) { color = choice }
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
            if session.isLocal {
                ConnectServerSection()
            } else if let settings = session.settings {
                // Older servers always have a coach.
                if settings.coachEnabled != nil { CoachSwitchSection() }
                if session.hasCoach { WeeklyReviewSection(settings: settings, showsRule: settings.coachEnabled != nil) }
                AIProviderSection(settings: settings)
                if session.hasCoach { CoachMemoriesSection() }
            } else {
                LoadingView(title: "Loading settings…")
                    .frame(minHeight: 240)
            }
        }
    }
}

/// What a server and its coach add, and the way to connect one.
private struct ConnectServerSection: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        SettingsSection(
            String(localized: "AI Coach"),
            subtitle: String(localized: "Optional. Run SlopMiles on your own computer or server, and an AI coach can plan your weeks, review your runs and answer questions. A server also adds the web app, Garmin, and SlopMiles on several devices."),
            showsRule: false
        ) {
            Button("Connect to a Server") { model.showsConnect = true }.buttonStyle(OutlineButtonStyle())
        }
    }
}

// MARK: - Connection

private struct ConnectionPage: View {
    @Environment(AppModel.self) private var model
    @Environment(AppSession.self) private var session
    @Environment(\.openURL) private var openURL

    @State private var confirmingSignOut = false
    @State private var error: ErrorMessage?
    @State private var authSession: AuthSessionSummary?

    /// The server runs with `AUTH_DISABLED=true`, so there's no token to revoke.
    private var signInDisabled: Bool { session.isLocal || session.client.token == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            if session.isLocal {
                ICloudSyncSection()
            }
            AppleHealthSection()
            AppleWatchSection()
            if StravaUploader.isConfigured { StravaSection() }
            if !session.isLocal {
                GarminSection()
                thisDevice
            }

            if !signInDisabled {
                SignedInDevicesSection()
            }

            DeleteAllDataSection()

            Text(session.isLocal
                ? "SlopMiles for iOS \(Bundle.main.appVersion)"
                : "SlopMiles for iOS \(Bundle.main.appVersion) · API v\(APIClient.apiVersion)")
                .monoFont(11, weight: .medium)
                .foregroundStyle(SlopTheme.faint)
                .frame(maxWidth: .infinity)
        }
        .task {
            guard !session.isLocal else { return }
            authSession = try? await session.call { try await $0.authStatus() }.session
        }
    }

    private var thisDevice: some View {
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
                    if model.isMoving {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.small)
                            Text("Copying…")
                        }
                    } else {
                        Label(signInDisabled ? "Disconnect" : "Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                            .labelStyle(TightLabelStyle())
                            .foregroundStyle(Hue.rose.strongText)
                    }
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(model.isMoving)
                .modifier(SignOutDialog(isPresented: $confirmingSignOut, error: $error, signInDisabled: signInDisabled))
                .errorAlert($error)
            }
        }
    }
}

/// On the button that opens it: iPad shows a confirmation as a popover from its source.
private struct SignOutDialog: ViewModifier {
    @Binding var isPresented: Bool
    @Binding var error: ErrorMessage?
    let signInDisabled: Bool

    @Environment(AppModel.self) private var model
    @Environment(AppSession.self) private var session

    func body(content: Content) -> some View {
        content.confirmationDialog(
            signInDisabled
                ? "Disconnect from \(session.client.baseURL.host() ?? "this server")?"
                : "Sign out of \(session.client.baseURL.host() ?? "this server")?",
            isPresented: $isPresented,
            titleVisibility: .visible
        ) {
            Button("Keep Training on This \(UIDevice.current.model)") {
                Task {
                    await $error.capture("Couldn't disconnect cleanly") { try await model.signOutKeepingCopy() }
                }
            }
            Button(signInDisabled ? "Disconnect & Clear This \(UIDevice.current.model)" : "Sign Out & Clear This \(UIDevice.current.model)", role: .destructive) {
                Task { await model.signOut(clearLocalData: true) }
            }
        } message: {
            Text(signInDisabled
                ? "Everything stays on the server. Keeping your training switches this \(UIDevice.current.model) back to local storage with iCloud sync across your Apple devices. To connect again, you only need the server's address."
                : "Everything stays on the server. Keeping your training switches this \(UIDevice.current.model) back to local storage with iCloud sync across your Apple devices. To pair again, you'll need a new login code.")
        }
    }
}

// MARK: - iCloud Sync (Local Mode)

private struct ICloudSyncSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.slop) private var theme

    private var status: String {
        if model.sync.isSyncing { return String(localized: "Syncing…") }
        return model.sync.isICloudAvailable ? model.sync.transport.label : String(localized: "iCloud Unavailable")
    }

    var body: some View {
        SettingsSection(
            String(localized: "iCloud Sync"),
            subtitle: String(localized: "Keeps your planned workouts, saved workouts, shoes, courses, races, and run summaries in sync between your iPhone and iPad using your private iCloud database. GPS routes stay in Apple Health."),
            showsRule: false
        ) {
            if let notice = model.sync.movedToServerNotice {
                VStack(alignment: .leading, spacing: 8) {
                    Label("Your \(notice.deviceName) connected to \(notice.host)", systemImage: "server.rack")
                        .labelStyle(TightLabelStyle(iconColor: Hue.amber.strongText))
                        .bodyFont(13, weight: .semibold)
                    Text("Pair this \(UIDevice.current.model) with the same server to stay in sync with it, or dismiss to keep using iCloud on this device.")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.secondary)
                    HStack(spacing: 8) {
                        Button("Connect to Server") { model.showsConnect = true }
                            .buttonStyle(AccentButtonStyle())
                        Button("Dismiss") { model.sync.dismissMovedToServerNotice() }
                            .buttonStyle(OutlineButtonStyle())
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(theme.panel, in: .rect(cornerRadius: 12))
                .slopOutlined()
            }

            HStack(spacing: 12) {
                ReadOnlyField(label: String(localized: "Status"), value: status)
                if let last = model.sync.lastSyncedAt {
                    ReadOnlyField(label: String(localized: "Last Synced"), value: DateFormatting.relative(LocalDatabase.isoNow(last)))
                }
            }

            if !model.sync.isICloudAvailable {
                Text("Your training is only on this \(UIDevice.current.model). To sync it with your other devices, sign in to iCloud in the Settings app and turn on iCloud Drive.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.secondary)
            }

            if let error = model.sync.lastError {
                Text(error)
                    .bodyFont(12)
                    .foregroundStyle(Hue.rose.strongText)
            }

            Button {
                Task { _ = await model.sync.syncNow() }
            } label: {
                Label(model.sync.isSyncing ? "Syncing…" : "Sync Now", systemImage: "icloud.and.arrow.up.and.down")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(OutlineButtonStyle())
            .disabled(model.sync.isSyncing)
        }
    }
}

// MARK: - Apple Health

struct AppleHealthSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var confirmingDisable = false
    @State private var confirmingTakeOver = false
    @State private var confirmingDelete = false
    @State private var isWorking = false
    @State private var isEnablingLocally = false

    private var health: HealthSyncController { session.health }

    var body: some View {
        SettingsSection(
            String(localized: "Apple Health"),
            subtitle: session.hasCoach
                ? String(localized: "Your runs come from your Apple Watch workouts, along with heart rate, running form, sleep and recovery. Your coach gets tools for all of it.")
                : session.isLocal
                ? String(localized: "Shows the runs and strength workouts you record on your Apple Watch, and checks off what you planned. Summaries sync across your devices through your private iCloud database; route coordinates stay on this \(UIDevice.current.model), unless you connect Strava.")
                : String(localized: "Your runs come from your Apple Watch workouts, along with heart rate, running form, sleep and recovery."),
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
                            enable()
                        } else {
                            confirmingDisable = true
                        }
                    }
                )) {
                    Text(session.isLocal ? "Use Apple Health" : "Upload from This \(UIDevice.current.model)")
                        .bodyFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                }
                .tint(theme.accent)
                .disabled(isWorking || health.isEnabling || confirmingDisable)
                .confirmationDialog(
                    session.isLocal ? "Stop reading Apple Health?" : "Stop uploading from this \(UIDevice.current.model)?",
                    isPresented: $confirmingDisable, titleVisibility: .visible
                ) {
                    Button(session.isLocal ? "Turn Off" : "Stop Uploading", role: .destructive) {
                        run("Couldn't turn off Apple Health") { try await health.disable() }
                    }
                } message: {
                    Text(session.isLocal
                        ? String(localized: "New runs won't show up until you turn it back on. The ones already here stay.")
                        : session.settings?.garmin?.connected == true || session.settings?.garmin?.hasData == true
                        ? String(localized: "This \(UIDevice.current.model) stops uploading and your runs come from Garmin. Uploaded Apple Health data stays on your server.")
                        : session.settings?.demoDataAvailable == true
                        ? String(localized: "This \(UIDevice.current.model) stops uploading and SlopMiles switches to demo data. Uploaded Apple Health data stays on your server.")
                        : String(localized: "This \(UIDevice.current.model) stops uploading, so new runs won't show up until you turn it back on. Uploaded Apple Health data stays on your server."))
                }

                if let other = health.otherUploader(in: health.status), !health.isEnabling {
                    Text("Your runs, sleep and recovery are uploaded from \(other.label). Only one device uploads at a time.")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                        .confirmationDialog("Upload from this \(UIDevice.current.model) instead?", isPresented: $confirmingTakeOver, titleVisibility: .visible) {
                            Button("Upload from This \(UIDevice.current.model)") { enable(takeOver: true) }
                        } message: {
                            Text("Uploads from \(other.label) stop. Your uploaded data stays on your server.")
                        }
                }
                if health.isEnabled || health.isSyncing {
                    statusRow
                }
                if session.isLocal, health.isEnabled, health.status?.hasData == false {
                    Text("Nothing found yet. If you've recorded workouts already, allow SlopMiles to read them in the Health app.")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                }
                if health.isEnabled || health.status?.hasData == true {
                    details
                }
            }
        }
        .task { await health.refreshStatus() }
        .errorAlert($error)
    }

    private var isActive: Bool { session.settings?.dataSource == "apple_health" }

    /// Asks first when another device uploads.
    private func enable(takeOver: Bool = false) {
        isEnablingLocally = true
        run(session.isLocal ? "Couldn't read Apple Health" : "Couldn't upload Apple Health") {
            defer { isEnablingLocally = false }
            if !takeOver {
                await health.refreshStatus()
                if health.otherUploader(in: health.status) != nil {
                    confirmingTakeOver = true
                    return
                }
            }
            try await health.enable(takeOver: takeOver)
        }
    }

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
            Text(session.isLocal ? "Reading your history…" : "Uploading your history…")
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

            // The device that uploads would only send it all again.
            if health.otherUploader(in: health.status) == nil {
                Button {
                    confirmingDelete = true
                } label: {
                    Label(session.isLocal ? "Remove Health Data" : "Remove Uploaded Data", systemImage: "trash")
                        .labelStyle(TightLabelStyle())
                        .foregroundStyle(Hue.rose.strongText)
                }
                .buttonStyle(OutlineButtonStyle())
                .confirmationDialog(session.isLocal ? "Remove Apple Health data?" : "Remove uploaded Apple Health data?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                    Button("Remove Data", role: .destructive) {
                        run("Couldn't remove Apple Health data") { try await health.deleteUploadedData() }
                    }
                } message: {
                    Text(session.isLocal
                        ? "This removes what SlopMiles read from Apple Health and turns it off. Your plans stay. Nothing is deleted from Apple Health."
                        : "This removes all uploaded Apple Health data from your server and stops syncing on this \(UIDevice.current.model). Plans and written reviews stay. Nothing is deleted from Apple Health.")
                }
            }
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

extension AppleHealthStatus.Uploader {
    /// iOS gives apps only "iPhone" or "iPad" as a device's name.
    var label: String {
        switch name {
        case nil: String(localized: "another device")
        case UIDevice.current.model: String(localized: "your other \(UIDevice.current.model)")
        case "iPhone": String(localized: "your iPhone")
        case "iPad": String(localized: "your iPad")
        case let name?: name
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
            subtitle: String(localized: "Puts your upcoming runs and structured strength workouts in Apple's Workout app on the watch, with each step and its target. They follow your plan as it changes. The SlopMiles app on the watch gets them without this.")
        ) {
            if !watch.isSupported {
                Text(UIDevice.current.userInterfaceIdiom == .pad
                    ? "Apple Watch gets workouts from the iPhone it's paired with. Turn this on in SlopMiles there."
                    : "This device can't schedule workouts for Apple Watch.")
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
            watchAppStatus
        }
        .task { await watch.recheck() }
        .errorAlert($error)
    }

    /// Whether the SlopMiles app on the watch is there and has the plan.
    @ViewBuilder
    private var watchAppStatus: some View {
        switch WatchLink.shared.status {
        case .noWatch: EmptyView()
        case .notInstalled:
            statusRow(Hue.amber.solid, String(localized: "SlopMiles isn't on your watch"))
            Text("Install it from the Watch app on this iPhone to run your plan with it.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
        case .waiting:
            statusRow(Hue.amber.solid, String(localized: "SlopMiles on your watch is waiting for your plan"))
        case .sent(let workouts):
            statusRow(Hue.emerald.solid, workouts == 0 ? String(localized: "SlopMiles on your watch: no upcoming workouts")
                : workouts == 1 ? String(localized: "SlopMiles on your watch: 1 upcoming workout sent")
                : String(localized: "SlopMiles on your watch: \(workouts) upcoming workouts sent"))
        }
    }

    private func statusRow(_ color: Color, _ text: String) -> some View {
        HStack(spacing: 10) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(text).bodyFont(14, weight: .semibold)
        }
    }

    @ViewBuilder
    private var status: some View {
        let problem = watch.isAllowed
            ? watch.lastError
            : String(localized: "SlopMiles isn't allowed to schedule workouts. In the Watch app on this iPhone, open Workout and allow SlopMiles.")
        let count = watch.scheduledCount
        statusRow(
            problem != nil ? Hue.rose.solid : count > 0 ? Hue.emerald.solid : Hue.amber.solid,
            count == 0 ? String(localized: "No upcoming workouts scheduled")
                : count == 1 ? String(localized: "1 upcoming workout scheduled")
                : String(localized: "\(count) upcoming workouts scheduled")
        )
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
