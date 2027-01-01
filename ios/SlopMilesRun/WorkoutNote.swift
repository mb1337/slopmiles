import Foundation

/// What the athlete said about a workout on the watch, once it was saved. It waits for the iPhone when that's
/// away, and there for the run to come in from Health.
nonisolated struct WatchNote: Codable, Sendable, Equatable, Identifiable {
    static let key = "note"

    var id = UUID()
    var text: String
    /// Tells which of Health's runs it's about.
    var workoutStart: Date
    /// A strength workout has no notes of its own, so they go with the planned one.
    var isStrength: Bool
    /// The `PlannedWorkout`'s ID. Nil for one of the athlete's own.
    var workoutID: String?
    /// When the iPhone got it, which the iPhone fills in.
    var receivedAt: Date?
}
