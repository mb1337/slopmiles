import HealthKit
import SwiftUI
import WatchKit

@main
struct SlopMilesWatchApp: App {
    @WKApplicationDelegateAdaptor(WatchAppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(RunSession.shared)
                .environment(PhoneLink.shared)
                .environment(TrackStore.shared)
                .environment(LocationFeed.shared)
        }
    }
}

final class WatchAppDelegate: NSObject, WKApplicationDelegate {
    func applicationDidFinishLaunching() {
        PhoneLink.shared.activate()
        #if DEBUG
        Demo.showIfAsked()
        #endif
        // Also covers opening the app by hand after a crash.
        if RunJournal.exists { Task { await RunSession.shared.recover() } }
    }

    /// The iPhone opened the app to start a workout.
    func handle(_ workoutConfiguration: HKWorkoutConfiguration) {
        Task { await RunSession.shared.prepareForPhone(workoutConfiguration) }
    }

    /// The app crashed in the middle of a run and the watch started it again.
    func handleActiveWorkoutRecovery() {
        Task { await RunSession.shared.recover() }
    }
}

struct RootView: View {
    @Environment(RunSession.self) private var run
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        content
            .onChange(of: scenePhase, initial: true) { _, scene in
                if scene == .active { Task { await run.checkRoutes() } }
            }
    }

    @ViewBuilder
    private var content: some View {
        switch run.phase {
        case .idle: StartView()
        case .starting: ProgressView("Starting…")
        case .ready: if run.needsShoe { ShoeStep() } else if let belt = run.beltToSet { BeltStep(belt: belt) } else { ReadyView() }
        case .running: RunView()
        case .saving: ProgressView("Saving…")
        case .summary: SummaryView()
        }
    }
}
