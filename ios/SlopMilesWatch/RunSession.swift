import CoreLocation
import Foundation
import HealthKit
import Observation
import OSLog
import WatchKit

/// Records a run or strength workout with HealthKit and drives its engine with what the watch measures.
@Observable
final class RunSession: NSObject {
    static let shared = RunSession()

    /// `ready` is set up and warming up its sensors, but records nothing until the athlete starts it.
    enum Phase { case idle, starting, ready, running, saving, summary }

    /// Where the run is.
    enum Surface: Hashable {
        case road
        case track(Track, lane: Int)
        case course(Course)
        case treadmill

        /// On the treadmill or course when the plan is, on a saved track when it's planned there or has
        /// reps to split and the runner is standing at one, else on the road.
        static func automatic(for plan: RunPlan?) -> Surface {
            if plan?.isTreadmill == true { return .treadmill }
            if let course = plan?.course { return .course(course) }
            guard let plan, plan.suitsTrack,
                  let track = TrackStore.shared.track(for: plan, near: LocationFeed.shared.recentPoint) else { return .road }
            return .track(track, lane: TrackStore.shared.lane)
        }
    }

    /// The workout that's ready to start.
    struct Upcoming {
        var plan: RunPlan?
        /// A strength workout instead of a run.
        var strength: StrengthPlan?
        var units: UnitPreference
        /// Where the athlete said they'd run it. Nil leaves it to where they are.
        var chosen: Surface?

        var surface: Surface { chosen ?? .automatic(for: plan) }
        /// It starts on the road, and moves to a saved track once the runner gets there.
        var looksForTrack: Bool { chosen == nil && plan?.suitsTrack == true && surface == .road }

        var planID: String? { strength?.id ?? plan?.id }
        /// Where it is, in words. Nil indoors.
        var place: String? {
            guard strength == nil else { return nil }
            return switch surface {
            case .treadmill: nil
            case .track(let track, let lane): String(localized: "\(track.name), lane \(lane)")
            case .course(let course): course.name
            case .road:
                looksForTrack && !TrackStore.shared.tracks.isEmpty
                    ? String(localized: "Road, then track in lane \(TrackStore.shared.lane)") : String(localized: "Road")
            }
        }
    }

    private(set) var phase = Phase.idle
    private(set) var upcoming: Upcoming?
    /// What the sensor reads while the run is ready. Nil until it has found a pulse.
    private(set) var readyHeartRate: Double?
    /// What the plan doesn't say to set the belt to. The athlete goes through these before the run can start.
    private(set) var belts: [BeltChoice] = []
    private var beltIndex = 0
    @ObservationIgnored private var beltKinds: [String: RunStep.Kind] = [:]
    private(set) var engine = RunEngine(plan: nil, units: .mi)
    /// The strength workout going on. Nil during a run, which is in `engine`.
    private(set) var strength: StrengthEngine?
    /// What the athlete says they're running in, saved with the run. Nil until they pick one, and for strength.
    private(set) var shoe: WatchShoe?
    /// The run that's ready waits for the athlete to pick a shoe or skip it.
    var needsShoe: Bool { phase == .ready && asksForShoe && !PhoneLink.shared.shoes.isEmpty }
    private var asksForShoe = false
    /// The one to set now. The run can't start before there are none left.
    var beltToSet: BeltChoice? { phase == .ready && belts.indices.contains(beltIndex) ? belts[beltIndex] : nil }
    private(set) var isPaused = false
    /// The run was saved to Health. False on the summary when that failed.
    private(set) var isSaved = false
    /// What the athlete said about the workout on the summary. The iPhone keeps it from here on.
    private(set) var notes: [String] = []
    /// Health isn't allowed to save routes.
    private(set) var isRouteOff = false
    /// The route of the workout on the summary waits on the watch until Health may save it.
    private(set) var isRouteKept = false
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
    @ObservationIgnored private var readyTasks: [Task<Void, Never>] = []
    @ObservationIgnored private var looksForTrack = false
    @ObservationIgnored private var newLocations: [CLLocation] = []
    @ObservationIgnored private var savedBelt = RunMark()
    @ObservationIgnored private var beltWrite: Task<Void, Never>?
    @ObservationIgnored private var beltSaveTask: Task<Void, Never>?
    @ObservationIgnored private var lastSave = 0.0
    @ObservationIgnored private var stopped: CheckedContinuation<Void, Never>?
    @ObservationIgnored private var isRecovering = false
    /// The athlete is ending or deleting the run.
    @ObservationIgnored private var isEnding = false
    @ObservationIgnored private var hasAddedDetails = false
    @ObservationIgnored private var isRouteMissing = false
    /// What's ready is only what the iPhone most likely means. It hasn't said yet.
    @ObservationIgnored private var isGuess = false
    @ObservationIgnored private let mirror = PhoneMirror()
    @ObservationIgnored private var lastSidePress = Date.distantPast

    private nonisolated static let log = Logger(subsystem: "app.slopmiles.watch", category: "run")
    private nonisolated static let distance = HKQuantityType(.distanceWalkingRunning)
    private nonisolated static let heartRate = HKQuantityType(.heartRate)
    private nonisolated static let perMinute = HKUnit.count().unitDivided(by: .minute())

    // MARK: Starting

    /// Gets GPS and heart rate going, and waits for the athlete to start the run.
    func prepare(plan: RunPlan?, units: UnitPreference, on chosen: Surface? = nil) async {
        await prepare(Upcoming(plan: plan, units: units, chosen: chosen))
    }

    /// The same for a strength workout, which needs no GPS.
    func prepare(strength plan: StrengthPlan) async {
        await prepare(Upcoming(strength: plan, units: PhoneLink.shared.units))
    }

    private func prepare(_ plan: WatchPlan) async {
        switch plan {
        case .run(let plan): await prepare(plan: plan, units: PhoneLink.shared.units)
        case .strength(let plan): await prepare(strength: plan)
        }
    }

    /// The iPhone opened the app, and says in a moment which workout it's for. Without one getting ready
    /// the watch could put the app back to sleep before that, so this begins with today's of that kind.
    func prepareForPhone(_ configuration: HKWorkoutConfiguration) async {
        guard phase == .idle else { return }
        let plan = PhoneLink.shared.todaysPlans().first {
            let own = $0.healthConfiguration
            return PhoneLink.shared.isLeft($0) && own.activityType == configuration.activityType
                && own.locationType == configuration.locationType
        }
        if let plan {
            await prepare(plan)
        } else if configuration.activityType == .running {
            // One of the athlete's own, then. It takes this one's place in a moment.
            await prepare(plan: nil, units: PhoneLink.shared.units, on: configuration.locationType == .indoor ? .treadmill : .road)
        } else {
            await prepare(strength: StrengthPlan(
                id: "", date: "", title: String(localized: "Strength"), structure: StrengthStructure(blocks: []), isDone: false
            ))
        }
        // Not when the iPhone was faster and has already said.
        if phase == .ready, upcoming?.planID == plan?.id || upcoming?.planID == "" { isGuess = true }
    }

    /// The iPhone's start screen. Asking twice changes nothing, and a workout going on is left alone.
    func handle(_ command: StartCommand) async -> StartAnswer {
        guard !isRecovering else { return .starting }
        switch command.action {
        case .prepare(let plan):
            if phase == .summary, isSaved { closeSummary() }
            if phase == .ready, upcoming?.planID != plan.id { cancel() }
            isGuess = false
            if phase == .idle {
                await prepare(plan)
                if phase == .idle, let error { return .failed(error) }
            }
        case .start where phase == .ready && upcoming?.planID == command.plan:
            // The iPhone shows the shoes beside its Start button, so pressing that skips them.
            if needsShoe { wear(nil) }
            // And the belt's speeds, which come along.
            if let speeds = command.belts {
                for index in belts.indices {
                    if let speed = speeds[belts[index].row], RunEngine.beltRange.contains(speed) { belts[index].speed = speed }
                }
                while beltToSet != nil { confirmBelt() }
            }
            await start()
            if phase == .idle, let error { return .failed(error) }
        case .cancel where phase == .ready && (isGuess || upcoming?.planID == command.plan): cancel()
        case .wear(let shoe) where phase == .ready && upcoming?.planID == command.plan: wear(shoe)
        case .start, .wear, .cancel, .check: break
        }
        return answer(for: command.plan)
    }

    private func answer(for plan: String) -> StartAnswer {
        switch phase {
        case .idle: .gone
        case .starting: .starting
        case .ready: upcoming?.planID == plan ? .ready(readiness) : .gone
        case .running: (strength?.plan?.id ?? engine.plan?.id) == plan ? .running(liveWorkout(hasStopped ? .stopped : .active)) : .busy
        case .saving, .summary: .busy
        }
    }

    private var readiness: StartAnswer.Readiness {
        let needsGPS = upcoming?.strength == nil && upcoming?.surface != .treadmill
        let location = LocationFeed.shared
        return .init(
            heartRate: readyHeartRate,
            gps: needsGPS ? location.isDenied ? .denied : location.isReady ? .ready : .finding : nil,
            isRouteOff: needsGPS && isRouteOff,
            place: upcoming?.place,
            takesShoe: upcoming?.strength == nil,
            shoe: shoe,
            belts: belts.isEmpty ? nil : belts
        )
    }

    private func prepare(_ upcoming: Upcoming) async {
        guard phase == .idle, !isRecovering else { return }
        phase = .starting
        error = nil
        shoe = nil
        // Not when the shoes only arrive later, with the athlete about to start.
        asksForShoe = upcoming.strength == nil && !PhoneLink.shared.shoes.isEmpty
        do {
            let isIndoor = upcoming.strength != nil || upcoming.surface == .treadmill
            try await requestAuthorization(needsRoute: !isIndoor)
            checkRouteAccess()
            let configuration = HKWorkoutConfiguration()
            configuration.activityType = upcoming.strength.map { ($0.structure.activity ?? .traditional).healthActivity } ?? .running
            configuration.locationType = isIndoor ? .indoor : .outdoor
            let session = try HKWorkoutSession(healthStore: store, configuration: configuration)
            session.delegate = self
            self.session = session
            self.upcoming = upcoming
            session.prepare()
            askForBelts(of: upcoming)
            if isIndoor { LocationFeed.shared.stop() } else { LocationFeed.shared.start(inBackground: true) }
            readyTasks = [Task { [weak self] in await self?.followReadyHeartRate() }, Task { [weak self] in
                // Forgotten, or a press by accident: the sensors would drain the battery.
                try? await Task.sleep(for: .seconds(15 * 60))
                if !Task.isCancelled { self?.cancel() }
            }]
            phase = .ready
        } catch {
            failToStart(error)
        }
    }

    /// Goes back without having recorded anything.
    func cancel() {
        guard phase == .ready else { return }
        endReady()
        close()
        LocationFeed.shared.stop()
        phase = .idle
    }

    /// The workout that's ready, when it can be skipped.
    var skippable: WatchPlan? {
        guard phase == .ready else { return nil }
        let plan = upcoming?.strength.map(WatchPlan.strength) ?? upcoming?.plan.map(WatchPlan.run)
        return plan.flatMap { PhoneLink.shared.canSkip($0) ? $0 : nil }
    }

    /// Goes back to the list, where the Action button gets the one after it ready.
    func skipWorkout() {
        guard let plan = skippable else { return }
        cancel()
        PhoneLink.shared.setSkipped(plan, true)
    }

    private func endReady() {
        readyTasks.forEach { $0.cancel() }
        readyTasks = []
        readyHeartRate = nil
        (belts, beltIndex) = ([], 0)
        upcoming = nil
        isGuess = false
    }

    private func failToStart(_ error: any Error) {
        endReady()
        close()
        strength = nil
        watcher = nil
        looksForTrack = false
        LocationFeed.shared.stop()
        errorTitle = String(localized: "Couldn't Start")
        self.error = error.localizedDescription
        phase = .idle
    }

    /// The workout's own readings only come once it has started.
    private func followReadyHeartRate() async {
        let query = HKAnchoredObjectQueryDescriptor(
            predicates: [.quantitySample(type: Self.heartRate, predicate: HKQuery.predicateForSamples(withStart: .now, end: nil))],
            anchor: nil
        )
        do {
            for try await update in query.results(for: store) {
                guard phase == .ready else { return }
                guard let latest = update.addedSamples.max(by: { $0.endDate < $1.endDate }) else { continue }
                readyHeartRate = latest.quantity.doubleValue(for: Self.perMinute)
            }
        } catch {
            Self.log.error("Couldn't read heart rate before the run: \(error)")
        }
    }

    /// Starts the run that's ready, at this moment. Not before the athlete has said which shoe it's in.
    func start() async {
        guard phase == .ready, !needsShoe, beltToSet == nil, let session, let upcoming else { return }
        let start = Date.now
        let (plan, units, surface, beltSpeeds) = (upcoming.plan, upcoming.units, upcoming.surface, Dictionary(uniqueKeysWithValues: belts.map { ($0.row, $0.speed) }))
        looksForTrack = upcoming.strength == nil && upcoming.looksForTrack
        phase = .starting
        endReady()
        do {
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
            engine = RunEngine(plan: plan, units: units, isTreadmill: isTreadmill, track: track, course: course, nearLine: nearLine, beltSpeeds: beltSpeeds)
            self.watcher = watcher
            strength = upcoming.strength.map { StrengthEngine(plan: $0) }

            attach(session)
            RunJournal.delete()
            newLocations = []
            savedBelt = RunMark()
            beltWrite?.cancel()
            beltWrite = nil
            beltSaveTask?.cancel()
            beltSaveTask = nil
            lastSave = 0
            isPaused = false
            isSaved = false
            notes = []
            hasAddedDetails = false
            isRouteMissing = false
            isRouteKept = false
            (hasStopped, asksToSave, isEnding) = (false, false, false)

            clock = RunClock(start: start)
            session.startActivity(with: start)
            try await builder?.beginCollection(at: start)
            guard phase == .starting, self.session === session,
                  session.state != .stopped, session.state != .ended else { return }
            begin()
            Haptics.play([.begin(strength?.part.kind ?? engine.step.kind)])
        } catch {
            failToStart(error)
        }
    }

    private func requestAuthorization(needsRoute: Bool) async throws {
        var read: Set<HKObjectType> = [
            HKObjectType.workoutType(), Self.heartRate, Self.distance,
            HKQuantityType(.activeEnergyBurned), HKQuantityType(.basalEnergyBurned), HKQuantityType(.stepCount),
            HKQuantityType(.runningSpeed), HKQuantityType(.runningPower), HKQuantityType(.runningStrideLength),
            HKQuantityType(.runningVerticalOscillation), HKQuantityType(.runningGroundContactTime),
        ]
        let isFirstTime = store.authorizationStatus(for: .workoutType()) == .notDetermined
        var toShare: Set<HKSampleType> = [HKObjectType.workoutType(), Self.distance]
        if isFirstTime || needsRoute {
            toShare.insert(HKSeriesType.workoutRoute())
            // Health has one answer per type for the iPhone and watch apps together, the latest. Asking here only to
            // save routes would take away the iPhone app's access to read them, for its maps.
            read.insert(HKSeriesType.workoutRoute())
        }
        try await store.requestAuthorization(toShare: toShare, read: read)
        // Right after the athlete allows it, Health can still say for a moment that it isn't.
        if isFirstTime {
            for _ in 0..<30 where store.authorizationStatus(for: .workoutType()) != .sharingAuthorized {
                try await Task.sleep(for: .milliseconds(100))
            }
        }
        guard store.authorizationStatus(for: .workoutType()) == .sharingAuthorized else {
            throw RunError.notAllowed
        }
    }

    private func checkRouteAccess() {
        isRouteOff = store.authorizationStatus(for: HKSeriesType.workoutRoute()) == .sharingDenied
    }

    /// The athlete may have been in Settings to let Health save routes, which adds the ones kept until then.
    func checkRoutes() async {
        checkRouteAccess()
        guard phase == .idle || phase == .summary else { return }
        await KeptRoutes.addToHealth(store)
        if phase == .summary, isRouteKept { isRouteKept = KeptRoutes.has(forWorkoutAt: clock.start) }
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
        Task { await ActionButton.follow() }
        mirror.reset()
        writeJournal()
        if strength == nil, !engine.isTreadmill {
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
                    self.showOnPhone()
                    try? await Task.sleep(for: .seconds(1))
                    continue
                }
                self.tick()
                self.showOnPhone()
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
            if let journal = await RunJournal.load() {
                if let strength = journal.strength {
                    errorTitle = String(localized: "Workout Interrupted")
                    error = String(localized: "SlopMiles stopped during your last strength workout (\(RunFormat.clock(strength.seconds))). Check the Fitness app to see if it was saved.")
                } else {
                    let distance = RunFormat.distance(journal.engine.now.meters, units: journal.engine.units, long: true)
                    errorTitle = String(localized: "Run Interrupted")
                    error = String(localized: "SlopMiles stopped during your last run (\(RunFormat.clock(journal.engine.now.seconds)), \(distance.value) \(distance.unit)). Check the Fitness app to see if it was saved.")
                }
                // Saved without its route, and stopped before that could be put aside.
                if journal.isRouteMissing == true { await RouteLog.keep(forWorkoutAt: journal.clock.start) }
            }
            RunJournal.delete()
            return
        }
        // It was only ready, so there's no run to carry on with.
        if session.state == .prepared || session.state == .notStarted { return session.end() }
        if let journal = await RunJournal.load() {
            engine = journal.engine
            strength = journal.strength
            clock = journal.clock
            watcher = journal.watcher
            savedBelt = journal.savedBelt
            hasAddedDetails = journal.hasAddedDetails
            isRouteMissing = journal.isRouteMissing ?? false
            looksForTrack = journal.looksForTrack ?? false
            shoe = journal.shoe
        } else {
            let isRun = session.workoutConfiguration.activityType == .running
            engine = RunEngine(
                plan: nil, units: PhoneLink.shared.units, isTreadmill: isRun && session.workoutConfiguration.locationType == .indoor,
                beltSpeeds: ["steady": Self.lastBelt(for: .steady, units: PhoneLink.shared.units)]
            )
            strength = isRun ? nil : StrengthEngine(plan: nil)
            clock = RunClock(start: session.startDate ?? .now)
            if engine.goesByBelt {
                // Health already has the distance until now.
                _ = engine.tick(at: seconds)
                savedBelt = engine.now
            }
        }
        if session.state == .stopped || session.state == .ended {
            // The athlete had ended it, or another app stopped it, and saving was cut off.
            self.session = session
            builder = session.associatedWorkoutBuilder()
            if !hasAddedDetails {
                finishEngine(at: session.endDate ?? .now)
            }
            mirror.finish(liveWorkout(.finished))
            await saveToHealth()
            return
        }
        attach(session)
        setPaused(session.state == .paused, at: .now)
        begin()
    }

    // MARK: Following the run

    private var seconds: Double { clock.seconds(at: .now) }
    /// The workout's time as of the last tick.
    private var engineSeconds: Double { strength?.seconds ?? engine.now.seconds }

    /// The workout's time at a date, for clocks that run between ticks.
    func seconds(at date: Date) -> Double { clock.seconds(at: date) }

    private func tick() {
        guard phase == .running, !clock.isPaused else { return }
        perform { $0.tick(at: $1) } strength: { $0.tick(at: $1) }
        if engineSeconds - lastSave >= 10 { save() }
    }

    /// Changes the engine of the workout going on and lets the athlete feel what came of it. False when
    /// nothing did.
    @discardableResult
    private func perform(
        _ change: (inout RunEngine, Double) -> [RunCue],
        strength changeStrength: (inout StrengthEngine, Double) -> [RunCue] = { _, _ in [] }
    ) -> Bool {
        guard phase == .running else { return false }
        let cues: [RunCue]
        if var strength {
            cues = changeStrength(&strength, seconds)
            self.strength = strength
        } else {
            cues = change(&engine, seconds)
        }
        guard !cues.isEmpty else { return false }
        Haptics.play(cues)
        if cues != [.countdown] { save() }
        return true
    }

    private func save(flushBeltNow: Bool = true) {
        beltSaveTask?.cancel()
        beltSaveTask = nil
        lastSave = engineSeconds
        showOnPhone(hasChanged: true)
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

    /// Every few seconds, and right away when something changed.
    private func showOnPhone(hasChanged: Bool = false) {
        guard phase == .running else { return }
        mirror.update(liveWorkout(hasStopped ? .stopped : .active), session: session, hasChanged: hasChanged, isPaused: clock.isPaused)
    }

    private func liveWorkout(_ state: LiveWorkout.State) -> LiveWorkout {
        LiveWorkout(
            sentAt: .now, clock: clock, state: state,
            activity: strength.map { .strength($0.forMirror()) } ?? .run(engine.forMirror())
        )
    }

    private func writeJournal() {
        RunJournal(
            engine: engine, strength: strength, clock: clock, watcher: watcher, savedBelt: savedBelt,
            hasAddedDetails: hasAddedDetails, isRouteMissing: isRouteMissing, looksForTrack: looksForTrack, shoe: shoe
        ).save()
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
            guard location.horizontalAccuracy <= 20 else { continue }
            if looksForTrack { joinTrack(at: location.point) }
            guard watcher != nil else { continue }
            let crossing = watcher?.add(
                location.point, at: clock.seconds(at: location.timestamp),
                slowest: engine.restsByDistance ? LineWatcher.walking : LineWatcher.running
            )
            let near = watcher?.nearLine
            if engine.nearLine != near { engine.nearLine = near }
            if let crossing { perform { engine, _ in engine.passLine(at: crossing.seconds, line: crossing.line) } }
        }
    }

    /// The warm-up often starts at home and ends at the track. Only right by one of its lines, so
    /// running past on the road doesn't count.
    private func joinTrack(at point: Coordinate) {
        guard let track = TrackStore.shared.track(near: point, within: 50) else { return }
        looksForTrack = false
        watcher = LineWatcher(track: track)
        engine.joinTrack(lane: TrackStore.shared.lane)
        save(flushBeltNow: false)
    }

    private func collect(distance: (meters: Double, date: Date)?, heartRate: Double?) {
        guard phase == .running else { return }
        if let distance, strength == nil { engine.addDistance(total: distance.meters, at: clock.seconds(at: distance.date)) }
        if let heartRate { if strength != nil { strength?.addHeartRate(heartRate) } else { engine.addHeartRate(heartRate) } }
    }

    // MARK: The athlete

    /// The Action button gets today's next workout ready, starts it, and then marks its splits or ends its sets.
    func pressActionButton() async {
        if phase == .idle {
            await prepareNext()
        } else if phase == .summary, isSaved, nextToday != nil {
            // Straight on, as from a race day's warm-up to the race. With nothing left to do the summary stays up.
            closeSummary()
            await prepareNext()
        } else if needsShoe {
            Haptics.playNothingToDo()
        } else if beltToSet != nil {
            confirmBelt()
        } else if phase == .ready {
            await start()
        } else {
            pressSplit()
        }
    }

    private var nextToday: WatchPlan? { PhoneLink.shared.todaysPlans().first(where: PhoneLink.shared.isLeft) }

    /// Today's next run or strength workout, or an easy run when there's none left to do.
    private func prepareNext() async {
        if let plan = nextToday { await prepare(plan) } else { await prepare(plan: nil, units: PhoneLink.shared.units) }
    }

    /// The Action button, a double tap, or the split or next button in Controls. A press never goes unanswered: with
    /// nothing to mark it only buzzes, since pausing by accident would cost more.
    func pressSplit() {
        guard phase == .running, !hasStopped else { return }
        if clock.isPaused {
            togglePause()
        } else if !press() {
            Haptics.playNothingToDo()
        }
    }

    private func press() -> Bool { perform { $0.pressSplit(at: $1) } strength: { $0.pressNext(at: $1) } }

    /// Before the start or any time until the run is saved. Nil is for no shoe.
    func wear(_ shoe: WatchShoe?) {
        guard phase == .ready || phase == .running else { return }
        self.shoe = shoe
        asksForShoe = false
        if phase == .running { writeJournal() }
    }

    func skipStep() {
        guard !hasStopped else { return }
        perform { $0.skipStep(at: $1) } strength: { $0.skipStep(at: $1) }
    }
    /// In a strength workout this also takes back a set that was called done.
    func undoSkip() {
        guard !hasStopped else { return }
        perform { $0.undoSkip(at: $1) } strength: { $0.goBack(at: $1) }
    }

    func addRest() {
        guard phase == .running, !hasStopped else { return }
        if strength != nil { strength?.addRest(30) } else { engine.addRest(30) }
        save(flushBeltNow: false)
    }

    func setOptionalRep(_ isWanted: Bool) {
        guard phase == .running, !hasStopped else { return }
        engine.setOptionalRep(isWanted)
        Haptics.play([.optionalChoice(added: isWanted)])
        save(flushBeltNow: false)
    }

    /// What the athlete last set the belt to for such a step, in meters per second.
    private static func lastBelt(for kind: RunStep.Kind, units: UnitPreference) -> Double {
        UserDefaults.standard.object(forKey: "belt.\(kind.rawValue)") as? Double ?? RunEngine.defaultBelt(for: kind, units: units)
    }

    private static func keepBelt(_ speed: Double, for kind: RunStep.Kind) { UserDefaults.standard.set(speed, forKey: "belt.\(kind.rawValue)") }

    private func askForBelts(of upcoming: Upcoming) {
        beltIndex = 0
        guard upcoming.strength == nil, upcoming.surface == .treadmill else { return belts = [] }
        let steps = RunEngine.stepsWithoutBelt(upcoming.plan, units: upcoming.units)
        beltKinds = Dictionary(uniqueKeysWithValues: steps.map { ($0.row, $0.kind) })
        belts = steps.map {
            BeltChoice(row: $0.row, name: RunFormat.beltName(of: $0, units: upcoming.units), speed: Self.lastBelt(for: $0.kind, units: upcoming.units))
        }
    }

    /// The speed on the screen is right. On to the next one, or to Start.
    func confirmBelt() {
        guard let belt = beltToSet else { return }
        if let kind = beltKinds[belt.row] { Self.keepBelt(belt.speed, for: kind) }
        beltIndex += 1
    }

    /// Goes through them again.
    func changeBelts() {
        if phase == .ready { beltIndex = 0 }
    }

    /// By the crown or on the iPhone, before the run or during it.
    func setBeltSpeed(_ speed: Double) {
        if beltToSet != nil {
            belts[beltIndex].speed = speed
            return
        }
        guard phase == .running, !hasStopped else { return }
        engine.setBeltSpeed(speed)
        if engine.goesByBelt, engine.step.targetSpeed == nil, let speed = engine.beltSpeed { Self.keepBelt(speed, for: engine.step.kind) }
        // Crown turns produce rapid changes: mirror immediately (throttled in PhoneMirror) and
        // debounce the journal disk write so scrolling stays smooth.
        showOnPhone(hasChanged: true)
        beltSaveTask?.cancel()
        beltSaveTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(600))
            guard !Task.isCancelled, let self, self.phase == .running else { return }
            self.save(flushBeltNow: false)
        }
    }

    /// Digital Crown + Side Button, or Action + Side on Ultra: only ever pauses or resumes, as in Apple's
    /// Workout app. An Ultra may report one press twice, as an intent and as a workout event.
    func pressSideButtons() {
        guard -lastSidePress.timeIntervalSinceNow > 0.7 else { return }
        lastSidePress = .now
        togglePause()
    }

    /// A button on the iPhone. Answers with the run as it is after it, or nil when it isn't going on.
    func handle(_ command: LiveCommand) async -> LiveWorkout? {
        guard phase == .running, command.workout == clock.start else { return nil }
        tick()
        // The run may just have moved on to a step the athlete didn't mean.
        if !hasStopped, !command.action.isAboutStep || command.step == strength?.index ?? engine.index {
            switch command.action {
            case .pause: await setPausedAndWait(true)
            case .resume: await setPausedAndWait(false)
            case .skipStep: skipStep()
            case .undoSkip: undoSkip()
            case .startNext: if strength?.endsByButton ?? engine.endsByButton, !clock.isPaused { pressSplit() }
            case .addRest: addRest()
            case .setOptionalRep(let isWanted): if engine.offer != nil { setOptionalRep(isWanted) }
            case .setBeltSpeed(let speed): if strength == nil { setBeltSpeed(speed) }
            }
        }
        return phase == .running ? liveWorkout(hasStopped ? .stopped : .active) : nil
    }

    /// HealthKit says a moment later that it did.
    private func setPausedAndWait(_ paused: Bool) async {
        guard phase == .running, !hasStopped else { return }
        if paused { session?.pause() } else { session?.resume() }
        #if DEBUG
        if session == nil { setPaused(paused, at: .now) }
        #endif
        for _ in 0..<20 where clock.isPaused != paused { try? await Task.sleep(for: .milliseconds(100)) }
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
        if phase == .ready { return cancel() }
        if phase == .starting {
            endReady()
            close()
            strength = nil
            watcher = nil
            looksForTrack = false
            LocationFeed.shared.stop()
            phase = .idle
            return
        }
        guard phase == .running, !isEnding, !hasStopped else { return }
        setPaused(true, at: date)
        LocationFeed.shared.stop()
        hasStopped = true
        asksToSave = true
        showOnPhone(hasChanged: true)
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

    private func finishEngine(at date: Date) {
        let seconds = clock.seconds(at: date)
        if strength != nil { strength?.finish(at: seconds) } else { engine.finish(at: seconds) }
    }

    func end() async {
        guard phase == .running else { return }
        let end = Date.now
        finishEngine(at: end)
        save(flushBeltNow: false)
        ticker?.cancel()
        LocationFeed.shared.stop()
        phase = .saving
        mirror.finish(liveWorkout(.finished))
        await stopSession(at: end)
        await saveToHealth()
    }

    /// Tries again when Health wouldn't take the run.
    func saveToHealth() async {
        phase = .saving
        error = nil
        do {
            let end = session?.endDate ?? max(clock.date(at: engineSeconds), .now)
            try await writeWorkout(end: end)
            isSaved = true
            if let strength {
                if strength.countsAsDone, let plan = strength.plan { PhoneLink.shared.markDone(.strength(plan)) }
            } else if engine.countsAsDone, let plan = engine.plan {
                PhoneLink.shared.markDone(.run(plan), others: plan.idsDone)
            }
            close()
            if isRouteMissing {
                await RouteLog.keep(forWorkoutAt: clock.start)
                isRouteKept = KeptRoutes.has(forWorkoutAt: clock.start)
            }
            RunJournal.delete()
        } catch {
            self.error = error.localizedDescription
        }
        phase = .summary
        // Health may have been allowed to save it since.
        if isRouteKept { await checkRoutes() }
    }

    /// For what the athlete is about to say. Nil when there's nothing to keep a note with: the workout wasn't saved,
    /// or it's strength on no plan.
    var emptyNote: WatchNote? {
        guard phase == .summary, isSaved else { return nil }
        let plan = if let strength { strength.plan.map(WatchPlan.strength) } else { engine.plan.map(WatchPlan.run) }
        let workoutID = plan?.skipTarget?.workoutID
        guard strength == nil || workoutID != nil else { return nil }
        return WatchNote(text: "", workoutStart: clock.start, isStrength: strength != nil, workoutID: workoutID)
    }

    /// Goes with the workout it was begun for, even when the next one is ready by now.
    func add(_ note: WatchNote) {
        PhoneLink.shared.send(note)
        if phase == .summary, note.workoutStart == clock.start { notes.append(note.text) }
    }

    func discard() async {
        guard phase == .running else { return }
        beltSaveTask?.cancel()
        beltSaveTask = nil
        ticker?.cancel()
        LocationFeed.shared.stop()
        mirror.finish(liveWorkout(.discarded))
        await stopSession(at: .now)
        builder?.discardWorkout()
        close()
        RunJournal.delete()
        phase = .idle
    }

    func closeSummary() {
        error = nil
        if !isSaved { builder?.discardWorkout() }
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

    private func isCurrent(_ id: ObjectIdentifier) -> Bool { session.map { ObjectIdentifier($0) == id } ?? false }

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

        var metadata: [String: Any] = [HKMetadataKeyIndoorWorkout: strength != nil || engine.isTreadmill]
        let title = if let strength { strength.plan?.title } else { engine.plan?.title }
        if let title { metadata[HKMetadataKeyWorkoutBrandName] = title }
        if strength == nil, let shoe { metadata[WatchShoe.healthKey] = shoe.id }
        try? await builder.addMetadata(metadata)
        // Each by itself, so the rest is kept if Health won't take one.
        let template = (strength.map { $0.plan?.template } ?? engine.plan?.template)?.healthValue
        let doneSteps = strength.map(\.doneSteps) ?? engine.doneSteps
        for (key, value) in [(WorkoutTemplate.healthKey, template), (DoneSteps.healthKey, doneSteps)] {
            guard let value else { continue }
            do { try await builder.addMetadata([key: value]) } catch {
                Self.log.error("Couldn't add \(key): \(error)")
            }
        }

        // Each step on its own, so the coach can compare it with the plan. They're added now, when
        // the athlete's corrections are all in.
        if strength?.plan != nil || engine.plan?.structure != nil {
            let steps = strength.map { $0.results.map { ($0.start, $0.end) } }
                ?? engine.results.map { ($0.start.seconds, $0.end.seconds) }
            for (index, step) in steps.enumerated() {
                // The last one goes on to the end of the workout, past a pause just before it. Apple's
                // Fitness app shows time after the last step as one more interval, called "Open".
                let isLast = index == steps.count - 1
                let (from, to) = (clock.date(at: step.0), isLast ? end : min(end, clock.date(at: step.1)))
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

        let route = (await RouteLog.load()).filter { $0.timestamp <= end }
        guard !route.isEmpty else { return }
        // It can be allowed later, so what Health won't take now isn't lost.
        isRouteMissing = true
        guard store.authorizationStatus(for: HKSeriesType.workoutRoute()) == .sharingAuthorized,
              let series = builder.seriesBuilder(for: .workoutRoute()) as? HKWorkoutRouteBuilder else { return }
        do {
            try await series.insert(route)
            isRouteMissing = false
        } catch {
            Self.log.error("Couldn't add the route: \(error)")
        }
    }

    #if DEBUG
    /// Shows a workout that's ready to start, for screenshots.
    func showReady(_ plan: RunPlan?, strength: StrengthPlan? = nil, heartRate: Double?, asksForShoe: Bool = false, on surface: Surface? = nil) {
        let upcoming = Upcoming(plan: plan, strength: strength, units: .mi, chosen: surface)
        self.upcoming = upcoming
        askForBelts(of: upcoming)
        readyHeartRate = heartRate
        self.asksForShoe = asksForShoe
        phase = .ready
    }

    /// Shows a strength workout without recording one, for screenshots.
    func show(_ strength: StrengthEngine, phase: Phase = .running) {
        self.strength = strength
        show(engine, phase: phase)
    }

    /// Shows a run without recording one, for screenshots.
    func show(_ engine: RunEngine, phase: Phase = .running, isSaved: Bool = true, hasStopped: Bool = false) {
        self.engine = engine
        self.phase = phase
        self.isSaved = isSaved
        clock = RunClock(start: Date.now.addingTimeInterval(-engineSeconds))
        if hasStopped { recordingStopped(at: .now) }
        // On the iPhone too, once the two are connected.
        Task {
            try? await Task.sleep(for: .seconds(2))
            if phase == .running { showOnPhone(hasChanged: true) } else { mirror.finish(liveWorkout(.finished)) }
        }
    }
    #endif
}

enum RunError: LocalizedError {
    case notAllowed

    var errorDescription: String? {
        String(localized: "SlopMiles can't save workouts. On this watch, open Settings → Health → Apps → SlopMiles and turn everything on.")
    }
}

extension RunSession: HKWorkoutSessionDelegate {
    nonisolated func workoutSession(
        _ session: HKWorkoutSession, didChangeTo state: HKWorkoutSessionState, from _: HKWorkoutSessionState, date: Date
    ) {
        let id = ObjectIdentifier(session)
        Task { @MainActor in
            // A run that was called off still says that it ended, maybe after the next one is ready.
            guard self.isCurrent(id) else { return }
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

    nonisolated func workoutSession(_ session: HKWorkoutSession, didFailWithError error: any Error) {
        Self.log.error("The recording failed: \(error)")
        let id = ObjectIdentifier(session)
        Task { @MainActor in
            guard self.isCurrent(id) else { return }
            if self.phase == .ready || self.phase == .starting { self.failToStart(error) } else { self.recordingStopped(at: .now) }
        }
    }

    nonisolated func workoutSession(_: HKWorkoutSession, didGenerate event: HKWorkoutEvent) {
        // The side button and crown pressed together.
        guard event.type == .pauseOrResumeRequest else { return }
        Task { @MainActor in self.pressSideButtons() }
    }
}

extension RunSession: HKLiveWorkoutBuilderDelegate {
    nonisolated func workoutBuilder(_ builder: HKLiveWorkoutBuilder, didCollectDataOf types: Set<HKSampleType>) {
        let id = ObjectIdentifier(builder)
        var distance: (meters: Double, date: Date)?
        var heartRate: Double?
        if types.contains(Self.distance),
           let statistics = builder.statistics(for: Self.distance),
           let meters = statistics.sumQuantity()?.doubleValue(for: .meter()) {
            distance = (meters, statistics.mostRecentQuantityDateInterval()?.end ?? statistics.endDate)
        }
        if types.contains(Self.heartRate) {
            heartRate = builder.statistics(for: Self.heartRate)?
                .mostRecentQuantity()?.doubleValue(for: Self.perMinute)
        }
        Task { @MainActor [distance, heartRate] in
            guard self.builder.map({ ObjectIdentifier($0) == id }) == true else { return }
            self.collect(distance: distance, heartRate: heartRate)
        }
    }

    nonisolated func workoutBuilderDidCollectEvent(_: HKLiveWorkoutBuilder) {}
}
