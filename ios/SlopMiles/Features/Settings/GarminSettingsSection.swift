import SwiftUI

/// Server-side Garmin Connect integration (Settings → Connection and Onboarding).
struct GarminSection: View {
    var showsRule = true
    var compact = false

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    @State private var email = ""
    @State private var password = ""
    @State private var serviceTicket = ""
    @State private var useTicketMode = false
    @State private var domain = "garmin.com"

    @State private var mfaSessionID: String?
    @State private var mfaMessage: String?
    @State private var mfaCode = ""

    @State private var isWorking = false
    @State private var statusMessage: String?
    @State private var error: ErrorMessage?
    @State private var confirmingDisconnect = false
    @State private var confirmingClearWorkouts = false
    @State private var confirmingDeleteData = false

    private var garmin: GarminStatus? { session.settings?.garmin }
    private var isConnected: Bool { garmin?.connected == true }
    private var isActive: Bool { session.settings?.dataSource == "garmin" }

    var body: some View {
        SettingsSection(
            String(localized: "Garmin Connect"),
            subtitle: String(localized: "Sync runs, running dynamics, strength workouts, sleep, HRV, Body Battery and VO2max straight from Garmin Connect, and push planned workouts to your Garmin calendar."),
            showsRule: showsRule
        ) {
            if isConnected, let garmin {
                connectedView(garmin)
            } else {
                signInView
            }
            if !compact, let garmin, garmin.hasData {
                deleteDataButton
            }

            if let statusMessage {
                Text(statusMessage)
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.emerald.strongText)
            }
            if let syncErr = garmin?.lastSyncError ?? garmin?.lastWorkoutPushError {
                Text(syncErr)
                    .bodyFont(12)
                    .foregroundStyle(Hue.rose.strongText)
            }
        }
        .errorAlert($error)
    }

    @ViewBuilder
    private var signInView: some View {
        if let mfaSessionID {
            VStack(alignment: .leading, spacing: 12) {
                Text(mfaMessage ?? String(localized: "Enter the verification code Garmin sent you."))
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.secondary)
                TextField("Verification code", text: $mfaCode)
                    .textContentType(.oneTimeCode)
                    .keyboardType(.numberPad)
                    .slopField()
                HStack(spacing: 8) {
                    Button {
                        verifyMfa(sessionID: mfaSessionID)
                    } label: {
                        HStack(spacing: 6) {
                            if isWorking { ProgressView().tint(.white).controlSize(.small) }
                            Text(isWorking ? "Verifying…" : "Verify Code")
                        }
                    }
                    .buttonStyle(AccentButtonStyle(fullWidth: false))
                    .disabled(isWorking || mfaCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)

                    Button("Cancel") {
                        self.mfaSessionID = nil
                        self.mfaMessage = nil
                        self.mfaCode = ""
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isWorking)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                if useTicketMode {
                    FieldLabel(String(localized: "Garmin service ticket")) {
                        TextField("ST-…", text: $serviceTicket)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .slopField()
                    }
                } else {
                    FieldLabel(String(localized: "Garmin email")) {
                        TextField("runner@example.com", text: $email)
                            .textContentType(.username)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .slopField()
                    }
                    FieldLabel(String(localized: "Password")) {
                        SecureField("Password", text: $password)
                            .textContentType(.password)
                            .slopField()
                    }
                }

                HStack(spacing: 10) {
                    Button {
                        signIn()
                    } label: {
                        HStack(spacing: 6) {
                            if isWorking { ProgressView().tint(.white).controlSize(.small) }
                            Text(isWorking ? "Connecting…" : "Sign In to Garmin")
                        }
                    }
                    .buttonStyle(AccentButtonStyle(fullWidth: false))
                    .disabled(
                        isWorking
                            || (useTicketMode
                                ? serviceTicket.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                : email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
                    )

                    Button(useTicketMode ? "Use Email & Password" : "Use Ticket") {
                        useTicketMode.toggle()
                    }
                    .buttonStyle(GhostButtonStyle())
                    .disabled(isWorking)
                }

                Picker("Region", selection: $domain) {
                    Text("Global (garmin.com)").tag("garmin.com")
                    Text("China (garmin.cn)").tag("garmin.cn")
                }
                .pickerStyle(.menu)
                .tint(theme.accent)
                .disabled(isWorking)

                Text("Your Garmin password is never stored. SlopMiles keeps only OAuth tokens on your server.")
                    .bodyFont(11)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
    }

    @ViewBuilder
    private func connectedView(_ garmin: GarminStatus) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Circle()
                    .fill(isActive ? Hue.emerald.solid : Hue.sky.solid)
                    .frame(width: 8, height: 8)
                Text(garmin.accountName ?? String(localized: "Garmin Connect"))
                    .bodyFont(14, weight: .semibold)
                    .foregroundStyle(SlopTheme.ink)
                Spacer(minLength: 0)
                Pill(
                    text: isActive ? String(localized: "Active") : String(localized: "Connected"),
                    hue: isActive ? .emerald : .sky
                )
            }

            if !isActive {
                Button("Use Garmin as Active Source") {
                    run("Couldn't switch to Garmin") {
                        try await session.updateSettings(SettingsPatch(dataSource: "garmin"))
                        await session.refreshAll()
                        statusMessage = String(localized: "Switched active run source to Garmin.")
                    }
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(isWorking)
            }

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                statTile("Workouts", "\(garmin.workoutsCount)")
                statTile("Runs", "\(garmin.runsCount)")
                statTile("Days of metrics", "\(garmin.dailyMetricsCount)")
                statTile("On calendar", "\(garmin.pushedWorkoutsCount)")
            }

            if let synced = garmin.lastSyncAt {
                Text("Last synced \(DateFormatting.relative(synced))")
                    .monoFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
            }

            Toggle(isOn: Binding(
                get: { garmin.autoPushWorkouts },
                set: { enabled in
                    run("Couldn't update Garmin workout push") {
                        _ = try await session.call { try await $0.updateGarminSettings(autoPushWorkouts: enabled) }
                        await session.loadSettings()
                    }
                }
            )) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Push Planned Workouts to Watch")
                        .bodyFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                    Text("Schedules upcoming runs and strength routines on your Garmin Connect calendar.")
                        .bodyFont(11)
                        .foregroundStyle(SlopTheme.muted)
                }
            }
            .tint(theme.accent)
            .disabled(isWorking)

            HStack(spacing: 8) {
                Button {
                    run("Couldn't sync with Garmin") {
                        let res = try await session.call { try await $0.garminSync() }
                        await session.loadSettings()
                        await session.refreshAll()
                        if let counts = res.synced {
                            statusMessage = String(localized: "Synced \(counts.runsUpserted) runs and \(counts.dailyMetricsUpserted) days of metrics.")
                        }
                    }
                } label: {
                    Label(isWorking ? "Working…" : "Sync Now", systemImage: "arrow.clockwise")
                        .labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(isWorking)

                Button {
                    run("Couldn't push workouts to Garmin") {
                        let res = try await session.call { try await $0.pushGarminWorkouts() }
                        await session.loadSettings()
                        let r = res.result
                        // The section shows the server's `lastWorkoutPushError`.
                        guard r.errors.isEmpty else { return }
                        statusMessage = String(localized: "Garmin calendar updated (\(r.pushed) added, \(r.updated) updated, \(r.removed) removed).")
                    }
                } label: {
                    Label("Push Workouts", systemImage: "calendar.badge.plus")
                        .labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
                .disabled(isWorking)
            }

            if !compact {
                HStack(spacing: 12) {
                    if garmin.pushedWorkoutsCount > 0 {
                        Button("Remove Pushed Workouts") { confirmingClearWorkouts = true }
                            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
                            .disabled(isWorking)
                            .confirmationDialog("Remove pushed workouts from Garmin?", isPresented: $confirmingClearWorkouts, titleVisibility: .visible) {
                                Button("Remove Workouts", role: .destructive) {
                                    run("Couldn't remove Garmin workouts") {
                                        let res = try await session.call { try await $0.clearGarminWorkouts() }
                                        await session.loadSettings()
                                        guard res.errors?.isEmpty != false else { return }
                                        statusMessage = String(localized: "Removed \(res.removed) workouts from Garmin Connect.")
                                    }
                                }
                            } message: {
                                Text("This also turns off automatic pushing. Your plans in SlopMiles stay untouched.")
                            }
                    }

                    Button("Disconnect") { confirmingDisconnect = true }
                        .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
                        .disabled(isWorking)
                        .confirmationDialog("Disconnect Garmin Connect?", isPresented: $confirmingDisconnect, titleVisibility: .visible) {
                            Button("Disconnect", role: .destructive) {
                                run("Couldn't disconnect Garmin") {
                                    _ = try await session.call { try await $0.garminDisconnect() }
                                    await session.loadSettings()
                                    statusMessage = String(localized: "Disconnected from Garmin Connect.")
                                }
                            }
                        } message: {
                            Text(garmin.pushedWorkoutsCount > 0
                                ? "SlopMiles removes your Garmin tokens. Synced history stays on your server, and pushed workouts stay on your Garmin calendar unless you remove them first."
                                : "SlopMiles removes your Garmin tokens. Already synced history stays on your server unless you delete it.")
                        }
                }
            }
        }
    }

    private var deleteDataButton: some View {
        Button("Delete Synced Garmin Data") { confirmingDeleteData = true }
            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            .disabled(isWorking)
            .confirmationDialog("Delete synced Garmin data?", isPresented: $confirmingDeleteData, titleVisibility: .visible) {
                Button("Delete Garmin Data", role: .destructive) {
                    run("Couldn't delete Garmin data") {
                        _ = try await session.call { try await $0.deleteGarminData() }
                        await session.refreshAll()
                        statusMessage = String(localized: "Deleted synced Garmin data from SlopMiles.")
                    }
                }
            } message: {
                Text("Deletes Garmin runs, workouts and daily metrics from this server and stops using Garmin for your runs. Nothing is deleted from your Garmin Connect account.")
            }
    }

    private func statTile(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label.uppercased())
                .bodyFont(10, weight: .bold)
                .foregroundStyle(SlopTheme.muted)
            Text(value)
                .monoFont(16, weight: .bold)
                .foregroundStyle(SlopTheme.ink)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .slopOutlined()
    }

    private func signIn() {
        run("Couldn't sign in to Garmin") {
            let res = try await session.call {
                try await $0.garminLogin(
                    email: useTicketMode ? nil : email.trimmingCharacters(in: .whitespacesAndNewlines),
                    password: useTicketMode ? nil : password,
                    serviceTicket: useTicketMode ? serviceTicket.trimmingCharacters(in: .whitespacesAndNewlines) : nil,
                    domain: domain,
                    enable: true
                )
            }
            if res.status == "mfa_required", let sessionID = res.mfaSessionId {
                mfaSessionID = sessionID
                mfaMessage = res.message
                mfaCode = ""
                password = ""
                return
            }
            password = ""
            serviceTicket = ""
            await syncAfterSignIn()
        }
    }

    /// Signing in worked by now, so a failed first sync shows as a sync error, not a sign-in one.
    private func syncAfterSignIn() async {
        await session.loadSettings()
        let result = try? await session.call { try await $0.garminSync() }
        await session.refreshAll()
        if let counts = result?.synced {
            statusMessage = String(localized: "Connected and synced \(counts.runsUpserted) runs from Garmin.")
        } else {
            statusMessage = String(localized: "Connected to Garmin Connect.")
        }
    }

    private func verifyMfa(sessionID: String) {
        run("Couldn't verify Garmin code") {
            _ = try await session.call {
                try await $0.garminVerifyMfa(
                    mfaSessionID: sessionID,
                    code: mfaCode.trimmingCharacters(in: .whitespacesAndNewlines),
                    enable: true
                )
            }
            mfaSessionID = nil
            mfaMessage = nil
            mfaCode = ""
            await syncAfterSignIn()
        }
    }

    private func run(_ title: LocalizedStringResource, _ work: @escaping () async throws -> Void) {
        statusMessage = nil
        isWorking = true
        Task {
            defer { isWorking = false }
            await $error.capture(title, work)
        }
    }
}
