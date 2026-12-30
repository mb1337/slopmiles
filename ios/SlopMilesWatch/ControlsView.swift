import SwiftUI
import WatchKit

struct ControlsView: View {
    /// Goes back to the workout after something was tapped.
    var close: () -> Void
    @Environment(RunSession.self) private var run
    @State private var isEnding = false

    var body: some View {
        let items = items
        // At most six, so all of them fit without scrolling under the page dots.
        VStack(spacing: 5) {
            ForEach(Array(stride(from: 0, to: items.count, by: 2)), id: \.self) { row in
                HStack(spacing: 5) {
                    ForEach(items[row..<min(row + 2, items.count)]) { button($0) }
                }
                .padding(.horizontal, row + 2 >= items.count ? 6 * WatchSize.scale : 0)
            }
        }
        .runPage(top: 45 * WatchSize.scale, bottom: 18 * WatchSize.scale, side: 6 * WatchSize.scale)
        .sheet(isPresented: $isEnding) { EndView() }
    }

    private struct Item: Identifiable {
        var title: String
        var image: String
        var color: Color
        var action: () -> Void
        var id: String { image }
    }

    private var items: [Item] {
        let engine = run.engine
        var items: [Item] = []
        if !run.hasStopped {
            items.append(run.isPaused
                ? Item(title: String(localized: "Resume"), image: "play.fill", color: .yellow) { run.togglePause() }
                : Item(title: String(localized: "Pause"), image: "pause.fill", color: .yellow) { run.togglePause() })
        }
        items.append(Item(title: String(localized: "End"), image: "xmark", color: .red) { isEnding = true })
        if !run.hasStopped {
            if let strength = run.strength {
                items += strengthItems(strength)
            } else if engine.endsByButton, !run.isPaused {
                items.append(Item(title: String(localized: "Next Step"), image: "forward.fill", color: .slop) { run.pressSplit() })
            } else if (engine.takesSplits || engine.restsByDistance), !run.isPaused {
                items.append(Item(title: String(localized: "Split"), image: "flag.fill", color: .slop) { run.pressSplit() })
            }
            // During a strength workout `engine` is an empty run, which has none of these.
            if let offer = engine.offer {
                items.append(offer.isAdded
                    ? Item(title: String(localized: "Leave Out"), image: "minus.circle", color: .secondary) { run.setOptionalRep(false) }
                    : Item(title: String(localized: "Add Rep"), image: "plus.circle", color: .green) { run.setOptionalRep(true) })
            }
            if engine.canUndoSkip {
                items.append(Item(title: String(localized: "Undo Skip"), image: "arrow.uturn.backward", color: .slop) { run.undoSkip() })
            } else if engine.nextStep != nil, !engine.endsByButton || run.isPaused {
                items.append(Item(title: String(localized: "Skip Step"), image: "forward.end.fill", color: .slop) { run.skipStep() })
            }
            if engine.step.kind == .recovery, engine.secondsLeft != nil {
                items.append(Item(title: String(localized: "Rest +30"), image: "plus", color: .green) { run.addRest() })
            }
        }
        items.append(Item(title: String(localized: "Lock"), image: "drop.fill", color: .cyan) {
            WKInterfaceDevice.current().enableWaterLock()
        })
        return items
    }

    /// Only a set that waits has Next Step, and only a rest has Rest +30, so there are never too many.
    private func strengthItems(_ engine: StrengthEngine) -> [Item] {
        var items: [Item] = []
        if engine.waitsForAthlete, !run.isPaused {
            items.append(Item(title: String(localized: "Next Step"), image: "forward.fill", color: .slop) { run.pressSplit() })
        }
        if engine.canGoBack {
            items.append(Item(title: String(localized: "Go Back"), image: "arrow.uturn.backward", color: .slop) { run.undoSkip() })
        }
        if engine.nextPart != nil {
            items.append(Item(title: String(localized: "Skip Step"), image: "forward.end.fill", color: .slop) { run.skipStep() })
        }
        if engine.canAddRest {
            items.append(Item(title: String(localized: "Rest +30"), image: "plus", color: .green) { run.addRest() })
        }
        return items
    }

    private func button(_ item: Item) -> some View {
        Button {
            item.action()
            if !isEnding { close() }
        } label: {
            VStack(spacing: 2) {
                Image(systemName: item.image).font(.title3.weight(.semibold)).foregroundStyle(item.color)
                    .frame(height: 22 * WatchSize.scale)
                Text(item.title).font(.caption2).lineLimit(1).minimumScaleFactor(0.7)
            }
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, maxHeight: 78 * WatchSize.scale)
        }
        .buttonStyle(ControlStyle())
    }
}

/// Fills the room it's given, unlike the watch's own button.
private struct ControlStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(.quaternary.opacity(configuration.isPressed ? 1.6 : 1), in: .rect(cornerRadius: 18 * WatchSize.scale))
            .contentShape(.rect)
    }
}

/// Ends the workout. Deleting it takes a second tap, and a double tap lands on Keep instead.
/// It's one sheet, since watchOS drops an alert that comes up while a dialog is still closing.
private struct EndView: View {
    @Environment(RunSession.self) private var run
    @Environment(\.dismiss) private var dismiss
    @State private var isDeleting = false

    var body: some View {
        // For the list of shoes.
        NavigationStack {
            ScrollView {
                VStack(spacing: 8) {
                    if isDeleting {
                        Text("Delete this workout?").font(.headline)
                        Text("It can't be brought back.").font(.footnote).foregroundStyle(.secondary)
                        Button("Delete Workout", role: .destructive) {
                            dismiss()
                            Task { await run.discard() }
                        }
                        .tint(.red)
                        Button("Keep Workout") { isDeleting = false }
                    } else {
                        Text("End this workout?").font(.headline)
                        // The last chance, since a workout in Health can't be changed.
                        if run.strength == nil { ShoeLink().padding(.horizontal, 8 * WatchSize.scale) }
                        Button("End and Save") {
                            dismiss()
                            Task { await run.end() }
                        }
                        .mainButton()
                        Button("Delete Workout…") { isDeleting = true }
                    }
                }
            }
        }
    }
}
