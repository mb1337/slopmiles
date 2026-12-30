import Foundation

/// A button pressed on the iPhone's live screen, for the watch to act on. The watch answers with
/// the workout as it is then.
nonisolated struct LiveCommand: Codable, Sendable {
    /// What to end up with, not what to switch, so a second tap does no harm.
    enum Action: Codable, Sendable, Hashable {
        case pause, resume
        case skipStep, undoSkip
        /// Starts what waits for the athlete: the first rep after the warm-up, or the step after an open
        /// one, such as a set by reps. In a strength workout also the next set, before the rest is up.
        case startNext
        case addRest
        case setOptionalRep(Bool)
        /// Meters per second.
        case setBeltSpeed(Double)

        /// Pausing means the same whatever step the run is in.
        var isAboutStep: Bool { self != .pause && self != .resume }
    }

    /// `LiveWorkout.id`
    var workout: Date
    /// The step it was pressed in. The run may have moved on by the time it arrives.
    var step: Int
    var action: Action

    func encoded() throws -> Data { try JSONEncoder().encode(self) }
    init?(encoded data: Data) {
        guard let command = try? JSONDecoder().decode(LiveCommand.self, from: data) else { return nil }
        self = command
    }

    init(workout: Date, step: Int, action: Action) {
        (self.workout, self.step, self.action) = (workout, step, action)
    }
}
