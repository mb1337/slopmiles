import Foundation
import WatchKit

/// What each moment of a run feels like. How often it buzzes says how the pace was: once on
/// target, twice too fast, three times too slow.
///
/// watchOS has no setting for how strong a haptic is, so nearly all of them are `.notification`, the
/// firmest one meant for any app: `.click` and `.success` get lost while running. (The navigation and
/// depth ones are only for apps with such a session.)
enum Haptics {
    private static var playing: Task<Void, Never>?

    static func play(_ cues: [RunCue]) {
        // One pattern at a time, or they blur together. The most important wins.
        guard let cue = cues.max(by: { priority($0) < priority($1) }) else { return }
        switch cue {
        // Doesn't cut a longer pattern short, or its count would be wrong.
        case .countdown: if playing == nil { buzz(.start) }
        case .begin(.work): buzz(.notification, times: 2)
        case .begin: buzz(.notification)
        case .split(let verdict), .repDone(let verdict):
            switch verdict {
            case .onTarget, nil: buzz(.notification)
            case .tooFast: buzz(.notification, times: 2)
            case .tooSlow: buzz(.notification, times: 3)
            }
        case .beltChange, .optionalOffer, .warmupOver: buzz(.notification, times: 2)
        case .optionalChoice(let added): buzz(added ? .notification : .stop)
        case .planDone: buzz(.notification, times: 3)
        }
    }

    /// A button was pressed with nothing for it to do.
    static func playNothingToDo() { buzz(.retry, times: 2) }
    /// The run stopped recording.
    static func playProblem() { buzz(.failure, times: 3) }

    private static func priority(_ cue: RunCue) -> Int {
        switch cue {
        case .countdown: 0
        case .begin: 1
        case .optionalOffer, .warmupOver: 2
        case .beltChange: 3
        case .split, .optionalChoice: 4
        case .planDone: 5
        case .repDone: 6
        }
    }

    private static func buzz(_ type: WKHapticType, times: Int = 1) {
        playing?.cancel()
        playing = Task {
            for _ in 0..<times {
                WKInterfaceDevice.current().play(type)
                // The next one stops this one, so it gets the time to be felt in full.
                try? await Task.sleep(for: .milliseconds(800))
                if Task.isCancelled { return }
            }
            playing = nil
        }
    }
}
