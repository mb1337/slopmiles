import AppIntents
import SwiftUI

@main
struct SlopMilesApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @State private var model: AppModel

    init() {
        let model = AppModel()
        _model = State(initialValue: model)
        // Siri and Shortcuts run intents in this process, often without opening a window.
        AppDependencyManager.shared.add(dependency: model)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
        .commands { AppCommands() }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @AppStorage(AppSession.appearanceKey) private var appearance: AppearancePreference = .system
    @AppStorage(AppSession.themeColorKey) private var cachedTheme: ThemeColorID = .tangerine
    @Environment(\.scenePhase) private var scenePhase

    /// A `slopmiles://pair` link opened from outside the app. Any web page or message can open
    /// one, so it is never acted on until the user confirms the server it points at.
    @State private var pendingLinkPayload: PairingPayload?
    @State private var importing: ImportedFile?
    /// A file came while the watch's screen covered the app.
    @State private var hasWaited = false
    @State private var error: ErrorMessage?

    private var isCovered: Bool { LiveWorkoutStore.shared.isShown || WatchStarter.shared.plan != nil }

    private var units: UnitFormatter {
        model.session?.units ?? UnitFormatter(units: Locale.current.measurementSystem == .metric ? .km : .mi)
    }

    private var isSignedIn: Bool {
        if case .signedIn = model.phase { return true }
        return false
    }

    var body: some View {
        content
            .preferredColorScheme(appearance.colorScheme)
            // iOS only changes the icon of an app in front, so a color picked on the web waits for that.
            .task(id: scenePhase == .active ? cachedTheme : nil) {
                if scenePhase == .active { await cachedTheme.useAppIcon() }
            }
            .onChange(of: scenePhase) { if scenePhase == .active { StravaUploader.shared.resume() } }
            .environment(model.library)
            .onOpenURL { url in
                if url.isFileURL { return model.openedFile = url }
                if url == LiveWorkoutAttributes.url { return LiveWorkoutStore.shared.open() }
                if let route = NotificationRoute(appURL: url) {
                    // A widget tap: `MainTabView` opens the tab it points at.
                    if model.session != nil { PushRegistrar.shared.pendingRoute = route }
                    return
                }
                guard let payload = PairingPayload.parse(url: url) else { return }
                pendingLinkPayload = payload
            }
            .task(id: OpenRequest(file: model.openedFile, isCovered: isCovered)) { await openFile() }
            .sheet(item: $importing) { imported in
                Group {
                    switch imported.content {
                    case .workout(let workout): WorkoutImportSheet(workout: workout)
                    case .week(let week):
                        if let session = model.session, session.canEditPlan {
                            WeekImportSheet(file: week).environment(session)
                        } else {
                            MascotEmptyState(
                                String(localized: "This is a training week"),
                                message: String(localized: "Connect to your server, or update it, to add the week to your plan.")
                            )
                        }
                    }
                }
                    .environment(\.units, units)
                    .environment(\.slop, SlopTheme(cachedTheme))
                    .environment(model.library)
                    .tint(cachedTheme.accent)
            }
            .errorAlert($error)
            .alert(
                isSignedIn
                    ? String(localized: "Pair with another server?")
                    : String(localized: "Connect to this server?"),
                isPresented: Binding(
                    get: { pendingLinkPayload != nil },
                    set: { if !$0 { pendingLinkPayload = nil } }
                ),
                presenting: pendingLinkPayload
            ) { payload in
                Button("Cancel", role: .cancel) {}
                if isSignedIn {
                    Button("Sign Out & Pair", role: .destructive) {
                        Task { await model.signOutAndPair(payload) }
                    }
                } else {
                    Button("Connect") {
                        model.pendingPairing = payload
                    }
                }
            } message: { payload in
                let target = payload.serverURL.absoluteString
                if case .signedIn(let session) = model.phase {
                    // The full address: two servers on one host differ only by port.
                    let current = session.client.baseURL.absoluteString
                    Text("You’re currently signed in to \(current). Sign out and pair with \(target) instead?")
                } else {
                    Text("A link asked SlopMiles to connect to \(target). Only continue if this is your own SlopMiles server.")
                }
            }
    }

    /// Shows what's in a workout file. Nothing is kept until the athlete saves it.
    private func openFile() async {
        guard let url = model.openedFile else { return }
        if isCovered { return hasWaited = true }
        if hasWaited {
            // While the watch's screen slides away, a sheet would come up as dark as it is.
            try? await Task.sleep(for: .milliseconds(700))
            guard !Task.isCancelled else { return }
            hasWaited = false
        }
        // Last, since it's what this task goes by.
        defer { model.openedFile = nil }
        await $error.capture("Couldn't open the file") {
            importing = ImportedFile(content: try await WorkoutFile.read(url))
        }
        // iOS puts a copy of what other apps send here.
        if url.path.contains("/Documents/Inbox/") { try? FileManager.default.removeItem(at: url) }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .onboarding:
            ConnectView()
                .clearsWindowControls()
                .environment(\.slop, SlopTheme(cachedTheme))
                .tint(cachedTheme.accent)
                .transition(.opacity)
        case .local(let session), .signedIn(let session):
            MainTabView()
                .environment(session)
                .environment(session.coach)
                .environment(\.units, session.units)
                .environment(\.slop, SlopTheme(session.theme))
                .tint(session.theme.accent)
                .id(ObjectIdentifier(session))
                .transition(.opacity)
        }
    }
}

private struct OpenRequest: Equatable {
    var file: URL?
    var isCovered: Bool
}

private struct ImportedFile: Identifiable {
    let id = UUID()
    var content: SharedFile
}
