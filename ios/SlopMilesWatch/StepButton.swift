import SwiftUI
import WatchKit

/// How this watch marks a split or goes on to the next step without looking for something on the screen.
/// The side buttons only pause and resume, as in Apple's Workout app.
enum StepButton {
    /// Apple Watch Ultra.
    case action
    /// Thumb and index finger together, on the others from Series 9 and SE 3 on.
    case doubleTap
    /// Older ones have neither, so it's Next Step or Split in the controls.
    case controls

    static let current: StepButton = {
        // Only an Ultra's screen is this tall. watchOS has no better way to ask.
        if WKInterfaceDevice.current().screenBounds.height >= 250 { return .action }
        return generation >= 7 ? .doubleTap : .controls
    }()

    /// 7 for "Watch7,3", a Series 9.
    private static var generation: Int {
        var system = utsname()
        uname(&system)
        var model = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { model = simulated }
        return Int(model.drop { !$0.isNumber }.prefix { $0.isNumber }) ?? 0
    }

    var toStart: LocalizedStringKey {
        switch self {
        case .action: "Action button to start"
        case .doubleTap: "Double tap to start"
        case .controls: "Swipe right to start"
        }
    }

    var whenDone: LocalizedStringKey {
        switch self {
        case .action: "Action button when done"
        case .doubleTap: "Double tap when done"
        case .controls: "Swipe right when done"
        }
    }

    var forNext: LocalizedStringKey {
        switch self {
        case .action: "Action button for next"
        case .doubleTap: "Double tap for next"
        case .controls: "Swipe right for next"
        }
    }

    func forOffer(isAdded: Bool) -> LocalizedStringKey {
        switch self {
        case .action: isAdded ? "Press again to leave it out" : "Press the Action button"
        case .doubleTap: isAdded ? "Double tap to leave it out" : "Double tap to add it"
        case .controls: isAdded ? "Swipe right to leave it out" : "Swipe right to add it"
        }
    }
}

extension View {
    /// A double tap of the fingers does what the Action button does, on a watch without one. The gesture
    /// needs a button somewhere on the page, so there's one behind it that can't be seen or touched.
    @ViewBuilder
    func marksByDoubleTap(_ run: RunSession, isEnabled: Bool) -> some View {
        if StepButton.current == .doubleTap {
            background {
                Button { run.pressSplit() } label: { Color.clear.contentShape(.rect) }
                    .buttonStyle(.plain)
                    .handGestureShortcut(.primaryAction, isEnabled: isEnabled)
                    .allowsHitTesting(false)
                    .accessibilityLabel(run.strength == nil ? "Split or Next Step" : "Next Step")
            }
        } else {
            self
        }
    }
}
