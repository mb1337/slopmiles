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
            .onOpenURL { url in
                if url == LiveWorkoutAttributes.url { return LiveWorkoutStore.shared.open() }
                if let route = NotificationRoute(appURL: url) {
                    // A widget tap: `MainTabView` opens the tab it points at.
                    if isSignedIn { PushRegistrar.shared.pendingRoute = route }
                    return
                }
                guard let payload = PairingPayload.parse(url: url) else { return }
                pendingLinkPayload = payload
            }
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

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .onboarding:
            ConnectView()
                .clearsWindowControls()
                .environment(\.slop, SlopTheme(cachedTheme))
                .tint(cachedTheme.accent)
                .transition(.opacity)
        case .signedIn(let session):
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
