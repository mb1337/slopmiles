import CoreLocation
import SwiftUI

struct TracksView: View {
    @Environment(TrackStore.self) private var store

    var body: some View {
        List {
            ForEach(store.tracks) { track in
                NavigationLink { TrackSetupView(track: track) } label: { Text(track.name) }
                    .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { store.delete(track) } }
            }
            NavigationLink { TrackSetupView() } label: { Label("Add Track", systemImage: "plus") }
            Text("Stand on the start line, then on the 200 m line, and save each. Reps then get their distance from the lines.")
                .font(.footnote).foregroundStyle(.secondary).listRowBackground(Color.clear)
        }
        .navigationTitle("My Tracks")
    }
}

/// Saves a track's two lines by standing on each for ten seconds.
struct TrackSetupView: View {
    enum Line: Hashable { case start, half }

    @Environment(TrackStore.self) private var store
    @Environment(LocationFeed.self) private var location
    @Environment(\.dismiss) private var dismiss
    @State private var id = UUID()
    @State private var name = ""
    @State private var start: Coordinate?
    @State private var half: Coordinate?
    @State private var measuring: Line?
    @State private var problem: String?

    init(track: Track? = nil) {
        guard let track else { return }
        _id = State(initialValue: track.id)
        _name = State(initialValue: track.name)
        _start = State(initialValue: track.start)
        _half = State(initialValue: track.half)
    }

    private var draft: Track? {
        guard let start, let half else { return nil }
        let name = name.trimmingCharacters(in: .whitespaces)
        return Track(id: id, name: name.isEmpty ? String(localized: "Track \(store.tracks.count + 1)") : name, start: start, half: half)
    }

    var body: some View {
        List {
            lineButton(.start, "Start Line", isSaved: start != nil)
            lineButton(.half, "200 m Line", isSaved: half != nil)
            if let problem { Text(problem).font(.footnote).foregroundStyle(.orange) }
            if let draft, !draft.looksStandard {
                Text("These are \(Int(draft.gap.rounded())) m apart. On a 400 m track it's about 112 m, so check that you stood on the right lines.")
                    .font(.footnote).foregroundStyle(.orange)
            }
            TextField("Name", text: $name)
            Button("Save Track") {
                if let draft { store.save(draft) }
                dismiss()
            }
            .disabled(draft == nil || measuring != nil)
        }
        .navigationTitle("Track")
        .onAppear { location.start() }
    }

    private func lineButton(_ line: Line, _ title: LocalizedStringKey, isSaved: Bool) -> some View {
        Button { Task { await measure(line) } } label: {
            HStack {
                VStack(alignment: .leading) {
                    Text(title)
                    Text(measuring == line ? "Stand still…" : isSaved ? "Saved" : "Stand on it and tap")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Spacer()
                if measuring == line { ProgressView().frame(width: 24) }
                else if isSaved { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
            }
        }
        .disabled(measuring != nil)
    }

    private func measure(_ line: Line) async {
        measuring = line
        problem = nil
        location.isMeasuring = true
        location.start()
        defer {
            measuring = nil
            location.isMeasuring = false
        }
        var fixes: [Coordinate] = []
        var seen: Date?
        for _ in 0..<20 {
            try? await Task.sleep(for: .milliseconds(500))
            guard let fix = location.last, fix.timestamp != seen, location.isReady else { continue }
            seen = fix.timestamp
            fixes.append(fix.point)
        }
        guard fixes.count >= 4, let point = Coordinate.average(fixes) else {
            problem = location.isDenied
                ? String(localized: "Turn on Location for SlopMiles in the watch's Settings.")
                : String(localized: "GPS isn't sure enough yet. Wait a little in the open and try again.")
            WKInterfaceDevice.current().play(.failure)
            return
        }
        if line == .start { start = point } else { half = point }
        WKInterfaceDevice.current().play(.success)
    }
}
