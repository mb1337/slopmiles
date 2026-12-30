import Foundation
import WatchKit

/// What each moment of a run feels like. How often it buzzes says how the pace was: once on
/// target, twice too fast, three times too slow.
enum Haptics {
    static func play(_ cues: [RunCue]) {
        // One pattern at a time, or they blur together. The most important wins.
        guard let cue = cues.max(by: { priority($0) < priority($1) }) else { return }
        switch cue {
        case .countdown: buzz(.click)
        case .begin(.work): buzz(.start)
        case .begin: buzz(.stop)
        case .split(let verdict), .repDone(let verdict):
            switch verdict {
            case .onTarget, nil: buzz(.success)
            case .tooFast: buzz(.directionDown, times: 2)
            case .tooSlow: buzz(.directionUp, times: 3)
            }
        case .beltChange, .optionalOffer, .warmupOver: buzz(.notification)
        case .optionalChoice(let added): buzz(added ? .success : .stop)
        case .planDone: buzz(.success, times: 2)
        }
    }

    /// A button was pressed with nothing for it to do.
    static func playNothingToDo() { buzz(.retry) }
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
        Task {
            for time in 0..<times {
                if time > 0 { try? await Task.sleep(for: .milliseconds(450)) }
                WKInterfaceDevice.current().play(type)
            }
        }
    }
}
