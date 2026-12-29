import Foundation
import Observation
import WatchConnectivity

/// Hands the plan's upcoming runs to the SlopMiles app on Apple Watch, which keeps them, so a run
/// needs neither the phone nor the server.
@Observable
final class WatchLink: NSObject {
    /// What the athlete's watch has of the plan, for Settings.
    enum Status: Equatable {
        case noWatch, notInstalled
        /// Installed, and the latest plan hasn't been handed over.
        case waiting
        case sent(runs: Int)
    }

    static let shared = WatchLink()
    nonisolated static let contextKey = "runs"
    /// How far ahead the watch knows about.
    nonisolated static let daysAhead = 13

    private(set) var status = Status.noWatch

    @ObservationIgnored private var latest: RunPlanBook?
    @ObservationIgnored private var sent: RunPlanBook?

    /// Replaces what the watch has. It gets there when the two next talk, even with neither app open.
    func send(_ book: RunPlanBook) {
        latest = book
        guard WCSession.isSupported() else { return }
        if WCSession.default.delegate == nil {
            WCSession.default.delegate = self
            WCSession.default.activate()
        }
        deliver()
    }

    private func deliver() {
        let session = WCSession.default
        defer { updateStatus() }
        guard let latest, latest != sent, session.activationState == .activated,
              session.isPaired, session.isWatchAppInstalled,
              let data = try? JSONEncoder().encode(latest) else { return }
        do {
            try session.updateApplicationContext([Self.contextKey: data])
            sent = latest
        } catch {
            // Tried again with the next change, or when the watch comes back.
        }
    }

    private func updateStatus() {
        let session = WCSession.default
        status = if session.activationState != .activated || !session.isPaired { .noWatch }
            else if !session.isWatchAppInstalled { .notInstalled }
            else if let sent, sent == latest { .sent(runs: sent.plans.count { !$0.isDone }) }
            else { .waiting }
    }

    /// The runs from today on, with today's even when it's done, and the saved tracks.
    nonisolated static func book(
        weeks: [TrainingWeek], today: String, units: UnitPreference, defaultTimes: [String: String]?, courses: [MeasuredCourse]?
    ) -> RunPlanBook {
        let last = TrainingWeekBuilder.addDays(today, daysAhead)
        let plans = weeks.flatMap(\.days)
            .filter { $0.date >= today && $0.date <= last }
            .sorted { $0.date < $1.date }
            .compactMap(\.workout)
            .filter(\.workoutType.isRun)
            .map { workout in
                RunPlan(
                    id: workout.id,
                    date: workout.date,
                    time: workout.resolvedScheduledTime(defaults: defaultTimes),
                    title: workout.title,
                    isTreadmill: workout.isTreadmill,
                    isTrack: workout.track == true,
                    course: workout.course,
                    minutes: workout.targetDurationMinutes,
                    meters: workout.targetDistanceKm * 1000,
                    paceCue: workout.targetPaceDescription?.nonEmpty,
                    heartRateCue: workout.targetHrZone?.nonEmpty,
                    structure: workout.structure,
                    isDone: workout.completed == true
                )
            }
        return RunPlanBook(units: units, plans: plans, tracks: courses?.compactMap(\.savedTrack))
    }
}

extension WatchLink: WCSessionDelegate {
    nonisolated func session(_: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: (any Error)?) {
        Task { @MainActor in self.deliver() }
    }

    nonisolated func sessionDidBecomeInactive(_: WCSession) {}

    /// The athlete switched to another watch, which has nothing yet.
    nonisolated func sessionDidDeactivate(_: WCSession) {
        Task { @MainActor in
            self.sent = nil
            WCSession.default.activate()
        }
    }

    /// The watch app was installed or removed.
    nonisolated func sessionWatchStateDidChange(_: WCSession) {
        Task { @MainActor in
            self.sent = nil
            self.deliver()
        }
    }
}
