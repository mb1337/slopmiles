import SwiftUI

// MARK: - Strava

/// Strava status, plus testing the connection, importing older runs and disconnecting.
/// Authorizing Strava stays in the web app: its OAuth callback needs the browser session.
struct StravaSection: View {
    let settings: AppSettings

    @Environment(AppSession.self) private var session
    @Environment(\.openURL) private var openURL
    @State private var isTesting = false
    @State private var isImporting = false
    @State private var testResult: StravaTestResult?
    @State private var testError: String?
    @State private var importMessage: String?
    @State private var confirmingDisconnect = false
    @State private var error: ErrorMessage?

    private var usesStrava: Bool { settings.dataSource == "strava_api" }

    var body: some View {
        SettingsSection(String(localized: "Strava")) {
            HStack(spacing: 10) {
                Circle()
                    .fill(settings.stravaConnected ? Hue.emerald.solid : settings.dataSource == "demo" ? Hue.amber.solid : Hue.rose.solid)
                    .frame(width: 8, height: 8)
                Text(status)
                    .bodyFont(14, weight: .semibold)
            }

            if settings.stravaConnected {
                FlowLayout(spacing: 8, lineSpacing: 8) {
                    Button {
                        Task { await test() }
                    } label: {
                        Label(isTesting ? "Testing…" : "Test Connection", systemImage: "arrow.triangle.2.circlepath")
                            .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isTesting)

                    if usesStrava {
                        Button {
                            Task { await importHistory() }
                        } label: {
                            Label(isImporting ? "Importing…" : "Import 90d History", systemImage: "clock.arrow.circlepath")
                                .labelStyle(TightLabelStyle())
                        }
                        .buttonStyle(OutlineButtonStyle())
                        .disabled(isImporting)
                    }

                    Button {
                        confirmingDisconnect = true
                    } label: {
                        Label("Disconnect", systemImage: "link.badge.minus")
                            .labelStyle(TightLabelStyle())
                            .foregroundStyle(Hue.rose.strongText)
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
                result
            }

            Text(settings.dataSource == "apple_health"
                ? String(localized: "Not used while Apple Health is on. Authorize Strava in the web app.")
                : String(localized: "Authorize Strava and manage its webhook in the web app."))
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
            if !settings.stravaConnected {
                Button {
                    openURL(session.client.baseURL.appending(path: "settings/connections"))
                } label: {
                    Label("Open Web App", systemImage: "safari").labelStyle(TightLabelStyle())
                }
                .buttonStyle(OutlineButtonStyle())
            }
        }
        .confirmationDialog("Disconnect Strava?", isPresented: $confirmingDisconnect, titleVisibility: .visible) {
            Button("Disconnect", role: .destructive) {
                Task {
                    await $error.capture("Couldn't disconnect Strava") {
                        try await session.disconnectStrava()
                        testResult = nil
                    }
                }
            }
        } message: {
            Text("SlopMiles forgets your Strava tokens. Synced runs, plans and reviews stay. You can authorize again from the web app.")
        }
        .errorAlert($error)
    }

    private var status: String {
        if settings.stravaConnected {
            let name = settings.stravaAthleteName ?? String(localized: "Connected")
            return settings.dataSource == "apple_health" ? String(localized: "\(name) · paused") : name
        }
        if settings.dataSource == "demo" { return String(localized: "Using demo data") }
        return String(localized: "Not connected")
    }

    @ViewBuilder
    private var result: some View {
        if let testResult {
            RuledCallout(color: Hue.emerald.solid) {
                Text("Connected (\(testResult.athleteName ?? "Strava")) · \(testResult.recentRuns7d ?? 0) runs in 7 days · \(testResult.recentRuns30d ?? 0) in 30 days")
                    .bodyFont(12, weight: .semibold)
                if let latest = testResult.latestRun {
                    Text("Latest: \(latest.name) · \(DateFormatting.relative(latest.startDate)) · \(session.units.distance(km: latest.distanceMeters / 1000))")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.body)
                }
            }
        } else if let testError {
            RuledCallout(color: Hue.rose.solid) {
                Text("Failed: \(testError)")
                    .bodyFont(12)
            }
        }
        if let importMessage {
            Text(importMessage)
                .bodyFont(12, weight: .medium)
                .foregroundStyle(SlopTheme.muted)
        }
    }

    private func test() async {
        isTesting = true
        defer { isTesting = false }
        testResult = nil
        testError = nil
        do {
            testResult = try await session.testStrava()
        } catch {
            testError = error.localizedDescription
        }
    }

    private func importHistory() async {
        isImporting = true
        defer { isImporting = false }
        importMessage = nil
        await $error.capture("Couldn't import history") {
            let count = try await session.backfillRuns(days: 90)
            importMessage = String(localized: "Imported \(count) activities from the last 90 days.")
        }
    }
}

// MARK: - Signed-in devices

/// Browsers and phones signed in to this server; revoke any of them.
struct SignedInDevicesSection: View {
    @Environment(AppModel.self) private var model
    @Environment(AppSession.self) private var session
    @State private var sessions: [AuthSessionSummary] = []
    @State private var hasLoaded = false
    @State private var revokingID: String?
    @State private var confirmingOthers = false
    @State private var error: ErrorMessage?

    private var others: [AuthSessionSummary] { sessions.filter { $0.current != true } }

    var body: some View {
        SettingsSection(
            String(localized: "Signed-In Devices"),
            subtitle: String(localized: "Browsers and phones that can use this server.")
        ) {
            if !others.isEmpty {
                Button("Sign Out Others") { confirmingOthers = true }
                    .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            }
        } content: {
            if !hasLoaded {
                LoadingView(title: "Loading devices…").frame(height: 80)
            } else if sessions.isEmpty {
                Text("No signed-in devices.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(sessions.enumerated()), id: \.element.id) { index, item in
                        if index > 0 { Hairline() }
                        row(item)
                    }
                }
                .slopOutlined()
            }
        }
        .task { await load() }
        .confirmationDialog("Sign out all other devices?", isPresented: $confirmingOthers, titleVisibility: .visible) {
            Button("Sign Out \(others.count) Devices", role: .destructive) {
                Task {
                    await $error.capture("Couldn't sign out other devices") {
                        sessions = try await session.call { try await $0.revokeOtherSessions() }
                    }
                }
            }
        } message: {
            Text("Every browser and phone except this one will need a new login code.")
        }
        .errorAlert($error)
    }

    private func row(_ item: AuthSessionSummary) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(item.label)
                        .bodyFont(14, weight: .bold)
                        .foregroundStyle(SlopTheme.ink)
                        .lineLimit(1)
                    if item.current == true {
                        Pill(text: String(localized: "This device"), hue: .emerald)
                    }
                }
                Text("Signed in \(DateFormatting.relative(item.createdAt)) · active \(DateFormatting.relative(item.lastSeenAt))")
                    .monoFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if item.current != true {
                Button {
                    Task { await revoke(item) }
                } label: {
                    if revokingID == item.id {
                        ProgressView().controlSize(.small)
                    } else {
                        Text("Revoke")
                    }
                }
                .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
                .disabled(revokingID != nil)
                .accessibilityLabel("Revoke \(item.label)")
            }
        }
        .padding(12)
    }

    private func load() async {
        if let list = try? await session.call({ try await $0.authSessions() }) {
            sessions = list
        }
        hasLoaded = true
    }

    private func revoke(_ item: AuthSessionSummary) async {
        revokingID = item.id
        defer { revokingID = nil }
        await $error.capture("Couldn't revoke \(item.label)") {
            sessions = try await session.call { try await $0.revokeSession(id: item.id) }
        }
    }
}

// MARK: - Delete all data

/// Permanently deletes training data on the server (SettingsView.tsx "Delete All Data").
struct DeleteAllDataSection: View {
    @Environment(AppSession.self) private var session
    @State private var confirming = false
    @State private var isDeleting = false
    @State private var deleted = false
    @State private var error: ErrorMessage?

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Delete All Data", systemImage: "exclamationmark.triangle")
                .labelStyle(TightLabelStyle())
                .displayFont(18)
                .foregroundStyle(SlopTheme.ink)
            Text("Permanently remove all synced runs, uploaded Apple Health data, training plans, weekly reviews, roadmaps, assessments, coach notes, chat history, shoes and races. Your Strava & AI connections, training profile, theme and schedule stay.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.secondary)
            Button {
                confirming = true
            } label: {
                HStack(spacing: 6) {
                    if isDeleting { ProgressView().tint(.white) } else { Image(systemName: "trash") }
                    Text(isDeleting ? "Deleting…" : "Delete All Data…")
                }
            }
            .buttonStyle(AccentButtonStyle(fill: Hue.rose.solid, fullWidth: false))
            .disabled(isDeleting || session.isGenerating)
            if session.isGenerating {
                Text("Wait for the review or assessment in progress to finish first.")
                    .bodyFont(11)
                    .foregroundStyle(SlopTheme.muted)
            } else if deleted {
                Text("All training data deleted. Your connections and settings were kept.")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.emerald.strongText)
            }
        }
        .padding(.top, 28)
        .overlay(alignment: .top) { Hairline() }
        .confirmationDialog("Delete all training data?", isPresented: $confirming, titleVisibility: .visible) {
            Button("Delete Everything", role: .destructive) {
                Task { await delete() }
            }
        } message: {
            Text("This permanently deletes runs, uploaded Apple Health data, plans, reviews, roadmaps, assessments, chat, coach notes, shoes and races on your server. It can't be undone. Nothing is deleted from Strava or from Apple Health on your phone.")
        }
        .errorAlert($error)
    }

    private func delete() async {
        isDeleting = true
        defer { isDeleting = false }
        await $error.capture("Couldn't delete data") {
            try await session.deleteAllData()
            deleted = true
        }
    }
}
