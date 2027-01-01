import HealthKit
import Observation
import OSLog

/// Starts a planned workout on Apple Watch from the iPhone: opens the watch app, has it get ready, and
/// starts it when the athlete says so. The watch records it, so once it goes `LiveWorkoutStore` takes over.
@Observable
final class WatchStarter {
    static let shared = WatchStarter()

    enum Phase: Equatable {
        /// Nothing heard from the watch yet.
        case opening
        /// The watch is setting up, or asks the athlete for Health access.
        case settingUp
        case ready
        case failed(Failure)
    }

    enum Failure: Equatable {
        case unreachable, busy, outdated
        /// The watch's own words.
        case watch(String)
    }

    /// The workout being started. Nil when there's none.
    private(set) var plan: WatchPlan?
    private(set) var phase = Phase.opening
    private(set) var readiness = StartAnswer.Readiness()
    /// Start was pressed, and the watch hasn't answered.
    private(set) var isStarting = false
    /// The watch didn't get the last press of Start.
    private(set) var hasMissedStart = false
    /// The shoe just picked is on its way to the watch.
    private(set) var isSendingShoe = false
    /// The watch didn't get it.
    private(set) var hasMissedShoe = false
    /// The belt speeds changed here, by row. They go to the watch with Start.
    private var beltSpeeds: [String: Double] = [:]
    private(set) var lastHeard = Date.distantPast

    @ObservationIgnored private var following: Task<Void, Never>?
    @ObservationIgnored private var launch: Task<Void, Never>?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored private var callingOff: Task<Void, Never>?

    @ObservationIgnored private let openWatchApp: (WatchPlan) async throws -> Void
    @ObservationIgnored private let send: (StartCommand) async throws -> StartAnswer?
    @ObservationIgnored private let showLive: (LiveWorkout) -> Void
    @ObservationIgnored private let interval: Duration
    @ObservationIgnored private let patience: Duration

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "start")

    init(
        openWatchApp: @escaping (WatchPlan) async throws -> Void = {
            try await HKHealthStore().startWatchApp(toHandle: $0.healthConfiguration)
        },
        send: @escaping (StartCommand) async throws -> StartAnswer? = { try await WatchLink.shared.send($0) },
        showLive: @escaping (LiveWorkout) -> Void = { LiveWorkoutStore.shared.receive($0) },
        interval: Duration = .seconds(1),
        patience: Duration = .seconds(30)
    ) {
        (self.openWatchApp, self.send, self.showLive) = (openWatchApp, send, showLive)
        (self.interval, self.patience) = (interval, patience)
    }

    /// The watch went silent after it was ready.
    func isLost(at date: Date) -> Bool {
        (phase == .ready || phase == .settingUp) && date.timeIntervalSince(lastHeard) > 10
    }

    /// Opens the watch app and gets the workout ready there. Nothing is recorded yet.
    func open(_ plan: WatchPlan) {
        callingOff?.cancel()
        stop()
        self.plan = plan
        launch = Task {
            // The watch app may be open already, so a failure here doesn't have to matter.
            do { try await openWatchApp(plan) } catch { Self.log.error("Couldn't open the watch app: \(error)") }
        }
        following = Task { await follow(plan) }
        timeout = Task {
            try? await Task.sleep(for: patience)
            if !Task.isCancelled, phase == .opening { fail(.unreachable) }
        }
    }

    func retry() { if let plan { open(plan) } }

    /// Starts recording. Everything the athlete sees next comes from the watch.
    func start() async {
        guard let plan, phase == .ready, !isStarting else { return }
        (isStarting, hasMissedStart) = (true, false)
        do {
            let belts = Dictionary(belts.map { ($0.row, $0.speed) }) { $1 }
            let answer = try await send(StartCommand(plan: plan.id, action: .start, belts: belts.isEmpty ? nil : belts))
            guard self.plan == plan else { return }
            take(answer)
        } catch {
            guard self.plan == plan else { return }
            hasMissedStart = true
        }
        isStarting = false
    }

    /// What the plan doesn't say to set the belt to, with the speeds as they are on the screen.
    var belts: [BeltChoice] {
        (readiness.belts ?? []).map { BeltChoice(row: $0.row, name: $0.name, speed: beltSpeeds[$0.row] ?? $0.speed) }
    }

    func setBelt(_ belt: BeltChoice, to speed: Double) { beltSpeeds[belt.row] = speed }

    /// Tells the watch which shoe the run is in, or that it's none. Shown right away.
    func wear(_ shoe: WatchShoe?) async {
        guard let plan, phase == .ready, !isSendingShoe else { return }
        let previous = readiness.shoe
        (isSendingShoe, hasMissedShoe) = (true, false)
        readiness.shoe = shoe
        defer { isSendingShoe = false }
        do {
            let answer = try await send(StartCommand(plan: plan.id, action: .wear(shoe)))
            guard self.plan == plan else { return }
            take(answer)
        } catch {
            guard self.plan == plan else { return }
            readiness.shoe = previous
            hasMissedShoe = true
        }
    }

    /// Calls it off here and on the watch, which may only be opening now.
    func cancel() {
        guard let plan else { return }
        let launch = launch
        close()
        callingOff = Task {
            await launch?.value
            for _ in 0..<20 {
                guard !Task.isCancelled else { return }
                switch try? await send(StartCommand(plan: plan.id, action: .cancel)) {
                case nil, .starting: try? await Task.sleep(for: interval)
                default: return
                }
            }
        }
    }

    /// Done with it: the workout is going, or the watch went back.
    func close() {
        stop()
        plan = nil
    }

    private func stop() {
        following?.cancel()
        timeout?.cancel()
        (following, timeout, launch) = (nil, nil, nil)
        (phase, readiness, lastHeard) = (.opening, .init(), .distantPast)
        (isStarting, hasMissedStart, hasMissedShoe) = (false, false, false)
        beltSpeeds = [:]
    }

    private func fail(_ failure: Failure) {
        following?.cancel()
        timeout?.cancel()
        isStarting = false
        phase = .failed(failure)
    }

    private func follow(_ plan: WatchPlan) async {
        while !Task.isCancelled {
            // Asked again until the watch is ready. After that it may have been called off there, which
            // asking again would undo.
            let command = StartCommand(plan: plan.id, action: phase == .ready ? .check : .prepare(plan))
            do {
                let answer = try await send(command)
                guard !Task.isCancelled else { return }
                take(answer)
            } catch {
                Self.log.debug("The watch didn't answer: \(error)")
            }
            try? await Task.sleep(for: interval)
        }
    }

    private func take(_ answer: StartAnswer?) {
        lastHeard = .now
        switch answer {
        case .starting: if phase == .opening { phase = .settingUp }
        case .ready(let readiness): (phase, self.readiness) = (.ready, readiness)
        case .running(let workout):
            close()
            showLive(workout)
        case .busy: fail(.busy)
        case .gone: if phase == .ready { close() }
        case .failed(let reason): fail(.watch(reason))
        case nil: fail(.outdated)
        }
    }
}
