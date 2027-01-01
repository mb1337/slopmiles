import AuthenticationServices
import SwiftUI

/// Strava uploads from this iPhone (Settings → Connection, or Health & Watch without a server).
struct StravaSection: View {
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession
    @State private var error: ErrorMessage?
    @State private var isWorking = false
    @State private var confirmingDisconnect = false
    @State private var showsRevokeNote = false

    private var strava: StravaUploader { .shared }

    var body: some View {
        SettingsSection(
            String(localized: "Strava"),
            subtitle: String(localized: "Uploads the runs and strength workouts you record with the SlopMiles app on your Apple Watch, with their route, heart rate, cadence, and a short list of the steps you did, without targets or descriptions. Workouts from Apple's Workout app aren't uploaded, since Strava gets those from Apple Health itself.")
        ) {
            if !StravaUploader.isSupported {
                note(Text("Workouts are uploaded from the iPhone your Apple Watch is paired with. Connect Strava in SlopMiles there."))
            } else if strava.isConnected {
                connected
            } else {
                connectButton
                note(Text("They go from this iPhone straight to Strava, where your own privacy settings apply. SlopMiles can't read your activities there."))
                if showsRevokeNote {
                    note(Text("Strava couldn't be told that you disconnected. You can also remove SlopMiles under My Apps in Strava's settings."))
                }
            }
        }
        .errorAlert($error)
    }

    @ViewBuilder
    private var connected: some View {
        HStack(spacing: 10) {
            Circle()
                .fill(strava.needsSignIn ? Hue.rose.solid : strava.problem != nil ? Hue.amber.solid : Hue.emerald.solid)
                .frame(width: 8, height: 8)
            Text(strava.account?.athleteName?.nonEmpty.map { String(localized: "Connected as \($0)") } ?? String(localized: "Connected"))
                .bodyFont(14, weight: .semibold)
            Spacer(minLength: 0)
            if strava.isUploading { ProgressView().controlSize(.small) }
        }
        if let problem = strava.problem ?? (strava.needsSignIn ? StravaError.signedOut.localizedDescription : nil) {
            Text(problem)
                .bodyFont(12)
                .foregroundStyle(Hue.rose.strongText)
        } else {
            note(status)
        }
        if strava.needsSignIn { connectButton }
        Button("Disconnect") { confirmingDisconnect = true }
            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            .padding(.leading, -10)
            .disabled(isWorking)
            .confirmationDialog("Disconnect Strava?", isPresented: $confirmingDisconnect, titleVisibility: .visible) {
                Button("Disconnect", role: .destructive) {
                    isWorking = true
                    Task {
                        defer { isWorking = false }
                        showsRevokeNote = !(await strava.disconnect())
                    }
                }
            } message: {
                Text("New workouts aren't uploaded anymore. The ones already on Strava stay there.")
            }
    }

    private var status: Text {
        let waiting = strava.uploads.values.count { $0.stage == .waiting || $0.stage == .processing }
        let failed = strava.uploads.values.count { $0.stage == .failed }
        return if failed > 0 {
            Text("Strava didn't accept ^[\(failed) workout](inflect: true). See why, and try again, below the workout in Training.")
        } else if waiting > 0 {
            Text("^[\(waiting) workout](inflect: true) on the way to Strava.")
        } else {
            Text("New workouts are uploaded by themselves. You can upload earlier ones you recorded with SlopMiles from Training.")
        }
    }

    private func note(_ text: Text) -> some View {
        text.bodyFont(12).foregroundStyle(SlopTheme.muted)
    }

    /// Strava's own button, which its brand guidelines (developers.strava.com/guidelines) don't let apps alter. So it
    /// keeps its size and doesn't dim, and the spinner goes beside it.
    private var connectButton: some View {
        HStack(spacing: 10) {
            Button(action: connect) { Image(.stravaConnect) }
                .buttonStyle(UnalteredButtonStyle())
                .accessibilityLabel("Connect with Strava")
            if isWorking { ProgressView().controlSize(.small) }
        }
    }

    private func connect() {
        guard !isWorking else { return }
        isWorking = true
        showsRevokeNote = false
        Task {
            defer { isWorking = false }
            await $error.capture("Couldn't connect Strava") {
                let state = UUID().uuidString
                let url = try await strava.signInURL(state: state)
                do {
                    let callback = try await webAuthenticationSession.authenticate(
                        using: url, callback: .customScheme(StravaAPI.callbackScheme), additionalHeaderFields: [:]
                    )
                    try await strava.connect(callback: callback, state: state)
                } catch let error as ASWebAuthenticationSessionError where error.code == .canceledLogin {
                    // The athlete closed the page.
                }
            }
        }
    }
}

/// Shows the label as it is, pressed or not.
private struct UnalteredButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(.rect)
    }
}
