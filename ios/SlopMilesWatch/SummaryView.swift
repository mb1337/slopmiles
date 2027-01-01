import SwiftUI

/// The workout once it's over: totals, each rep against its target or each exercise with its sets, and
/// whether it was saved.
struct SummaryView: View {
    @Environment(RunSession.self) private var run
    @State private var isDiscarding = false

    var body: some View {
        let engine = run.engine
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                if let strength = run.strength { totals(strength) } else { totals(engine) }
                Label(run.isSaved ? "Saved to Health" : "Not saved", systemImage: run.isSaved ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                    .font(.footnote).foregroundStyle(run.isSaved ? .green : .orange)
                if run.isRouteKept {
                    Text("Health couldn't save the route, so it's kept on this watch. Turn on Workout Routes in Settings → Health → Apps → SlopMiles in the next few days, then open SlopMiles here to add it.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if let note = run.emptyNote { NoteSection(note: note) }
                if !run.isSaved {
                    if let error = run.error { Text(error).font(.footnote).foregroundStyle(.secondary) }
                    Button("Try Again") { Task { await run.saveToHealth() } }
                }
                if let strength = run.strength {
                    if !strength.exercises.isEmpty {
                        Divider()
                        ForEach(strength.exercises, id: \.part.row) { ExerciseRow(exercise: $0) }
                    }
                } else {
                    ForEach(Array(engine.reps.enumerated()), id: \.offset) { _, result in
                        Divider()
                        RepResultView(result: result)
                    }
                    if engine.leftOutOptionalRep {
                        Text("Optional rep not added").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                Button(run.isSaved ? "Done" : "Close Without Saving", role: run.isSaved ? nil : .destructive) {
                    if run.isSaved { run.closeSummary() } else { isDiscarding = true }
                }
                .handGestureShortcut(.primaryAction, isEnabled: run.isSaved)
            }
            .padding(.horizontal, WatchSize.side)
            .padding(.bottom, WatchSize.bottom)
        }
        .contentMargins(.top, 0, for: .scrollContent)
        .fadesAtBottom()
        .alert("Lose this workout?", isPresented: $isDiscarding) {
            Button("Close Without Saving", role: .destructive) { run.closeSummary() }
            Button("Keep It", role: .cancel) {}
        } message: { Text("It isn't in Health yet, and closing deletes it.") }
    }

    @ViewBuilder
    private func totals(_ engine: RunEngine) -> some View {
        let duration = RunFormat.summaryDuration(engine.now.seconds)
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        Text(engine.plan?.title ?? String(localized: "Run")).font(.headline).foregroundStyle(Color.slop)
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            BigNumber(value: duration.value, unit: duration.unit, size: 30, color: .yellow)
            BigNumber(value: distance.value, unit: distance.unit, size: 30)
        }
        average(engine.averageHeartRate)
        if let shoe = run.shoe { Label(shoe.name, systemImage: "shoe.fill").font(.footnote).foregroundStyle(.secondary) }
    }

    @ViewBuilder
    private func totals(_ engine: StrengthEngine) -> some View {
        let duration = RunFormat.summaryDuration(engine.seconds)
        Text(engine.plan?.title ?? String(localized: "Strength")).font(.headline).foregroundStyle(Color.slop)
        BigNumber(value: duration.value, unit: duration.unit, size: 30, color: .yellow)
        average(engine.averageHeartRate)
    }

    @ViewBuilder
    private func average(_ heartRate: Double?) -> some View {
        if let heartRate {
            Text("\(Int(heartRate.rounded())) bpm average").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// How it went, in the athlete's own words. The watch opens the input used last, so after dictating once it
/// listens right away. Changing or deleting a note is for the iPhone.
private struct NoteSection: View {
    var note: WatchNote
    @Environment(RunSession.self) private var run

    var body: some View {
        ForEach(Array(run.notes.enumerated()), id: \.offset) { _, text in
            Label(text, systemImage: "quote.opening").font(.footnote)
        }
        TextFieldLink(prompt: Text("How did it go?")) {
            Label(run.notes.isEmpty ? "Add Note" : "Add Another", systemImage: "mic.fill")
        } onSubmit: { text in
            let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return }
            var note = note
            note.text = text
            run.add(note)
        }
    }
}
