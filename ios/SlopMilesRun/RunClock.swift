import Foundation

/// The run's stopwatch: running time leaves pauses out. It works from dates, so it's still right
/// after the app was restarted in the middle of a run.
nonisolated struct RunClock: Codable, Sendable, Equatable {
    struct Pause: Codable, Sendable, Equatable {
        var start: Date
        var end: Date?
    }

    var start: Date
    private(set) var pauses: [Pause] = []

    init(start: Date) { self.start = start }

    var isPaused: Bool { pauses.last.map { $0.end == nil } ?? false }

    mutating func pause(at date: Date) {
        guard !isPaused else { return }
        pauses.append(Pause(start: max(date, pauses.last?.end ?? start)))
    }

    mutating func resume(at date: Date) {
        guard isPaused, let last = pauses.last else { return }
        pauses[pauses.count - 1].end = max(date, last.start)
    }

    /// Seconds of running up to a date.
    func seconds(at date: Date) -> Double {
        let paused = pauses.reduce(0.0) { total, pause in
            total + max(0, min(date, pause.end ?? date).timeIntervalSince(pause.start))
        }
        return max(0, date.timeIntervalSince(start) - paused)
    }

    /// When the run had lasted this many seconds.
    func date(at seconds: Double) -> Date {
        var date = start.addingTimeInterval(seconds)
        for pause in pauses {
            guard let end = pause.end, pause.start < date else { break }
            date += end.timeIntervalSince(pause.start)
        }
        return date
    }
}
