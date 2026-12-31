import ActivityKit
import Foundation

/// The workout on Apple Watch as a Live Activity: on the Lock Screen and in the Dynamic Island. The
/// app writes every text, so it does for any kind of workout.
nonisolated struct LiveWorkoutAttributes: ActivityAttributes {
    /// Opens the workout in the app.
    static let url = URL(string: "slopmiles://live")!

    nonisolated struct ContentState: Codable, Hashable, Sendable {
        /// Moves by itself between updates.
        enum Clock: Codable, Hashable, Sendable {
            case down(from: Date, to: Date)
            case up(from: Date)
            case overtime(from: Date)
            case still(String)
        }

        /// "Rep 2 of 4", or "Paused".
        var title: String
        var clock: Clock
        /// What to do: "9.2 mph · 1%".
        var target: String?
        var heartRate: Int?
        var distance: String?
        var next: String?
        var isOver = false
        /// The kind of workout as an SF Symbol. Nil means a run.
        var symbol: String?
        /// Dark-mode theme accent as `0xRRGGBB`, avoiding repeated `WidgetSnapshot` disk reads in the widget extension.
        var accentDark: UInt32?
    }
}
