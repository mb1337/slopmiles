import SwiftUI

// MARK: - Signed-in devices

/// Browsers, phones and tablets signed in to this server; revoke any of them.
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
            subtitle: String(localized: "Browsers, phones and tablets that can use this server.")
        ) {
            if !others.isEmpty {
                Button("Sign Out Others") { confirmingOthers = true }
                    .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
                    .confirmationDialog("Sign out all other devices?", isPresented: $confirmingOthers, titleVisibility: .visible) {
                        Button("Sign Out \(others.count) Devices", role: .destructive) {
                            Task {
                                await $error.capture("Couldn't sign out other devices") {
                                    sessions = try await session.call { try await $0.revokeOtherSessions() }
                                }
                            }
                        }
                    } message: {
                        Text("Every browser and device except this one will need a new login code.")
                    }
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
            Text(session.isLocal
                ? "Permanently remove all runs, health data, training plans, shoes, races, courses and saved workouts from this \(UIDevice.current.model) and iCloud. Your units, theme and other settings stay."
                : "Permanently remove all synced runs, watch and health data (Apple Health and Garmin), training plans, weekly reviews, roadmaps, assessments, coach notes, chat history, shoes, races and saved workouts. Your Garmin and AI connections, training profile, theme and schedule stay.")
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
            .confirmationDialog("Delete all training data?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Delete Everything", role: .destructive) {
                    Task { await delete() }
                }
            } message: {
                Text(session.isLocal
                    ? "This permanently deletes everything in SlopMiles on this \(UIDevice.current.model) and in iCloud. It can't be undone. Nothing is deleted from Apple Health."
                    : "This permanently deletes runs, watch and health data, plans, reviews, roadmaps, assessments, chat, coach notes, shoes, races and saved workouts on your server. It can't be undone. Nothing is deleted from Apple Health on your \(UIDevice.current.model) or from Garmin Connect.")
            }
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
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 28)
        .overlay(alignment: .top) { Hairline() }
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
