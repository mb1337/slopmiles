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

    var body: some View {
        content
            .preferredColorScheme(appearance.colorScheme)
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
