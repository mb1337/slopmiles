import Foundation
import HealthKit
import OSLog
import WatchConnectivity

/// Encodes and compresses mirrored snapshots off the main thread, coalescing rapid updates.
private actor PhoneMirrorSender {
    private var pending: LiveWorkout?
    private var isSending = false
    private let log: Logger

    init(log: Logger) { self.log = log }

    func send(_ workout: LiveWorkout) {
        pending = workout
        guard !isSending else { return }
        isSending = true
        defer { isSending = false }
        while let next = pending {
            pending = nil
            guard let data = try? next.encoded() else { continue }
            let log = self.log
            WCSession.default.sendMessageData(data, replyHandler: nil) { @Sendable error in
                log.debug("The iPhone didn't get the workout: \(error)")
            }
        }
    }

    func finish(_ workout: LiveWorkout) {
        pending = nil
        guard let data = try? workout.encoded() else { return }
        guard WCSession.default.isReachable else {
            WCSession.default.transferUserInfo([LiveWorkout.key: data])
            return
        }
        WCSession.default.sendMessageData(data, replyHandler: nil) { @Sendable _ in
            WCSession.default.transferUserInfo([LiveWorkout.key: data])
        }
    }
}

/// Shows the workout on the iPhone while it goes on. The workout never waits for it, and loses
/// nothing without it.
///
/// What to show goes over WatchConnectivity, which wakes the iPhone app for each message.
/// HealthKit's mirroring is only there to start that app: it's the one way to put a Live Activity
/// on the Lock Screen without opening the app first.
final class PhoneMirror {
    /// Often enough for heart rate. The iPhone counts the time in between by itself.
    private static let interval = 5.0
    /// While paused with no state changes, keep the iPhone under its 20 s timeout with fewer wakes.
    private static let pausedInterval = 9.0

    private var lastSent = Date.distantPast
    private var hasChanges = false
    /// The session the iPhone app was started for.
    private weak var mirrored: HKWorkoutSession?
    private var lastTry = Date.distantPast
    private let sender = PhoneMirrorSender(log: log)

    private nonisolated static let log = Logger(subsystem: "app.slopmiles.watch", category: "mirror")

    /// A new workout, or one that was picked up again.
    func reset() {
        (lastSent, lastTry) = (.distantPast, .distantPast)
        hasChanges = false
    }

    /// Called every second and after each change. Turning the crown makes many of those, so they're
    /// sent at most once a second.
    func update(_ workout: @autoclosure () -> LiveWorkout, session: HKWorkoutSession?, hasChanged: Bool, isPaused: Bool = false) {
        hasChanges = hasChanges || hasChanged
        guard WCSession.default.activationState == .activated, WCSession.default.isReachable else { return }
        if let session { startMirroring(session) }
        let cadence = hasChanges ? 0.9 : (isPaused ? Self.pausedInterval : Self.interval) - 0.1
        guard -lastSent.timeIntervalSinceNow >= cadence else { return }
        lastSent = .now
        hasChanges = false
        let snapshot = workout()
        Task { await sender.send(snapshot) }
    }

    /// The end has to arrive, even when the iPhone is only back later.
    func finish(_ workout: LiveWorkout) {
        guard WCSession.default.activationState == .activated else { return }
        Task { await sender.finish(workout) }
    }

    /// Only works once the session runs. After that the watch reconnects by itself.
    private func startMirroring(_ session: HKWorkoutSession) {
        guard mirrored !== session, session.state == .running, -lastTry.timeIntervalSinceNow >= 30 else { return }
        lastTry = .now
        Task {
            do {
                try await session.startMirroringToCompanionDevice()
                mirrored = session
            } catch {
                Self.log.error("Couldn't start the iPhone app: \(error)")
            }
        }
    }
}
