import SwiftUI

@main
struct SlopMilesApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @AppStorage(AppSession.appearanceKey) private var appearance: AppearancePreference = .system
    @AppStorage(AppSession.themeColorKey) private var cachedTheme: ThemeColorID = .tangerine

    @State private var pendingSwitchPayload: PairingPayload?

    var body: some View {
        content
            .preferredColorScheme(appearance.colorScheme)
            .onOpenURL { url in
                guard let payload = PairingPayload.parse(url: url) else { return }
                switch model.phase {
                case .onboarding:
                    model.pendingPairing = payload
                case .signedIn:
                    pendingSwitchPayload = payload
                }
            }
            .alert(
                String(localized: "Pair with another server?"),
                isPresented: Binding(
                    get: { pendingSwitchPayload != nil },
                    set: { if !$0 { pendingSwitchPayload = nil } }
                ),
                presenting: pendingSwitchPayload
            ) { payload in
                Button("Cancel", role: .cancel) {}
                Button("Sign Out & Pair", role: .destructive) {
                    Task { await model.signOutAndPair(payload) }
                }
            } message: { payload in
                let targetHost = payload.serverURL.host() ?? payload.serverURL.absoluteString
                if case .signedIn(let session) = model.phase {
                    let currentHost = session.client.baseURL.host() ?? session.client.baseURL.absoluteString
                    Text("You’re currently signed in to \(currentHost). Sign out and pair with \(targetHost) instead?")
                } else {
                    Text("Sign out and pair with \(targetHost)?")
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .onboarding:
            ConnectView()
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
