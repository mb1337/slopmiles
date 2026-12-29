import CoreLocation
import Foundation
import HealthKit
import Observation
import OSLog
import WatchKit

/// Records a run with HealthKit and drives the engine with what the watch measures.
@Observable
final class RunSession: NSObject {
    static let shared = RunSession()

    enum Phase { case idle, starting, running, saving, summary }

    /// Where the run is.
    enum Surface: Hashable {
        case road
        case track(Track, lane: Int)
        case treadmill
    }

    private(set) var phase = Phase.idle
    private(set) var engine = RunEngine(plan: nil, units: .mi)
    private(set) var isPaused = false
    /// The run was saved to Health. False on the summary when that failed.
    private(set) var isSaved = false
    var error: String?

    @ObservationIgnored private var clock = RunClock(start: .now)
    @ObservationIgnored private let store = HKHealthStore()
    @ObservationIgnored private var session: HKWorkoutSession?
    @ObservationIgnored private var builder: HKLiveWorkoutBuilder?
    @ObservationIgnored private var watcher: LineWatcher?
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var newLocations: [CLLocation] = []
    @ObservationIgnored private var savedBelt = RunMark()
    @ObservationIgnored private var lastSave = 0.0
    @ObservationIgnored private var stopped: CheckedContinuation<Void, Never>?
    @ObservationIgnored private var isRecovering = false
    @ObservationIgnored private var hasAddedDetails = false

    private static let log = Logger(subsystem: "app.slopmiles.watch", category: "run")
    private static let distance = HKQuantityType(.distanceWalkingRunning)
    private static let heartRate = HKQuantityType(.heartRate)
    private static let perMinute = HKUnit.count().unitDivided(by: .minute())

    // MARK: Starting

    func start(plan: RunPlan?, units: UnitPreference, surface: Surface) async {
        guard phase == .idle || phase == .summary else { return }
        phase = .starting
        error = nil
        do {
            try await requestAuthorization()
            var track: (track: Track, lane: Int)?
            if case .track(let saved, let lane) = surface { track = (saved, lane) }
            let isTreadmill = surface == .treadmill
            engine = RunEngine(plan: plan, units: units, isTreadmill: isTreadmill, track: track)
            watcher = track.map { LineWatcher(track: $0.track) }

            let configuration = HKWorkoutConfiguration()
            configuration.activityType = .running
            configuration.locationType = isTreadmill ? .indoor : .outdoor
            let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
            attach(session)
            RunJournal.delete()
            newLocations = []
            savedBelt = RunMark()
            lastSave = 0
            isPaused = false
            isSaved = false
            hasAddedDetails = false

            let start = Date.now
            clock = RunClock(start: start)
            session.startActivity(with: start)
            try await builder?.beginCollection(at: start)
            begin()
            Haptics.play([.begin(engine.step.kind)])
        } catch {
            session?.end()
            session = nil
            builder = nil
            self.error = error.localizedDescription
            phase = .idle
        }
    }

    private func requestAuthorization() async throws {
        let read: Set<HKObjectType> = [
            HKObjectType.workoutType(), Self.heartRate, Self.distance,
            HKQuantityType(.activeEnergyBurned), HKQuantityType(.basalEnergyBurned), HKQuantityType(.stepCount),
            HKQuantityType(.runningSpeed), HKQuantityType(.runningPower), HKQuantityType(.runningStrideLength),
            HKQuantityType(.runningVerticalOscillation), HKQuantityType(.runningGroundContactTime),
        ]
        try await store.requestAuthorization(
            toShare: [HKObjectType.workoutType(), HKSeriesType.workoutRoute(), Self.distance], read: read
        )
        guard store.authorizationStatus(for: .workoutType()) == .sharingAuthorized else {
            throw RunError.notAllowed
        }
    }

    private func attach(_ session: HKWorkoutSession) {
        let builder = session.associatedWorkoutBuilder()
        let configuration = session.workoutConfiguration
        let source = HKLiveWorkoutDataSource(healthStore: store, workoutConfiguration: configuration)
        // The belt's distance is written instead of the watch's guess.
        if engine.goesByBelt { source.disableCollection(for: Self.distance) }
        builder.dataSource = source
        session.delegate = self
        builder.delegate = self
        self.session = session
        self.builder = builder
    }

    private func begin() {
        phase = .running
        if !engine.isTreadmill {
            LocationFeed.shared.onFixes = { [weak self] in self?.add($0) }
            LocationFeed.shared.start(inBackground: true)
        } else {
            LocationFeed.shared.stop()
        }
        ticker?.cancel()
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                self.tick()
                // Just after the running time turns over, so the numbers move on time.
                let seconds = self.clock.seconds(at: .now)
                try? await Task.sleep(for: .seconds(seconds.rounded(.down) + 1.01 - seconds))
            }
        }
    }

    /// Picks up a run the app was stopped in the middle of.
    func recover() async {
        guard phase == .idle, !isRecovering else { return }
        isRecovering = true
        defer { isRecovering = false }
        guard let session = try? await store.recoverActiveWorkoutSession() else {
            // The watch already ended it, so there's nothing left to carry on with.
            RunJournal.delete()
            return
        }
        if let journal = RunJournal.load() {
            engine = journal.engine
            clock = journal.clock
            watcher = journal.watcher
            savedBelt = journal.savedBelt
            hasAddedDetails = journal.hasAddedDetails
        } else {
            engine = RunEngine(plan: nil, units: PhoneLink.shared.units, isTreadmill: session.workoutConfiguration.locationType == .indoor)
            clock = RunClock(start: session.startDate ?? .now)
        }
        if session.state == .stopped || session.state == .ended {
            // The athlete had ended it, and only the saving was cut off.
            self.session = session
            builder = session.associatedWorkoutBuilder()
            await saveToHealth()
            return
        }
        attach(session)
        setPaused(session.state == .paused, at: .now)
        begin()
    }

    // MARK: Following the run

    private var seconds: Double { clock.seconds(at: .now) }

    private func tick() {
        guard phase == .running, !clock.isPaused else { return }
        perform { $0.tick(at: $1) }
        if engine.now.seconds - lastSave >= 10 { save() }
    }

    /// Changes the engine and lets the athlete feel what came of it.
    private func perform(_ change: (inout RunEngine, Double) -> [RunCue]) {
        let cues = change(&engine, seconds)
        guard !cues.isEmpty else { return }
        Haptics.play(cues)
        if cues != [.countdown] { save() }
    }

    private func save() {
        lastSave = engine.now.seconds
        writeBelt()
        RouteLog.append(newLocations)
        newLocations = []
        RunJournal(engine: engine, clock: clock, watcher: watcher, savedBelt: savedBelt, hasAddedDetails: hasAddedDetails).save()
    }

    private func writeBelt() {
        let now = engine.now
        guard engine.goesByBelt, now.meters - savedBelt.meters > 1, now.seconds - savedBelt.seconds > 1 else { return }
        let sample = HKQuantitySample(
            type: Self.distance,
            quantity: HKQuantity(unit: .meter(), doubleValue: now.meters - savedBelt.meters),
            start: clock.date(at: savedBelt.seconds), end: clock.date(at: now.seconds)
        )
        savedBelt = now
        builder?.add([sample]) { _, _ in }
    }

    private func add(_ locations: [CLLocation]) {
        guard phase == .running, !clock.isPaused else { return }
        for location in locations where location.timestamp >= clock.start && location.horizontalAccuracy >= 0 {
            if location.horizontalAccuracy <= 50 { newLocations.append(location) }
            guard watcher != nil, location.horizontalAccuracy <= 20 else { continue }
            let crossing = watcher?.add(location.point, at: clock.seconds(at: location.timestamp))
            engine.isNearLine = watcher?.isNearLine ?? false
            if let crossing { perform { engine, _ in engine.passLine(at: crossing) } }
        }
    }

    private func collect(distance: (meters: Double, date: Date)?, heartRate: Double?) {
        guard phase == .running else { return }
        if let distance { engine.addDistance(total: distance.meters, at: clock.seconds(at: distance.date)) }
        if let heartRate { engine.addHeartRate(heartRate) }
    }

    // MARK: The athlete

    func pressSplit() { perform { $0.pressSplit(at: $1) } }
    func skipStep() { perform { $0.skipStep(at: $1) } }
    func undoSkip() { perform { $0.undoSkip(at: $1) } }
    func addRest() { engine.addRest(30) }
    func setOptionalRep(_ isWanted: Bool) { engine.setOptionalRep(isWanted) }
    func setBeltSpeed(_ speed: Double) { engine.setBeltSpeed(speed) }

    func togglePause() {
        if clock.isPaused { session?.resume() } else { session?.pause() }
        #if DEBUG
        if session == nil { setPaused(!clock.isPaused, at: .now) }
        #endif
    }

    private func setPaused(_ paused: Bool, at date: Date) {
        if paused {
            tick()
            clock.pause(at: date)
        } else {
            clock.resume(at: date)
        }
        isPaused = clock.isPaused
        if phase == .running { save() }
    }

    // MARK: Ending

    func end() async {
        guard phase == .running else { return }
        let end = Date.now
        engine.finish(at: clock.seconds(at: end))
        save()
        ticker?.cancel()
        LocationFeed.shared.stop()
        phase = .saving
        await stopSession(at: end)
        await saveToHealth()
    }

    /// Tries again when Health wouldn't take the run.
    func saveToHealth() async {
        phase = .saving
        error = nil
        do {
            try await writeWorkout(end: clock.date(at: engine.now.seconds))
            isSaved = true
            close()
            RunJournal.delete()
        } catch {
            self.error = error.localizedDescription
        }
        phase = .summary
    }

    func discard() async {
        guard phase == .running else { return }
        ticker?.cancel()
        LocationFeed.shared.stop()
        await stopSession(at: .now)
        builder?.discardWorkout()
        close()
        RunJournal.delete()
        phase = .idle
    }

    func closeSummary() {
        close()
        RunJournal.delete()
        phase = .idle
    }

    private func stopSession(at date: Date) async {
        guard let session, session.state == .running || session.state == .paused else { return }
        await withCheckedContinuation { continuation in
            stopped = continuation
            session.stopActivity(with: date)
            // Don't hang on to the run if the watch never answers.
            Task {
                try? await Task.sleep(for: .seconds(3))
                self.finishStopping()
            }
        }
    }

    private func finishStopping() {
        stopped?.resume()
        stopped = nil
    }

    private func close() {
        session?.end()
        session = nil
        builder = nil
    }

    private func writeWorkout(end: Date) async throws {
        guard let session, let builder else { return }
        // Steps can only be added while the builder still collects. A second try must not add
        // them, or the route, twice.
        if !hasAddedDetails {
            await addDetails(to: builder, configuration: session.workoutConfiguration, end: end)
            hasAddedDetails = true
            save()
        }
        if builder.endDate == nil { try await builder.endCollection(at: end) }
        // The builder finishes the route together with the workout.
        try await builder.finishWorkout()
    }

    private func addDetails(to builder: HKLiveWorkoutBuilder, configuration: HKWorkoutConfiguration, end: Date) async {
        var metadata: [String: Any] = [HKMetadataKeyIndoorWorkout: engine.isTreadmill]
        if let title = engine.plan?.title { metadata[HKMetadataKeyWorkoutBrandName] = title }
        try? await builder.addMetadata(metadata)

        // Each step on its own, so the coach can compare it with the plan. They're added now, when
        // the athlete's corrections are all in.
        if engine.plan?.structure != nil {
            for result in engine.results {
                let (from, to) = (clock.date(at: result.start.seconds), min(end, clock.date(at: result.end.seconds)))
                guard to > from else { continue }
                do {
                    try await builder.addWorkoutActivity(HKWorkoutActivity(
                        workoutConfiguration: configuration, start: from, end: to, metadata: nil
                    ))
                } catch {
                    Self.log.error("Couldn't add a step: \(error)")
                }
            }
        }

        let route = RouteLog.load().filter { $0.timestamp <= end }
        if !route.isEmpty, let series = builder.seriesBuilder(for: .workoutRoute()) as? HKWorkoutRouteBuilder {
            for start in stride(from: 0, to: route.count, by: 500) {
                try? await series.insertRouteData(Array(route[start..<min(start + 500, route.count)]))
            }
        }
    }

    #if DEBUG
    /// Shows a run without recording one, for screenshots.
    func show(_ engine: RunEngine, phase: Phase = .running) {
        self.engine = engine
        self.phase = phase
        isSaved = true
        clock = RunClock(start: Date.now.addingTimeInterval(-engine.now.seconds))
    }
    #endif
}

enum RunError: LocalizedError {
    case notAllowed

    var errorDescription: String? {
        String(localized: "SlopMiles can't save runs. On this watch, open Settings → Health → Apps → SlopMiles and turn everything on.")
    }
}

extension RunSession: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(
        _: HKWorkoutSession, didChangeTo state: HKWorkoutSessionState, from _: HKWorkoutSessionState, date: Date
    ) {
        Task { @MainActor in
            switch state {
            case .paused: self.setPaused(true, at: date)
            case .running: self.setPaused(false, at: date)
            case .stopped, .ended: self.finishStopping()
            default: break
            }
        }
    }

    nonisolated func workoutSession(_: HKWorkoutSession, didFailWithError error: any Error) {
        let message = error.localizedDescription
        Task { @MainActor in self.error = message }
    }

    nonisolated func workoutSession(_: HKWorkoutSession, didGenerate event: HKWorkoutEvent) {
        // The side button and crown pressed together.
        guard event.type == .pauseOrResumeRequest else { return }
        Task { @MainActor in self.togglePause() }
    }
}

extension RunSession: HKLiveWorkoutBuilderDelegate {
    nonisolated func workoutBuilder(_ builder: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
        var distance: (meters: Double, date: Date)?
        var heartRate: Double?
        if types.contains(HKQuantityType(.distanceWalkingRunning)),
           let statistics = builder.statistics(for: HKQuantityType(.distanceWalkingRunning)),
           let meters = statistics.sumQuantity()?.doubleValue(for: .meter()) {
            distance = (meters, statistics.mostRecentQuantityDateInterval()?.end ?? statistics.endDate)
        }
        if types.contains(HKQuantityType(.heartRate)) {
            heartRate = builder.statistics(for: HKQuantityType(.heartRate))?
                .mostRecentQuantity()?.doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
        }
        Task { @MainActor [distance, heartRate] in self.collect(distance: distance, heartRate: heartRate) }
    }

    nonisolated func workoutBuilderDidCollectEvent(_: HKLiveWorkoutBuilder) {}
}
