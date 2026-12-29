import SwiftUI

/// The run once it's over: totals, each rep against its target, and whether it was saved.
struct SummaryView: View {
    @Environment(RunSession.self) private var run
    @State private var isDiscarding = false

    var body: some View {
        let engine = run.engine
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                Text(engine.plan?.title ?? String(localized: "Run")).font(.headline)
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    BigNumber(value: RunFormat.clock(engine.now.seconds), size: 30, color: .yellow)
                    BigNumber(value: distance.value, unit: distance.unit, size: 30)
                }
                if let average = engine.averageHeartRate {
                    Text("\(Int(average.rounded())) bpm average").font(.footnote).foregroundStyle(.secondary)
                }
                Label(run.isSaved ? "Saved to Health" : "Not saved", systemImage: run.isSaved ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                    .font(.footnote).foregroundStyle(run.isSaved ? .green : .orange)
                if !run.isSaved {
                    if let error = run.error { Text(error).font(.footnote).foregroundStyle(.secondary) }
                    Button("Try Again") { Task { await run.saveToHealth() } }
                }
                ForEach(Array(engine.reps.enumerated()), id: \.offset) { _, result in
                    Divider()
                    RepResultView(result: result)
                }
                if engine.leftOutOptionalRep {
                    Text("Optional rep not added").font(.footnote).foregroundStyle(.secondary)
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
        .alert("Lose this run?", isPresented: $isDiscarding) {
            Button("Close Without Saving", role: .destructive) { run.closeSummary() }
            Button("Keep It", role: .cancel) {}
        } message: { Text("It isn't in Health yet, and closing deletes it.") }
    }
}
