import SwiftUI
import WatchKit

struct ControlsView: View {
    /// Goes back to the run after something was tapped.
    var close: () -> Void
    @Environment(RunSession.self) private var run
    @State private var isEnding = false

    var body: some View {
        let engine = run.engine
        ScrollView {
            LazyVGrid(columns: [GridItem(), GridItem()], spacing: 8) {
                if !run.hasStopped {
                    control(run.isPaused ? "Resume" : "Pause", run.isPaused ? "play.fill" : "pause.fill", .yellow) { run.togglePause() }
                }
                control("End", "xmark", .red) { isEnding = true }
                if engine.step.goal == .open, engine.nextStep != nil, !run.isPaused {
                    control("Next Step", "forward.fill", .slop) { run.pressSplit() }
                } else if engine.takesSplits, !run.isPaused {
                    control("Split", "flag.fill", .slop) { run.pressSplit() }
                }
                if let offer = engine.offer {
                    control(
                        offer.isAdded ? "Leave Out" : "Add Rep",
                        offer.isAdded ? "minus.circle" : "plus.circle",
                        offer.isAdded ? .secondary : .green
                    ) { run.setOptionalRep(!offer.isAdded) }
                }
                if engine.canUndoSkip {
                    control("Undo Skip", "arrow.uturn.backward", .slop) { run.undoSkip() }
                } else if engine.nextStep != nil {
                    control("Skip Step", "forward.end.fill", .slop) { run.skipStep() }
                }
                if engine.step.kind == .recovery, engine.secondsLeft != nil {
                    control("Rest +30", "plus", .green) { run.addRest() }
                }
                control("Lock", "drop.fill", .cyan) { WKInterfaceDevice.current().enableWaterLock() }
            }
        }
        .sheet(isPresented: $isEnding) { EndView() }
    }

    private func control(_ title: LocalizedStringKey, _ image: String, _ color: Color, action: @escaping () -> Void) -> some View {
        Button {
            action()
            if !isEnding { close() }
        } label: {
            VStack(spacing: 3) {
                Image(systemName: image).font(.title3.weight(.semibold)).foregroundStyle(color).frame(height: 24)
                Text(title).font(.caption2).lineLimit(1).minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity, minHeight: 48)
        }
        .buttonBorderShape(.roundedRectangle(radius: 14))
    }
}

/// Ends the run. Deleting it takes a second tap, and a double tap lands on Keep Run instead.
/// It's one sheet, since watchOS drops an alert that comes up while a dialog is still closing.
private struct EndView: View {
    @Environment(RunSession.self) private var run
    @Environment(\.dismiss) private var dismiss
    @State private var isDeleting = false

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                if isDeleting {
                    Text("Delete this run?").font(.headline)
                    Text("It can't be brought back.").font(.footnote).foregroundStyle(.secondary)
                    Button("Delete Run", role: .destructive) {
                        dismiss()
                        Task { await run.discard() }
                    }
                    .tint(.red)
                    Button("Keep Run") { isDeleting = false }
                } else {
                    Text("End this run?").font(.headline)
                    Button("End and Save") {
                        dismiss()
                        Task { await run.end() }
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.slop)
                    Button("Delete Run…") { isDeleting = true }
                }
            }
        }
    }
}
