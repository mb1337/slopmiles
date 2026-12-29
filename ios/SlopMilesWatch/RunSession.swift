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
        case course(Course)
        case treadmill
    }

    private(set) var phase = Phase.idle
    private(set) var engine = RunEngine(plan: nil, units: .mi)
    private(set) var isPaused = false
    /// The run was saved to Health. False on the summary when that failed.
    private(set) var isSaved = false
    var error: String?
    private(set) var errorTitle = ""
    /// The watch ended the recording by itself, so all that's left is to save it.
    private(set) var hasStopped = false
    /// Asks what to do about that.
    var asksToSave = false

    @ObservationIgnored private var clock = RunClock(start: .now)
    @ObservationIgnored private let store = HKHealthStore()
    @ObservationIgnored private var session: HKWorkoutSession?
    @ObservationIgnored private var builder: HKLiveWorkoutBuilder?
    @ObservationIgnored private var watcher: LineWatcher?
    @ObservationIgnored private var ticker: Task<Void, Never>?
    @ObservationIgnored private var newLocations: [CLLocation] = []
    @ObservationIgnored private var savedBelt = RunMark()
    @ObservationIgnored private var beltWrite: Task<Void, Never>?
    @ObservationIgnored private var lastSave = 0.0
    @ObservationIgnored private var stopped: CheckedContinuation<Void, Never>?
    @ObservationIgnored private var isRecovering = false
    /// The athlete is ending or deleting the run.
    @ObservationIgnored private var isEnding = false
    @ObservationIgnored private var hasAddedDetails = false

    private nonisolated static let log = Logger(subsystem: "app.slopmiles.watch", category: "run")
    private static let distance = HKQuantityType(.distanceWalkingRunning)
    private static let heartRate = HKQuantityType(.heartRate)
    private static let perMinute = HKUnit.count().unitDivided(by: .minute())

    // MARK: Starting

    func start(plan: RunPlan?, units: UnitPreference, surface: Surface) async {
        guard phase == .idle else { return }
        phase = .starting
        error = nil
        do {
            try await requestAuthorization()
            var track: (track: Track, lane: Int)?
            var course: Course?
            switch surface {
            case .track(let saved, let lane): track = (saved, lane)
            case .course(let planned): course = planned
            case .road, .treadmill: break
            }
            let isTreadmill = surface == .treadmill
            let watcher = track.map { LineWatcher(track: $0.track) } ?? course.map { LineWatcher(course: $0) }
            let nearLine = LocationFeed.shared.recent.flatMap { watcher?.line(at: $0.point) }
            engine = RunEngine(plan: plan, units: units, isTreadmill: isTreadmill, track: track, course: course, nearLine: nearLine)
            self.watcher = watcher

            let configuration = HKWorkoutConfiguration()
            configuration.activityType = .running
            configuration.locationType = isTreadmill ? .indoor : .outdoor
            let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
            attach(session)
            RunJournal.delete()
            newLocations = []
            savedBelt = RunMark()
            beltWrite?.cancel()
            beltWrite = nil
            lastSave = 0
            isPaused = false
            isSaved = false
            hasAddedDetails = false
            (hasStopped, asksToSave, isEnding) = (false, false, false)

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
            errorTitle = String(localized: "Couldn't Start")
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
        // The belt's distance is written instead of the watch's guess when Health allows it.
        if engine.goesByBelt, store.authorizationStatus(for: Self.distance) == .sharingAuthorized {
            source.disableCollection(for: Self.distance)
        }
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
                if self.clock.isPaused {
                    try? await Task.sleep(for: .seconds(1))
                    continue
                }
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
            if let engine = RunJournal.load()?.engine {
                let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
                errorTitle = String(localized: "Run Interrupted")
                error = String(localized: "SlopMiles stopped during your last run (\(RunFormat.clock(engine.now.seconds)), \(distance.value) \(distance.unit)). Check the Fitness app to see if it was saved.")
            }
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
            // The athlete had ended it, or another app stopped it, and saving was cut off.
            self.session = session
            builder = session.associatedWorkoutBuilder()
            if !hasAddedDetails {
                engine.finish(at: clock.seconds(at: session.endDate ?? .now))
            }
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

    /// Changes the engine and lets the athlete feel what came of it. False when nothing did.
    @discardableResult
    private func perform(_ change: (inout RunEngine, Double) -> [RunCue]) -> Bool {
        guard phase == .running else { return false }
        let cues = change(&engine, seconds)
        guard !cues.isEmpty else { return false }
        Haptics.play(cues)
        if cues != [.countdown] { save() }
        return true
    }

    private func save(flushBeltNow: Bool = true) {
        lastSave = engine.now.seconds
        RouteLog.append(newLocations)
        newLocations = []
        writeJournal()
        if flushBeltNow, engine.goesByBelt {
            let previous = beltWrite
            beltWrite = Task { [weak self] in
                await previous?.value
                await self?.flushBelt()
            }
        }
    }

    private func writeJournal() {
        RunJournal(engine: engine, clock: clock, watcher: watcher, savedBelt: savedBelt, hasAddedDetails: hasAddedDetails).save()
    }

    private func flushBelt(final: Bool = false) async {
        let now = engine.now
        let minimum = final ? 0.1 : 1.0
        guard engine.goesByBelt, store.authorizationStatus(for: Self.distance) == .sharingAuthorized, let builder,
              now.meters - savedBelt.meters > minimum,
              now.seconds - savedBelt.seconds > minimum else { return }
        let start = clock.date(at: savedBelt.seconds)
        let end = clock.date(at: now.seconds)
        guard end > start else { return }
        let sample = HKQuantitySample(
            type: Self.distance,
            quantity: HKQuantity(unit: .meter(), doubleValue: now.meters - savedBelt.meters),
            start: start, end: end
        )
        do {
            try await builder.addSamples([sample])
            savedBelt = now
            writeJournal()
        } catch {
            Self.log.error("Couldn't save belt distance: \(error)")
        }
    }

    private func add(_ locations: [CLLocation]) {
        guard phase == .running, !clock.isPaused else { return }
        for location in locations where location.timestamp >= clock.start && location.horizontalAccuracy >= 0 {
            if location.horizontalAccuracy <= 50 { newLocations.append(location) }
            guard watcher != nil, location.horizontalAccuracy <= 20 else { continue }
            let crossing = watcher?.add(
                location.point, at: clock.seconds(at: location.timestamp),
                slowest: engine.restsByDistance ? LineWatcher.walking : LineWatcher.running
            )
            engine.nearLine = watcher?.nearLine
            if let crossing { perform { engine, _ in engine.passLine(at: crossing.seconds, line: crossing.line) } }
        }
    }

    private func collect(distance: (meters: Double, date: Date)?, heartRate: Double?) {
        guard phase == .running else { return }
        if let distance { engine.addDistance(total: distance.meters, at: clock.seconds(at: distance.date)) }
        if let heartRate { engine.addHeartRate(heartRate) }
    }

    // MARK: The athlete

    /// The Action button, or the split button in Controls. A press never goes unanswered: with
    /// nothing to mark it only buzzes, since pausing by accident would cost more.
    func pressSplit() {
        guard phase == .running else { return }
        if clock.isPaused {
            togglePause()
        } else if !perform({ $0.pressSplit(at: $1) }) {
            Haptics.playNothingToDo()
        }
    }

    func skipStep() { perform { $0.skipStep(at: $1) } }
    func undoSkip() { perform { $0.undoSkip(at: $1) } }

    func addRest() {
        guard phase == .running else { return }
        engine.addRest(30)
        save(flushBeltNow: false)
    }

    func setOptionalRep(_ isWanted: Bool) {
        guard phase == .running else { return }
        engine.setOptionalRep(isWanted)
        Haptics.play([.optionalChoice(added: isWanted)])
        save(flushBeltNow: false)
    }

    func setBeltSpeed(_ speed: Double) {
        guard phase == .running else { return }
        engine.setBeltSpeed(speed)
        save(flushBeltNow: false)
    }

    /// Digital Crown + Side Button (or Action + Side on Ultra): marks a split that's close by,
    /// advances an open step or a finished warm-up, or answers an offered optional rep; otherwise pauses or resumes.
    func handleSideButtons() {
        guard phase == .running else { return }
        if clock.isPaused || !perform({ $0.pressSplit(at: $1) }) { togglePause() }
    }

    func togglePause() {
        guard phase == .running else { return }
        guard !hasStopped else { return asksToSave = true }
        if clock.isPaused { session?.resume() } else { session?.pause() }
        #if DEBUG
        if session == nil { setPaused(!clock.isPaused, at: .now) }
        #endif
    }

    /// The recording ended without the athlete asking, as when another app starts a workout. The
    /// clock stops too, so the run doesn't seem to go on.
    private func recordingStopped(at date: Date) {
        guard phase == .running, !isEnding, !hasStopped else { return }
        setPaused(true, at: date)
        LocationFeed.shared.stop()
        hasStopped = true
        asksToSave = true
        Haptics.playProblem()
    }

    private func setPaused(_ paused: Bool, at date: Date) {
        if paused {
            tick()
            clock.pause(at: date)
        } else {
            clock.resume(at: date)
        }
        watcher?.reset()
        isPaused = clock.isPaused
        if phase == .running { save() }
    }

    // MARK: Ending

    func end() async {
        guard phase == .running else { return }
        let end = Date.now
        engine.finish(at: clock.seconds(at: end))
        save(flushBeltNow: false)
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
            let end = session?.endDate ?? max(clock.date(at: engine.now.seconds), .now)
            try await writeWorkout(end: end)
            isSaved = true
            if engine.countsAsDone, let plan = engine.plan { PhoneLink.shared.markDone(plan) }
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
        error = nil
        close()
        RunJournal.delete()
        phase = .idle
    }

    private func stopSession(at date: Date) async {
        isEnding = true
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
            save(flushBeltNow: false)
        }
        if builder.endDate == nil { try await builder.endCollection(at: end) }
        // The builder finishes the route together with the workout.
        try await builder.finishWorkout()
    }

    private func addDetails(to builder: HKLiveWorkoutBuilder, configuration: HKWorkoutConfiguration, end: Date) async {
        await beltWrite?.value
        await flushBelt(final: true)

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
    func show(_ engine: RunEngine, phase: Phase = .running, isSaved: Bool = true, hasStopped: Bool = false) {
        self.engine = engine
        self.phase = phase
        self.isSaved = isSaved
        clock = RunClock(start: Date.now.addingTimeInterval(-engine.now.seconds))
        if hasStopped { recordingStopped(at: .now) }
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
            case .stopped, .ended:
                self.finishStopping()
                self.recordingStopped(at: date)
            default: break
            }
        }
    }

    nonisolated func workoutSession(_: HKWorkoutSession, didFailWithError error: any Error) {
        Self.log.error("The recording failed: \(error)")
        Task { @MainActor in self.recordingStopped(at: .now) }
    }

    nonisolated func workoutSession(_: HKWorkoutSession, didGenerate event: HKWorkoutEvent) {
        // The side button and crown pressed together.
        guard event.type == .pauseOrResumeRequest else { return }
        Task { @MainActor in self.handleSideButtons() }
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
