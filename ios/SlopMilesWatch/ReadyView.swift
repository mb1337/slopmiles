import SwiftUI

/// Waits for GPS and heart rate, and for the athlete to start the workout. Neither has to be found first.
struct ReadyView: View {
    @Environment(RunSession.self) private var run
    @Environment(LocationFeed.self) private var location

    var body: some View {
        NavigationStack {
            WristDownUpdates {
                // Long titles and "Location is off" can be too much for a small watch.
                ViewThatFits(in: .vertical) {
                    rows
                    ScrollView { rows }
                }
            }
            .runPage(top: 62 * WatchSize.scale, bottom: 12 * WatchSize.scale)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { run.cancel() }
                }
                if run.skippable != nil {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Skip Workout", systemImage: "forward.end.fill") { run.skipWorkout() }
                    }
                }
            }
        }
    }

    private var rows: some View {
        let surface = run.upcoming?.surface ?? .road
        let needsGPS = run.upcoming?.strength == nil && surface != .treadmill
        return RunColumn {
            VStack(alignment: .leading, spacing: 2) {
                Text(title(on: surface)).font(.system(.headline, design: .rounded)).foregroundStyle(Color.slop)
                    .lineLimit(run.upcoming?.strength == nil ? 1 : 2).minimumScaleFactor(0.7)
                if run.upcoming?.strength == nil, let place = run.upcoming?.place {
                    Text(place).font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
                }
            }
            // Beside each other, since the smallest watch has no line to spare.
            HStack(spacing: 8) {
                HeartRate(value: run.readyHeartRate, size: 42)
                if !run.belts.isEmpty { BeltLink() }
                Group {
                    if needsGPS, !location.isDenied {
                        GPSStatus()
                    } else if run.readyHeartRate == nil, run.belts.isEmpty {
                        Text("Finding…").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                .lineLimit(1).minimumScaleFactor(0.7)
            }
            if needsGPS, location.isDenied { GPSStatus() }
            if needsGPS { RouteWarning(isShort: true) }
            if run.upcoming?.strength == nil { ShoeLink() }
            Button { Task { await run.start() } } label: {
                Label("Start", systemImage: "play.fill").frame(maxWidth: .infinity)
            }
            .mainButton()
            .handGestureShortcut(.primaryAction)
        }
    }

    private func title(on surface: RunSession.Surface) -> String {
        run.upcoming?.strength?.title ?? run.upcoming?.plan?.title ?? (surface == .treadmill ? String(localized: "Easy Treadmill") : String(localized: "Easy Run"))
    }
}
