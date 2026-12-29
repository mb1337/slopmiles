import SwiftUI

/// Waits for GPS and heart rate, and for the athlete to start the workout. Neither has to be found first.
struct ReadyView: View {
    @Environment(RunSession.self) private var run
    @Environment(TrackStore.self) private var tracks

    var body: some View {
        NavigationStack {
            // GPS that stops coming in is only noticed by looking again.
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let surface = run.upcoming?.surface ?? .road
                RunColumn {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title(on: surface)).font(.system(.headline, design: .rounded)).lineLimit(2)
                        if run.upcoming?.strength == nil, let place = place(surface) {
                            Text(place).font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
                        }
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        HeartRate(value: run.readyHeartRate, size: 42)
                        if run.readyHeartRate == nil {
                            Text("Finding heart rate…").font(.footnote).foregroundStyle(.secondary)
                        }
                        if run.upcoming?.strength == nil, surface != .treadmill { GPSStatus() }
                    }
                    Button { Task { await run.start() } } label: {
                        Label("Start", systemImage: "play.fill").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.slop)
                    .handGestureShortcut(.primaryAction)
                }
            }
            .runPage(top: 62 * WatchSize.scale, bottom: 12 * WatchSize.scale)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { run.cancel() }
                }
            }
        }
    }

    private func title(on surface: RunSession.Surface) -> String {
        run.upcoming?.strength?.title ?? run.upcoming?.plan?.title ?? (surface == .treadmill ? String(localized: "Easy Treadmill") : String(localized: "Easy Run"))
    }

    private func place(_ surface: RunSession.Surface) -> String? {
        switch surface {
        case .treadmill: nil
        case .track(let track, let lane): String(localized: "\(track.name), lane \(lane)")
        case .course(let course): course.name
        case .road:
            run.upcoming?.looksForTrack == true && !tracks.tracks.isEmpty
                ? String(localized: "Road, then track in lane \(tracks.lane)") : String(localized: "Road")
        }
    }
}
