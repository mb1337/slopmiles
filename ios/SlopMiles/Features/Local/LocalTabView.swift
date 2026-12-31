import SwiftUI

/// The app without a server: the athlete's workouts, and the few settings those need.
struct LocalTabView: View {
    enum Section: String, Hashable { case workouts, settings }

    @Environment(AppModel.self) private var model
    @SceneStorage("localTab") private var selection: Section = .workouts
    @State private var path: [WorkoutRoute] = []

    var body: some View {
        @Bindable var model = model
        TabView(selection: $selection) {
            Tab("Workouts", image: "NavIcon-workouts", value: Section.workouts) {
                NavigationStack(path: $path) {
                    WorkoutsView(path: $path).workoutDestinations(path: $path)
                }
            }
            Tab("Settings", image: "NavIcon-settings", value: Section.settings) {
                NavigationStack { LocalSettingsView() }
            }
        }
        .showsLiveWorkout()
        .sheet(isPresented: $model.showsConnect) {
            ConnectView()
                .overlay(alignment: .topTrailing) {
                    Button("Close", systemImage: "xmark") { model.showsConnect = false }
                        .labelStyle(.iconOnly)
                        .buttonStyle(GhostButtonStyle())
                        .padding(12)
                }
        }
        .onChange(of: model.pendingPairing, initial: true) { _, payload in
            // `ConnectView` takes it from there.
            if payload != nil { model.showsConnect = true }
        }
    }
}

private struct LocalSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(LocalSession.self) private var session
    @AppStorage(AppSession.appearanceKey) private var appearance: AppearancePreference = .system

    var body: some View {
        @Bindable var session = session
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                SettingsSection(String(localized: "Units"), showsRule: false) {
                    Picker("Units", selection: $session.unitPreference) {
                        Text("Miles").tag(UnitPreference.mi)
                        Text("Kilometers").tag(UnitPreference.km)
                    }
                    .pickerStyle(.segmented)
                }
                SettingsSection(String(localized: "Theme")) {
                    ThemePicker(mode: $appearance, color: $session.theme)
                }
                SettingsSection(
                    String(localized: "AI Coach"),
                    subtitle: String(localized: "Optional. Run SlopMiles on your own computer or server, and an AI coach plans your weeks, reviews your runs and answers questions. It also adds your run history, shoes, races and the web app.")
                ) {
                    Button("Connect to a Server") { model.showsConnect = true }.buttonStyle(OutlineButtonStyle())
                    Text("Your saved workouts come along.").bodyFont(12).foregroundStyle(SlopTheme.muted)
                }
                Text("SlopMiles for iOS \(Bundle.main.appVersion)")
                    .monoFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.faint)
                    .frame(maxWidth: .infinity)
            }
            .readableWidth(640)
            .padding(16)
        }
        .slopScreenBackground()
        .navigationTitle("Settings")
    }
}
