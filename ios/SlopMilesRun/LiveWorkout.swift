import Foundation

/// A workout as it goes on, which the watch sends the iPhone to show. It holds everything needed
/// to carry on counting between two of them, so the iPhone's numbers move every second.
nonisolated struct LiveWorkout: Codable, Sendable {
    enum State: String, Codable, Sendable {
        /// Going on, or paused: `clock` knows which.
        case active
        /// The watch stopped recording by itself, and asks the athlete to save what there is.
        case stopped
        case finished, discarded
    }

    /// What kind of workout it is, with what to show for it.
    enum Activity: Codable, Sendable {
        case run(RunEngine)
        case strength(StrengthEngine)
    }

    /// The key it has in a dictionary sent between the devices.
    static let key = "live"

    var sentAt: Date
    var clock: RunClock
    var state: State
    var activity: Activity

    /// The same for as long as the workout lasts.
    var id: Date { clock.start }
    var isOver: Bool { state == .finished || state == .discarded }
    var isCounting: Bool { state == .active && !clock.isPaused }

    /// The watch sends every five seconds, and the iPhone can only guess for so long.
    func isLost(at date: Date) -> Bool { !isOver && date.timeIntervalSince(sentAt) > 20 }

    /// Where it has got to by now, going by the clock since it was sent.
    func activity(at date: Date) -> Activity {
        guard isCounting else { return activity }
        switch activity {
        case .run(var engine):
            _ = engine.tick(at: clock.seconds(at: date))
            return .run(engine)
        case .strength(var engine):
            _ = engine.tick(at: clock.seconds(at: date))
            return .strength(engine)
        }
    }

    /// Compressed: repeats of a step are nearly the same text.
    func encoded() throws -> Data {
        try (JSONEncoder().encode(self) as NSData).compressed(using: .zlib) as Data
    }

    /// Nil when it's from a version of the watch app that this one doesn't understand.
    init?(encoded data: Data) {
        guard let json = try? (data as NSData).decompressed(using: .zlib) as Data,
              let workout = try? JSONDecoder().decode(LiveWorkout.self, from: json) else { return nil }
        self = workout
    }

    init(sentAt: Date, clock: RunClock, state: State, activity: Activity) {
        self.sentAt = sentAt
        self.clock = clock
        self.state = state
        self.activity = activity
    }
}
