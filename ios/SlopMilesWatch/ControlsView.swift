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
                control(run.isPaused ? "Resume" : "Pause", run.isPaused ? "play.fill" : "pause.fill", .yellow) { run.togglePause() }
                control("End", "xmark", .red) { isEnding = true }
                if engine.step.goal == .open, engine.nextStep != nil {
                    control("Next Step", "forward.fill", .slop) { run.pressSplit() }
                } else if !engine.isTreadmill, engine.step.kind == .work, engine.metersLeft != nil {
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
        .confirmationDialog("End this run?", isPresented: $isEnding) {
            Button("End and Save") { Task { await run.end() } }
            Button("Delete Run", role: .destructive) { Task { await run.discard() } }
            Button("Keep Running", role: .cancel) {}
        }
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
