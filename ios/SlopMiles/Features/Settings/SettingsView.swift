import SwiftUI

/// Settings, laid out like the web's: a tab strip, then open sections with display headings.
/// The theme color and light/dark mode save to the server; everything else is edited in the
/// web app (MOBILE_API.md).
struct SettingsView: View {
    enum Page: String, CaseIterable, Identifiable {
        case profile, coach, connection
        var id: Self { self }

        var title: String {
            switch self {
            case .profile: String(localized: "Profile & Theme")
            case .coach: String(localized: "Coach")
            case .connection: String(localized: "Connection")
            }
        }
    }

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var page: Page = .profile

    var body: some View {
        VStack(spacing: 0) {
            tabStrip
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    switch page {
                    case .profile: ProfilePage()
                    case .coach: CoachPage()
                    case .connection: ConnectionPage()
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 24)
                .padding(.bottom, 32)
            }
            .refreshable { await session.loadSettings() }
        }
        .slopScreenBackground()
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
private struct SettingsSection<Content: View, Accessory: View>: View {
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
private struct ReadOnlyField: View {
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
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?

    var body: some View {
        if let settings = session.settings {
            VStack(alignment: .leading, spacing: 28) {
                profile(settings)
                if let vdot = settings.currentVdot {
                    vdotSection(vdot)
                }
                themeSection(settings)
            }
            .errorAlert($error)
        } else {
            LoadingView(title: "Loading settings…")
                .frame(minHeight: 240)
        }
    }

    private func profile(_ settings: AppSettings) -> some View {
        let athlete = settings.athlete
        return SettingsSection(
            String(localized: "Training Profile"),
            subtitle: String(localized: "Edit your profile in the SlopMiles web app."),
            showsRule: false
        ) {
            ReadOnlyField(label: String(localized: "Name"), value: athlete.name.nonEmpty ?? String(localized: "Runner"))
            if let goal = athlete.goalEvent?.nonEmpty {
                ReadOnlyField(label: String(localized: "General Goal"), value: goal, multiline: true)
            }
            HStack(alignment: .top, spacing: 12) {
                ReadOnlyField(
                    label: String(localized: "Run Days / Week"),
                    value: athlete.runDaysPerWeek.map { "\($0)" } ?? String(localized: "Flexible")
                )
                ReadOnlyField(
                    label: String(localized: "Long Run Day"),
                    value: athlete.preferredLongRunDay?.nonEmpty?.capitalized ?? String(localized: "No preference")
                )
            }
            ReadOnlyField(
                label: String(localized: "Units"),
                value: athlete.units == .mi ? String(localized: "Miles (mi & min/mi)") : String(localized: "Kilometers (km & min/km)")
            )
            if let philosophy = athlete.coachingPhilosophy?.nonEmpty {
                ReadOnlyField(label: String(localized: "Coaching Style & Philosophy"), value: philosophy, multiline: true)
            }
            if let constraints = athlete.injuriesOrConstraints?.nonEmpty {
                ReadOnlyField(label: String(localized: "Injuries & Constraints"), value: constraints, multiline: true)
            }
        }
    }

    private func vdotSection(_ vdot: VdotRecord) -> some View {
        SettingsSection(String(localized: "Training Paces")) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                EyebrowText("VDOT")
                Text(vdot.value.formatted(.number.precision(.fractionLength(1))))
                    .monoFont(24)
                Spacer()
                Text(DateFormatting.monthDay(vdot.effortDate))
                    .monoFont(11, weight: .semibold)
                    .foregroundStyle(SlopTheme.muted)
            }
            Text(vdot.detail)
                .bodyFont(13)
                .foregroundStyle(SlopTheme.body)
        }
    }

    private func themeSection(_ settings: AppSettings) -> some View {
        let mode = AppearancePreference(rawValue: settings.themeMode ?? "") ?? .system
        return SettingsSection(String(localized: "Theme")) {
            AppearancePicker(selection: mode) { next in
                Task { await $error.capture("Couldn't save appearance") { try await session.setAppearance(next) } }
            }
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

private struct AppearancePicker: View {
    let selection: AppearancePreference
    let onSelect: (AppearancePreference) -> Void

    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 2) {
            option(.system, label: String(localized: "System"), symbol: "display")
            option(.light, label: String(localized: "Light"), symbol: "sun.max")
            option(.dark, label: String(localized: "Dark"), symbol: "moon")
        }
        .padding(2)
        .background(theme.panel, in: .rect(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Appearance mode")
    }

    private func option(_ mode: AppearancePreference, label: String, symbol: String) -> some View {
        let active = selection == mode
        return Button {
            onSelect(mode)
        } label: {
            Label(label, systemImage: symbol)
                .labelStyle(TightLabelStyle())
                .bodyFont(12, weight: .bold)
                .foregroundStyle(active ? SlopTheme.ink : SlopTheme.secondary)
                .frame(maxWidth: .infinity, minHeight: 36)
                .background(active ? theme.ground : .clear, in: .rect(cornerRadius: 10))
                .overlay {
                    if active { RoundedRectangle(cornerRadius: 10).strokeBorder(SlopTheme.border) }
                }
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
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
    @State private var memories: [CoachMemory] = []
    @State private var hasLoaded = false
    @State private var error: ErrorMessage?

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            if let settings = session.settings {
                SettingsSection(String(localized: "Auto-Review"), subtitle: String(localized: "When your coach writes the weekly review and next week's plan."), showsRule: false) {
                    HStack(spacing: 12) {
                        ReadOnlyField(label: String(localized: "Schedule"), value: reviewSchedule(settings.schedule))
                        ReadOnlyField(label: String(localized: "Look Back"), value: String(localized: "\(settings.schedule.lookbackDays) days"))
                    }
                    ReadOnlyField(label: String(localized: "Time Zone"), value: settings.schedule.timezone)
                }
            }

            SettingsSection(
                String(localized: "Coach Memories"),
                subtitle: String(localized: "Injuries, preferences and goals your coach remembers from chat."),
                showsRule: session.settings != nil
            ) {
                if !hasLoaded {
                    LoadingView(title: "Loading memories…").frame(height: 80)
                } else if memories.isEmpty {
                    Text("No memories yet. Mention injuries, preferences or goals in chat and your coach will remember them.")
                        .bodyFont(13)
                        .foregroundStyle(SlopTheme.muted)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(memories.enumerated()), id: \.element.id) { index, memory in
                            if index > 0 { Hairline() }
                            memoryRow(memory)
                        }
                    }
                    .slopOutlined()
                }
            }
        }
        .task { await load() }
        .errorAlert($error)
    }

    private func memoryRow(_ memory: CoachMemory) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Pill(text: memory.category.capitalized, hue: .sky)
                Text(memory.content)
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.ink)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task {
                    await $error.capture("Couldn't delete memory") {
                        memories = try await session.call { try await $0.deleteMemory(id: memory.id) }
                    }
                }
            } label: {
                Image(systemName: "trash")
                    .font(.system(size: 13))
                    .foregroundStyle(SlopTheme.faint)
                    .frame(width: 36, height: 36)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Forget memory")
        }
        .padding(12)
    }

    private func load() async {
        await $error.capture("Couldn't load memories") {
            memories = try await session.call { try await $0.memories() }
        }
        hasLoaded = true
    }

    private func reviewSchedule(_ schedule: ScheduleConfig) -> String {
        guard schedule.enabled else { return String(localized: "Off") }
        let weekday = Calendar.current.weekdaySymbols[safe: schedule.dayOfWeek] ?? ""
        let time = DateFormatting.clockTime(String(format: "%02d:%02d", schedule.hour, schedule.minute))
        return "\(weekday) \(time)"
    }
}

// MARK: - Connection

private struct ConnectionPage: View {
    @Environment(AppModel.self) private var model
    @Environment(AppSession.self) private var session
    @Environment(\.openURL) private var openURL
    @Environment(\.slop) private var theme

    @State private var confirmingSignOut = false
    @State private var authSession: AuthSessionSummary?

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            AppleHealthSection()

            SettingsSection(String(localized: "Strava")) {
                if let settings = session.settings {
                    HStack(spacing: 10) {
                        Circle()
                            .fill(settings.stravaConnected ? Hue.emerald.solid : settings.dataSource == "demo" ? Hue.amber.solid : Hue.rose.solid)
                            .frame(width: 8, height: 8)
                        Text(stravaStatus(settings))
                            .bodyFont(14, weight: .semibold)
                    }
                    Text(settings.dataSource == "apple_health"
                        ? String(localized: "Not used while Apple Health is on. Connect Strava and choose AI models in the web app.")
                        : String(localized: "Connect Strava and choose AI models in the web app."))
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                }
            }

            SettingsSection(String(localized: "This Device")) {
                ReadOnlyField(label: String(localized: "Server"), value: session.client.baseURL.absoluteString)
                if let authSession {
                    HStack(spacing: 12) {
                        ReadOnlyField(label: String(localized: "Device"), value: authSession.label)
                        ReadOnlyField(label: String(localized: "Paired"), value: DateFormatting.relative(authSession.createdAt))
                    }
                } else if session.client.token == nil {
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
                        Label(session.client.token == nil ? "Disconnect" : "Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                            .labelStyle(TightLabelStyle())
                            .foregroundStyle(Hue.rose.strongText)
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
            }

            Text("SlopMiles for iOS \(Bundle.main.appVersion) · API v\(APIClient.apiVersion)")
                .monoFont(11, weight: .medium)
                .foregroundStyle(SlopTheme.faint)
                .frame(maxWidth: .infinity)
        }
        .confirmationDialog(
            "Sign out of \(session.client.baseURL.host() ?? "this server")?",
            isPresented: $confirmingSignOut,
            titleVisibility: .visible
        ) {
            Button("Sign Out", role: .destructive) {
                Task { await model.signOut() }
            }
        } message: {
            Text("This revokes the app's token on the server. You'll need a new login code to pair again.")
        }
        .task {
            authSession = try? await session.call { try await $0.authStatus() }.session
        }
    }

    private func stravaStatus(_ settings: AppSettings) -> String {
        if settings.stravaConnected {
            let name = settings.stravaAthleteName ?? String(localized: "Connected")
            return settings.dataSource == "apple_health" ? String(localized: "\(name) · paused") : name
        }
        if settings.dataSource == "demo" { return String(localized: "Using demo data") }
        return String(localized: "Not connected")
    }
}

// MARK: - Apple Health

private struct AppleHealthSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?
    @State private var confirmingDisable = false
    @State private var confirmingDelete = false
    @State private var isWorking = false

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
                    get: { health.isEnabled },
                    set: { on in
                        if on {
                            run("Couldn't turn on Apple Health") { try await health.enable() }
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
                .disabled(isWorking)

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
            Text("SlopMiles switches back to Strava, or demo data if Strava isn't connected. Uploaded Apple Health data stays on your server.")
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
            Text(statusText)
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

    private var statusText: String {
        if health.isSyncing && health.lastSyncedAt == nil { return String(localized: "Uploading your history…") }
        if !isActive {
            return String(localized: "Uploading, but \(session.dataSourceLabel) is the active source")
        }
        if let date = health.lastSyncedAt {
            return String(localized: "Active · synced \(date.formatted(.relative(presentation: .named)))")
        }
        return String(localized: "Active")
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
        .disabled(isWorking)
    }

    private func run(_ title: LocalizedStringResource, _ action: @escaping () async throws -> Void) {
        Task {
            isWorking = true
            defer { isWorking = false }
            await $error.capture(title) { try await action() }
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
