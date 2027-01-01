import SwiftUI
import UIKit

/// Settings → Notifications, like the web's: turn push on for this device (when the server has
/// an APNs key), choose which notifications the server sends, and manage every device that
/// receives them.
struct NotificationsPage: View {
    let onOpenProfile: () -> Void
    let onOpenCoach: () -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.scenePhase) private var scenePhase
    @State private var loadError: String?

    private var push: PushStore { session.push }

    var body: some View {
        VStack(alignment: .leading, spacing: 28) {
            // Hidden while the server has no way to send to this device.
            if push.offersNativePush {
                ThisDeviceSection()
            }
            if let config = push.config {
                AlertPreferencesSection(config: config, onOpenProfile: onOpenProfile, onOpenCoach: onOpenCoach)
                PushDevicesSection()
            } else if let loadError {
                RuledCallout(color: Hue.rose.solid) {
                    Text("Couldn't load notification settings: \(loadError)")
                        .bodyFont(12)
                    Button("Try Again") { Task { await load() } }
                        .buttonStyle(GhostButtonStyle(color: SlopTheme.ink))
                }
            } else {
                LoadingView(title: "Loading notifications…")
                    .frame(minHeight: 200)
            }
        }
        .task { await load() }
        .onChange(of: scenePhase) { _, phase in
            // Back from the Settings app, where notifications may have been turned on or off.
            if phase == .active { Task { await PushRegistrar.shared.refreshAuthorizationStatus() } }
        }
    }

    private func load() async {
        do {
            try await push.load()
            loadError = nil
        } catch {
            loadError = error.localizedDescription
        }
    }
}

// MARK: - This device

private struct ThisDeviceSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.openURL) private var openURL
    @State private var isWorking = false
    @State private var isTesting = false
    @State private var feedback: (ok: Bool, text: String)?
    @State private var error: ErrorMessage?

    private var push: PushStore { session.push }
    private var registrar: PushRegistrar { .shared }
    private var isDenied: Bool { registrar.authorizationStatus == .denied }
    private var serverReady: Bool { push.canDeliver }

    var body: some View {
        SettingsSection(
            String(localized: "Push Notifications"),
            subtitle: session.hasCoach
                ? String(localized: "Notifications on this \(UIDevice.current.model) for scheduled workouts, weekly coaching reviews, end-of-cycle assessments and coach replies.")
                : String(localized: "Notifications on this \(UIDevice.current.model) for scheduled workouts."),
            showsRule: false
        ) {
            statusPill
        } content: {
            if push.hasLoaded {
                guidance
                actions
                if let feedback {
                    RuledCallout(color: feedback.ok ? Hue.emerald.solid : Hue.rose.solid) {
                        Text(feedback.text).bodyFont(12, weight: .semibold)
                    }
                }
            }
        }
        .errorAlert($error)
    }

    @ViewBuilder
    private var statusPill: some View {
        if !push.hasLoaded {
            EmptyView()
        } else if push.isEnabledOnThisDevice && !isDenied {
            Pill(text: String(localized: "Active"), hue: .emerald, systemImage: "checkmark.circle.fill", strong: true)
        } else if isDenied {
            Pill(text: String(localized: "Blocked"), hue: .rose, strong: true)
        } else if !serverReady {
            Pill(text: String(localized: "Server setup needed"), hue: .amber, strong: true)
        } else {
            Pill(text: String(localized: "Not enabled"), hue: .stone)
        }
    }

    @ViewBuilder
    private var guidance: some View {
        if push.serverLacksNativePush {
            RuledCallout(color: Hue.amber.solid) {
                Text("Update your SlopMiles server for \(UIDevice.current.model) notifications")
                    .bodyFont(13, weight: .bold)
                Text("This server only sends browser (Web Push) notifications. Update it to a version with native iOS push.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.body)
            }
        } else if !serverReady {
            RuledCallout(color: Hue.amber.solid) {
                Text("Add an APNs key to your server")
                    .bodyFont(13, weight: .bold)
                Text("Native notifications go through Apple's push service, which needs a key from your Apple Developer account. Set `APNS_KEY_ID` and `APNS_TEAM_ID` in the server's `.env` and put `AuthKey_<KEY_ID>.p8` in its `data` folder. DEPLOY.md has the steps.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.body)
                if let detail = push.apns?.error {
                    Text(detail)
                        .monoFont(11, weight: .medium)
                        .foregroundStyle(Hue.rose.strongText)
                }
            }
        }

        if isDenied {
            RuledCallout(color: Hue.rose.solid) {
                Text("Notifications are turned off for SlopMiles")
                    .bodyFont(13, weight: .bold)
                Text("Turn on Allow Notifications in the Settings app, then come back.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.body)
                Button {
                    if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                } label: {
                    Label("Open Settings", systemImage: "gear").labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
            }
        }
    }

    @ViewBuilder
    private var actions: some View {
        if push.isEnabledOnThisDevice {
            FlowLayout(spacing: 8, lineSpacing: 8) {
                Button {
                    Task { await sendTest() }
                } label: {
                    if isTesting {
                        ProgressView().controlSize(.small).tint(.white)
                    } else {
                        Label("Send Test Notification", systemImage: "paperplane").labelStyle(TightLabelStyle())
                    }
                }
                .buttonStyle(AccentButtonStyle(fullWidth: false))
                .disabled(isTesting || isWorking)

                Button {
                    run("Couldn't turn off notifications") {
                        try await push.disable()
                        feedback = (true, String(localized: "Notifications are off on this \(UIDevice.current.model)."))
                    }
                } label: {
                    Label("Turn Off on This \(UIDevice.current.model)", systemImage: "bell.slash").labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(isWorking)
            }
        } else if !push.serverLacksNativePush && !isDenied {
            Button {
                run("Couldn't turn on notifications") {
                    try await push.enable()
                    feedback = serverReady
                        ? (true, String(localized: "Notifications are on. Send a test to check delivery."))
                        : (true, String(localized: "This \(UIDevice.current.model) is registered. Notifications start once the server has an APNs key."))
                }
            } label: {
                if isWorking {
                    ProgressView().controlSize(.small).tint(.white)
                } else {
                    Label("Turn On Notifications", systemImage: "bell.badge").labelStyle(TightLabelStyle())
                }
            }
            .buttonStyle(AccentButtonStyle(fullWidth: false))
            .disabled(isWorking)
        }
    }

    private func sendTest() async {
        feedback = nil
        isTesting = true
        defer { isTesting = false }
        do {
            let result = try await push.sendTest(toThisDevice: true)
            feedback = result.ok
                ? (true, String(localized: "Test notification sent. It should arrive in a few seconds."))
                : (false, result.error ?? String(localized: "Couldn't deliver the test notification."))
        } catch {
            feedback = (false, error.localizedDescription)
        }
    }

    private func run(_ title: LocalizedStringResource, _ action: @escaping () async throws -> Void) {
        feedback = nil
        Task {
            isWorking = true
            defer { isWorking = false }
            await $error.capture(title) { try await action() }
        }
    }
}

// MARK: - Reminders without a server

/// Workout reminders that this phone sets itself.
struct RemindersPage: View {
    let onOpenProfile: () -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var error: ErrorMessage?

    private var registrar: PushRegistrar { .shared }
    private var isOn: Bool { registrar.isAuthorized && session.settings?.notifications?.workoutsEnabled == true }

    var body: some View {
        SettingsSection(String(localized: "Workout Reminders"), showsRule: false) {
            Toggle(isOn: Binding(get: { isOn }, set: setOn)) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Remind Me About Workouts").bodyFont(14, weight: .bold).foregroundStyle(SlopTheme.ink)
                    Text("For workouts you put on a day. Skipped once they're done.").bodyFont(12).foregroundStyle(SlopTheme.muted)
                }
            }
            .tint(theme.accent)
            .disabled(registrar.authorizationStatus == .denied)
            if registrar.authorizationStatus == .denied {
                RuledCallout(color: Hue.rose.solid) {
                    Text("Notifications are turned off for SlopMiles").bodyFont(13, weight: .bold)
                    Button {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { openURL(url) }
                    } label: {
                        Label("Open Settings", systemImage: "gear").labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
            }
            if isOn, let config = session.settings?.notifications {
                LeadTimePicker(minutes: config.workoutLeadMinutes) { save(PushConfigPatch(workoutLeadMinutes: $0)) }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("Workout times: \(WorkoutTimeGroups.summary(session.settings?.defaultWorkoutTimes))")
                        .bodyFont(12).foregroundStyle(SlopTheme.muted)
                    Button("Edit", action: onOpenProfile)
                        .bodyFont(12, weight: .bold).foregroundStyle(theme.accent).buttonStyle(.plain)
                }
            }
        }
        .task { await registrar.refreshAuthorizationStatus() }
        .onChange(of: scenePhase) { _, phase in
            // Back from the Settings app, where notifications may have been turned on or off.
            guard phase == .active else { return }
            Task {
                await registrar.refreshAuthorizationStatus()
                session.updateReminders()
            }
        }
        .errorAlert($error)
    }

    private func setOn(_ on: Bool) {
        Task {
            await $error.capture("Couldn't change reminders") {
                if on, !registrar.isAuthorized, try await !registrar.requestAuthorization() { return }
                try await update(PushConfigPatch(workoutsEnabled: on))
            }
        }
    }

    private func save(_ patch: PushConfigPatch) {
        Task { await $error.capture("Couldn't change reminders") { try await update(patch) } }
    }

    private func update(_ patch: PushConfigPatch) async throws {
        session.applySettings(try await session.call { try await $0.updatePushConfig(patch) }.settings)
        session.updateReminders()
    }
}

private struct LeadTimePicker: View {
    let minutes: Int
    let onChange: (Int) -> Void

    /// The web's `WORKOUT_LEAD_TIME_OPTIONS`.
    static let leadTimeOptions: [(minutes: Int, label: LocalizedStringResource)] = [
        (0, "At scheduled time"),
        (15, "15 minutes before"),
        (30, "30 minutes before"),
        (45, "45 minutes before"),
        (60, "1 hour before"),
        (90, "1.5 hours before"),
        (120, "2 hours before"),
        (180, "3 hours before"),
        (720, "12 hours before"),
        (1440, "1 day before"),
    ]

    var body: some View {
        FieldLabel(String(localized: "Notify Before Workout")) {
            Picker("Notify Before Workout", selection: Binding(get: { minutes }, set: { onChange($0) })) {
                if !Self.leadTimeOptions.contains(where: { $0.minutes == minutes }) {
                    Text("\(minutes) minutes before").tag(minutes)
                }
                ForEach(Self.leadTimeOptions, id: \.minutes) { option in
                    Text(option.label).tag(option.minutes)
                }
            }
            .menuPickerField()
        }
    }
}

// MARK: - Alert preferences

private struct AlertPreferencesSection: View {
    let config: PushNotificationConfig
    let onOpenProfile: () -> Void
    let onOpenCoach: () -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?

    var body: some View {
        SettingsSection(
            String(localized: "Alert Preferences"),
            subtitle: String(localized: "For every device, including browsers."),
            // First on the page when this device can't get notifications.
            showsRule: session.push.offersNativePush
        ) {
            VStack(alignment: .leading, spacing: 0) {
                toggleRow(
                    String(localized: "Workouts"),
                    detail: String(localized: "Sent relative to each workout's scheduled time. Skipped on rest days and completed workouts."),
                    isOn: config.workoutsEnabled
                ) { save(PushConfigPatch(workoutsEnabled: $0)) }

                if config.workoutsEnabled {
                    workoutTiming
                        .padding(.bottom, 16)
                }

                if session.hasCoach { fromTheCoach }
            }
        }
        .errorAlert($error)
    }

    @ViewBuilder
    private var fromTheCoach: some View {
                Hairline()
                toggleRow(
                    String(localized: "Weekly Reviews"),
                    detail: String(localized: "When your coach finishes the weekly review and next week's plan, or updates them after new runs."),
                    isOn: config.weeklyReviewsEnabled
                ) { save(PushConfigPatch(weeklyReviewsEnabled: $0)) }

                Hairline()
                toggleRow(
                    String(localized: "Assessments"),
                    detail: String(localized: "When an initial or end-of-cycle assessment and its roadmap are ready."),
                    isOn: config.assessmentsEnabled
                ) { save(PushConfigPatch(assessmentsEnabled: $0)) }

                if let chatRepliesEnabled = config.chatRepliesEnabled {
                    Hairline()
                    toggleRow(
                        String(localized: "Coach Replies"),
                        detail: String(localized: "When your coach answers a chat message after you've left the chat."),
                        isOn: chatRepliesEnabled
                    ) { save(PushConfigPatch(chatRepliesEnabled: $0)) }
                }
    }

    private func toggleRow(_ title: String, detail: String, isOn: Bool, onChange: @escaping @MainActor (Bool) -> Void) -> some View {
        Toggle(isOn: Binding(get: { isOn }, set: onChange)) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .bodyFont(14, weight: .bold)
                    .foregroundStyle(SlopTheme.ink)
                Text(detail)
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(theme.accent)
        .padding(.vertical, 14)
    }

    private var workoutTiming: some View {
        VStack(alignment: .leading, spacing: 12) {
            LeadTimePicker(minutes: config.workoutLeadMinutes) { save(PushConfigPatch(workoutLeadMinutes: $0)) }

            VStack(alignment: .leading, spacing: 6) {
                linkRow(
                    String(localized: "Time zone: \(session.settings?.schedule.timezone.replacingOccurrences(of: "_", with: " ") ?? String(localized: "System"))"),
                    action: String(localized: "Change"),
                    onTap: onOpenCoach
                )
                linkRow(
                    String(localized: "Workout times: \(WorkoutTimeGroups.summary(session.settings?.defaultWorkoutTimes))"),
                    action: String(localized: "Edit"),
                    onTap: onOpenProfile
                )
                Text("Move a single workout from its day on the Training tab.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
    }

    private func linkRow(_ text: String, action: String, onTap: @escaping () -> Void) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(text)
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button(action, action: onTap)
                .bodyFont(12, weight: .bold)
                .foregroundStyle(theme.accent)
                .buttonStyle(.plain)
        }
    }

    private func save(_ patch: PushConfigPatch) {
        Task {
            await $error.capture("Couldn't save notification settings") {
                try await session.push.updateConfig(patch)
            }
        }
    }
}

// MARK: - Devices

private struct PushDevicesSection: View {
    @Environment(AppSession.self) private var session
    @State private var removingID: String?
    @State private var isTestingAll = false
    @State private var testFeedback: (ok: Bool, text: String)?
    @State private var error: ErrorMessage?

    private var push: PushStore { session.push }

    var body: some View {
        SettingsSection(
            String(localized: "Subscribed Devices"),
            subtitle: String(localized: "Browsers, phones and tablets that receive notifications.")
        ) {
            if push.devices.count > 1 {
                Button {
                    Task { await testAll() }
                } label: {
                    if isTestingAll { ProgressView().controlSize(.small) } else { Text("Test All") }
                }
                .buttonStyle(GhostButtonStyle(color: SlopTheme.ink))
                .disabled(isTestingAll)
            }
        } content: {
            if push.devices.isEmpty {
                Text("No devices receive notifications yet.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(push.devices.enumerated()), id: \.element.id) { index, device in
                        if index > 0 { Hairline() }
                        row(device)
                    }
                }
                .slopOutlined()
            }
            if let testFeedback {
                RuledCallout(color: testFeedback.ok ? Hue.emerald.solid : Hue.rose.solid) {
                    Text(testFeedback.text).bodyFont(12, weight: .semibold)
                }
            }
        }
        .errorAlert($error)
    }

    private func row(_ device: PushDevice) -> some View {
        HStack(spacing: 10) {
            Image(systemName: device.isNative ? "iphone" : "globe")
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(SlopTheme.muted)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(device.label)
                        .bodyFont(14, weight: .bold)
                        .foregroundStyle(SlopTheme.ink)
                        .lineLimit(1)
                    if device.id == push.thisDeviceID {
                        Pill(text: String(localized: "This device"), hue: .emerald)
                    }
                }
                Text(details(device))
                    .monoFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if let lastError = device.lastError {
                    Text("Last error: \(lastError)")
                        .bodyFont(11)
                        .foregroundStyle(Hue.rose.strongText)
                        .lineLimit(3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { await remove(device) }
            } label: {
                if removingID == device.id {
                    ProgressView().controlSize(.small)
                } else {
                    Text("Remove")
                }
            }
            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            .disabled(removingID != nil)
            .accessibilityLabel("Remove \(device.label)")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }

    /// One fact per line: joined up, they don't fit beside the Remove button on a phone.
    private func details(_ device: PushDevice) -> String {
        var lines = [device.endpointHost, String(localized: "Added \(DateFormatting.relative(device.createdAt))")]
        if let lastSentAt = device.lastSentAt {
            lines.append(String(localized: "Last sent \(DateFormatting.relative(lastSentAt))"))
        }
        return lines.joined(separator: "\n")
    }

    private func remove(_ device: PushDevice) async {
        removingID = device.id
        defer { removingID = nil }
        await $error.capture("Couldn't remove \(device.label)") { try await push.remove(device) }
    }

    private func testAll() async {
        testFeedback = nil
        isTestingAll = true
        defer { isTestingAll = false }
        do {
            let result = try await push.sendTest(toThisDevice: false)
            if result.ok {
                testFeedback = (true, result.failed > 0
                    ? String(localized: "Sent to \(result.sent) devices; \(result.failed) failed.")
                    : String(localized: "Sent to \(result.sent) devices."))
            } else {
                testFeedback = (false, result.error ?? String(localized: "Couldn't deliver the test notification."))
            }
        } catch {
            testFeedback = (false, error.localizedDescription)
        }
    }
}
