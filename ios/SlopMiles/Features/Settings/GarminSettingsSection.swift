import SwiftUI

/// Server-side Garmin Connect integration (Settings → Connection and Onboarding).
struct GarminSection: View {
    var showsRule = true
    var compact = false

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    @State private var apiKey = ""

    @State private var isWorking = false
    @State private var statusMessage: String?
    @State private var error: ErrorMessage?
    @State private var confirmingDisconnect = false
    @State private var confirmingDeleteData = false

    private var garmin: GarminStatus? { session.settings?.garmin }
    private var isConnected: Bool { garmin?.connected == true }
    private var isActive: Bool { session.settings?.dataSource == "garmin" }

    var body: some View {
        SettingsSection(
            String(localized: "Garmin Connect"),
            subtitle: String(localized: "Sync runs, running dynamics, strength workouts, sleep, HRV, Body Battery and VO2max with Garmin's official Personal API. It is read-only, so planned workouts can't be sent to a Garmin watch."),
            showsRule: showsRule
        ) {
            if isConnected, let garmin {
                connectedView(garmin)
            } else {
                connectView
            }
            if !compact, let garmin, garmin.hasData {
                deleteDataButton
            }

            if let statusMessage {
                Text(statusMessage)
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.emerald.strongText)
            }
            if let syncErr = garmin?.lastSyncError {
                Text(syncErr)
                    .bodyFont(12)
                    .foregroundStyle(Hue.rose.strongText)
            }
        }
        .errorAlert($error)
    }

    private var trimmedKey: String { apiKey.trimmingCharacters(in: .whitespacesAndNewlines) }

    @ViewBuilder
    private var connectView: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 6) {
                if let url = URL(string: "https://connect.garmin.com/app/settings/personalApiToken") {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text("1.")
                        Link("Open Personal API Key on Garmin Connect", destination: url)
                            .fontWeight(.semibold)
                            .underline()
                            .foregroundStyle(theme.accent)
                    }
                }
                Text("2. Sign in there, choose Create Key, and pick how long it should last, up to a year.")
                Text("3. Copy the key, which Garmin shows only once, and paste it here.")
            }
            .bodyFont(12)
            .foregroundStyle(SlopTheme.secondary)

            FieldLabel(String(localized: "Garmin API key")) {
                SecureField("Paste your key", text: $apiKey)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { if !isWorking, !trimmedKey.isEmpty { connect() } }
                    .slopField()
            }

            Button {
                connect()
            } label: {
                HStack(spacing: 6) {
                    if isWorking { ProgressView().tint(.white).controlSize(.small) }
                    Text(isWorking ? "Connecting…" : "Connect Garmin")
                }
            }
            .buttonStyle(AccentButtonStyle(fullWidth: false))
            .disabled(isWorking || trimmedKey.isEmpty)

            Text("The key stays on your server. You can delete it on Garmin Connect at any time.")
                .bodyFont(11)
                .foregroundStyle(SlopTheme.muted)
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

            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                statTile("Workouts", "\(garmin.workoutsCount)")
                statTile("Runs", "\(garmin.runsCount)")
                statTile("Days", "\(garmin.dailyMetricsCount)")
            }

            if let synced = garmin.lastSyncAt {
                Text("Last synced \(DateFormatting.relative(synced))")
                    .monoFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
            }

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

            if !compact {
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
                        Text("SlopMiles forgets your API key. Already synced history stays on your server unless you delete it. To revoke the key itself, delete it on Garmin Connect.")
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
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(10)
        .slopOutlined()
    }

    private func connect() {
        run("Couldn't connect Garmin") {
            _ = try await session.call { try await $0.garminConnect(apiKey: trimmedKey) }
            apiKey = ""
            await syncAfterConnecting()
        }
    }

    /// The key works by now, so a failed first sync shows as a sync error, not a connection one.
    private func syncAfterConnecting() async {
        await session.loadSettings()
        let result = try? await session.call { try await $0.garminSync() }
        await session.refreshAll()
        if let counts = result?.synced {
            statusMessage = String(localized: "Connected and synced \(counts.runsUpserted) runs from Garmin.")
        } else {
            statusMessage = String(localized: "Connected to Garmin Connect.")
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
