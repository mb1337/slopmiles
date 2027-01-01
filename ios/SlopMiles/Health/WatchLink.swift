import Foundation
import ImageIO
import Observation
import OSLog
import UniformTypeIdentifiers
import WatchConnectivity

/// Hands the plan's upcoming runs and strength workouts to the SlopMiles app on Apple Watch, which
/// keeps them, so a workout needs neither the phone nor the server.
@Observable
final class WatchLink: NSObject {
    /// What the athlete's watch has of the plan, for Settings.
    enum Status: Equatable {
        case noWatch, notInstalled
        /// Installed, and the latest plan hasn't been handed over.
        case waiting
        case sent(workouts: Int)
    }

    static let shared = WatchLink()
    /// Whether this device can have a watch at all, which an iPad can't.
    static var isSupported: Bool { WCSession.isSupported() }
    nonisolated static let contextKey = "runs"
    /// How far ahead the watch knows about.
    nonisolated static let daysAhead = 13

    private nonisolated static let log = Logger(subsystem: "app.slopmiles.ios", category: "watch")

    private(set) var status = Status.noWatch

    /// What was skipped on the watch and isn't in the plan yet, oldest first. Kept, since the watch may start the
    /// app in the background, or the server be away.
    @ObservationIgnored var pendingSkips: [WatchSkip] = UserDefaults.standard.data(forKey: "watchSkips")
        .flatMap { try? JSONDecoder().decode([WatchSkip].self, from: $0) } ?? [] {
        didSet { UserDefaults.standard.set(try? JSONEncoder().encode(pendingSkips), forKey: "watchSkips") }
    }
    @ObservationIgnored var onSkip: (() -> Void)?

    /// What was said about workouts on the watch and isn't with them yet, oldest first. Kept like the skips, and
    /// because a note often gets here before its run does.
    @ObservationIgnored var pendingNotes: [WatchNote] = UserDefaults.standard.data(forKey: "watchNotes")
        .flatMap { try? JSONDecoder().decode([WatchNote].self, from: $0) } ?? [] {
        didSet { UserDefaults.standard.set(try? JSONEncoder().encode(pendingNotes), forKey: "watchNotes") }
    }
    @ObservationIgnored var onNote: (() -> Void)?

    private var latest: RunPlanBook?
    @ObservationIgnored private var sent: RunPlanBook?
    /// Gets a shoe's photo from the server.
    @ObservationIgnored private var loadPhoto: ((WatchShoe) async -> Data?)?
    /// Handed over since the watch last said which it has, so a photo doesn't go twice before it says so again.
    @ObservationIgnored private var sentPhotos: Set<String> = []
    @ObservationIgnored private var photoDelivery: Task<Void, Never>?

    /// Replaces what the watch has. It gets there when the two next talk, even with neither app open.
    func send(_ book: RunPlanBook, loadPhoto: ((WatchShoe) async -> Data?)? = nil) {
        latest = book
        self.loadPhoto = loadPhoto
        guard WCSession.isSupported() else { return }
        activate()
        deliver()
    }

    /// At every launch, since the watch may have started the app to show a workout.
    func activate() {
        guard WCSession.isSupported(), WCSession.default.delegate == nil else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// The day's workout or its strength, as the watch app would run it. Nil when there's no watch with the
    /// app, or no steps to follow.
    func plan(for workout: PlannedWorkout, isStrength: Bool) -> WatchPlan? {
        switch status {
        case .noWatch, .notInstalled: return nil
        case .waiting, .sent: break
        }
        if isStrength {
            let id = StrengthPlan.id(for: workout.id)
            return latest?.strength?.first { $0.id == id }.map(WatchPlan.strength)
        }
        guard let plan = latest?.plans.first(where: { $0.id == workout.id }) else { return nil }
        guard plan.racePart != nil, let units = latest?.units else { return .run(plan) }
        return Self.nextRacePart(of: workout, units: units).map(WatchPlan.run)
    }

    /// Asks the watch to do something with the workout going on. Returns the workout after it.
    func send(_ command: LiveCommand) async throws -> LiveWorkout? {
        LiveWorkout(encoded: try await ask(command.encoded()))
    }

    /// Asks about a workout that's yet to start. Nil when the watch app is too old to know how.
    func send(_ command: StartCommand) async throws -> StartAnswer? {
        StartAnswer(encoded: try await ask(command.encoded()))
    }

    private func ask(_ data: Data) async throws -> Data {
        // `@Sendable`, since these are called on a background queue.
        try await withCheckedThrowingContinuation { continuation in
            WCSession.default.sendMessageData(
                data, replyHandler: { @Sendable in continuation.resume(returning: $0) },
                errorHandler: { @Sendable in continuation.resume(throwing: $0) }
            )
        }
    }

    /// The photos the watch doesn't have, one after the other.
    private func deliverPhotos() {
        let session = WCSession.default
        guard photoDelivery == nil, let loadPhoto, session.activationState == .activated,
              session.isPaired, session.isWatchAppInstalled else { return }
        let onWatch = Set(session.receivedApplicationContext[ShoePhotos.contextKey] as? [String] ?? [])
        let underway = Set(session.outstandingFileTransfers.compactMap { $0.file.metadata?[ShoePhotos.nameKey] as? String })
        let missing = (latest?.shoes ?? []).filter { shoe in
            shoe.photo.map { !onWatch.contains($0) && !underway.contains($0) && !sentPhotos.contains($0) } ?? false
        }
        guard !missing.isEmpty else { return }
        let photos = latest?.shoes?.map(\.photo)
        photoDelivery = Task {
            for shoe in missing {
                guard let name = shoe.photo, let original = await loadPhoto(shoe), let data = await Self.watchPhoto(original),
                      // The athlete may have changed the shoes, or signed out, in the meantime.
                      latest?.shoes?.contains(where: { $0.photo == name }) == true else { continue }
                let file = URL.temporaryDirectory.appending(path: name)
                guard (try? data.write(to: file, options: .atomic)) != nil else { continue }
                sentPhotos.insert(name)
                session.transferFile(file, metadata: [ShoePhotos.nameKey: name])
            }
            photoDelivery = nil
            // A shoe got a photo while these went out.
            if latest?.shoes?.map(\.photo) != photos { deliverPhotos() }
        }
    }

    /// The photo at the watch screen's size: quick to send, and in a format every watch reads. Nil when it's
    /// not an image.
    @concurrent nonisolated static func watchPhoto(_ original: Data) async -> Data? {
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 420,
        ] as [CFString: Any] as CFDictionary
        guard let source = CGImageSourceCreateWithData(original as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        // PNG only for one with a cut-out background.
        let isOpaque = [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            data, (isOpaque ? UTType.jpeg : .png).identifier as CFString, 1, nil
        ) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    /// Waits until the photos are handed over, for background launches that end soon after.
    func finishPhotos() async { await photoDelivery?.value }

    private func deliver() {
        let session = WCSession.default
        defer {
            updateStatus()
            deliverPhotos()
        }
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
            else if let sent, sent == latest { .sent(workouts: sent.workouts.count { !$0.isDone }) }
            else { .waiting }
    }

    /// The runs and structured strength workouts from today on, with today's even when they're done, and
    /// the saved tracks, the shoes and the theme.
    nonisolated static func book(
        weeks: [TrainingWeek], today: String, units: UnitPreference, defaultTimes: [String: String]?, courses: [MeasuredCourse]?,
        shoes: [WatchShoe]?, accent: UInt32, theme: ThemeColorID, saved: [WatchPlan] = []
    ) -> RunPlanBook {
        let last = TrainingWeekBuilder.addDays(today, daysAhead)
        let workouts = weeks.flatMap(\.days)
            .filter { $0.date >= today && $0.date <= last }
            .sorted { $0.date < $1.date }
            .flatMap(\.workoutsInOrder)
        let plans = workouts
            .filter(\.workoutType.isRun)
            .flatMap { runPlans(for: $0, units: units, defaultTimes: defaultTimes) }
        return RunPlanBook(
            units: units, plans: plans, strength: workouts.compactMap(strengthPlan), tracks: courses?.compactMap(\.savedTrack),
            shoes: shoes, accent: accent, theme: theme, saved: saved
        )
    }

    /// The planned run, or a race day's warm-up, race and cooldown.
    nonisolated static func runPlans(
        for workout: PlannedWorkout, units: UnitPreference, defaultTimes: [String: String]? = nil
    ) -> [RunPlan] {
        let plan = RunPlan(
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
            structure: workout.structure?.withoutDescriptions,
            isDone: workout.completed == true
        )
        var whole = plan
        whole.isSkipped = workout.isSkipped(.main)
        guard workout.workoutType == .race else { return [whole] }
        var parts = whole.raceParts(units: units)
        for index in parts.indices {
            let isPartSkipped = switch parts[index].racePart {
            case .warmup: workout.isSkipped(.warmup)
            case .cooldown: workout.isSkipped(.cooldown)
            case .race, nil: false
            }
            // Without the race there's nothing to warm up for.
            parts[index].isSkipped = workout.isSkipped(.main) || isPartSkipped
        }
        // The warm-up alone completes the day, and runs don't say which part they were. So the parts are only
        // done here once all of the day is. Until then the watch knows which ones it has saved.
        if parts.count > 1, !isRaceDayOver(workout, parts: parts.count { $0.isSkipped != true }) {
            for index in parts.indices { parts[index].isDone = false }
        }
        return parts
    }

    /// Checked off by hand, recorded in as many runs as it has parts, or all in one.
    private nonisolated static func isRaceDayOver(_ workout: PlannedWorkout, parts: Int) -> Bool {
        guard workout.completed == true else { return false }
        let runs = workout.sessionRuns
        return runs.isEmpty || runs.count >= parts
            || (runs.count == 1 && runs[0].movingTimeSeconds >= workout.targetDurationMinutes * 60 * 0.9)
    }

    /// The part of a race day to start next, going by how many runs were recorded and what was skipped. Nil when it isn't recorded in
    /// parts, or they're all done.
    nonisolated static func nextRacePart(of workout: PlannedWorkout, units: UnitPreference) -> RunPlan? {
        let all = runPlans(for: workout, units: units)
        let parts = all.filter { $0.isSkipped != true }
        let next = workout.sessionRuns.count
        guard all.count > 1, parts.indices.contains(next), !parts[next].isDone else { return nil }
        return parts[next]
    }

    /// The shoes in the rotation, called what Siri calls them.
    nonisolated static func shoes(_ shoes: [Shoe], naming: ShoeNaming) -> [WatchShoe] {
        shoes.filter { !$0.retired }.map { shoe in
            WatchShoe(
                id: shoe.id, name: naming.title(of: shoe), meters: shoe.totalDistanceMeters,
                accent: shoe.accentHex.map { ShoeAccent.shades(of: $0).dark },
                photo: shoe.hasImage ? String(shoe.imageCacheKey.map { $0.isASCII && ($0.isLetter || $0.isNumber) ? $0 : "-" }) : nil
            )
        }
    }

    /// The strength day, or the strength added to a run or rest day. Nil without steps to follow.
    private nonisolated static func strengthPlan(for workout: PlannedWorkout) -> StrengthPlan? {
        let isWholeDay = workout.workoutType == .strength
        guard isWholeDay || workout.hasSeparateStrength, let structure = workout.strengthStructure else { return nil }
        return StrengthPlan(
            id: StrengthPlan.id(for: workout.id),
            date: workout.date,
            title: structure.title?.nonEmpty ?? (isWholeDay ? workout.title : String(localized: "Strength")),
            minutes: isWholeDay && workout.targetDurationMinutes > 0 ? workout.targetDurationMinutes : nil,
            structure: structure,
            isDone: (isWholeDay ? workout.completed : workout.strengthCompleted) == true,
            isSkipped: workout.isSkipped(isWholeDay ? .main : .strength)
        )
    }
}

extension WatchLink: WCSessionDelegate {
    nonisolated func session(_: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: (any Error)?) {
        Task { @MainActor in self.deliver() }
    }

    /// The workout going on, every few seconds.
    nonisolated func session(_: WCSession, didReceiveMessageData data: Data) { receive(data) }

    /// Its end, when the watch couldn't reach the iPhone at the time.
    nonisolated func session(_: WCSession, didReceiveUserInfo info: [String: Any] = [:]) {
        if let data = info[LiveWorkout.key] as? Data { receive(data) }
        if let skip = (info[WatchSkip.key] as? Data).flatMap({ try? JSONDecoder().decode(WatchSkip.self, from: $0) }) {
            Task { @MainActor in
                self.pendingSkips.append(skip)
                self.onSkip?()
            }
        }
        if var note = (info[WatchNote.key] as? Data).flatMap({ try? JSONDecoder().decode(WatchNote.self, from: $0) }) {
            note.receivedAt = .now
            Task { @MainActor [note] in
                self.pendingNotes.append(note)
                self.onNote?()
            }
        }
    }

    /// Which photos the watch has. One that went out and isn't among them was lost, as when the watch app
    /// was too old to keep it.
    nonisolated func session(_: WCSession, didReceiveApplicationContext _: [String: Any]) {
        Task { @MainActor in
            self.sentPhotos = []
            self.deliverPhotos()
        }
    }

    nonisolated func session(_: WCSession, didFinish transfer: WCSessionFileTransfer, error: (any Error)?) {
        let (file, name) = (transfer.file.fileURL, transfer.file.metadata?[ShoePhotos.nameKey] as? String)
        try? FileManager.default.removeItem(at: file)
        // Tried again with the next change.
        guard let error, let name else { return }
        Self.log.error("Couldn't send a shoe's photo: \(error)")
        Task { @MainActor in self.sentPhotos.remove(name) }
    }

    private nonisolated func receive(_ data: Data) {
        guard let workout = LiveWorkout(encoded: data) else { return }
        Task { @MainActor in LiveWorkoutStore.shared.receive(workout) }
    }

    nonisolated func sessionDidBecomeInactive(_: WCSession) {}

    /// The athlete switched to another watch, which has nothing yet.
    nonisolated func sessionDidDeactivate(_: WCSession) {
        Task { @MainActor in
            (self.sent, self.sentPhotos) = (nil, [])
            WCSession.default.activate()
        }
    }

    /// The watch app was installed or removed.
    nonisolated func sessionWatchStateDidChange(_: WCSession) {
        Task { @MainActor in
            (self.sent, self.sentPhotos) = (nil, [])
            self.deliver()
        }
    }
}

nonisolated extension WatchNote {
    enum Place: Equatable {
        case run(id: String)
        /// The planned workout's notes.
        case workout(id: String)
        /// Its run may still come in.
        case later
        case nowhere
    }

    /// Where it belongs, going by the runs that are in so far.
    func place(in runs: [SyncedRun], dataSource: String?, now: Date = .now) -> Place {
        if !isStrength, let run = runs.first(where: isAbout) { return .run(id: run.id) }
        let waited = now.timeIntervalSince(receivedAt ?? now)
        if waited > 30 * 86400 { return .nowhere }
        // Without Apple Health the watch's run never comes in. With it, it may be turned off for now.
        let expectsRun = !isStrength && dataSource ?? "apple_health" == "apple_health" && waited < 3 * 86400
        guard !expectsRun, let workoutID else { return .later }
        return .workout(id: workoutID)
    }

    private func isAbout(_ run: SyncedRun) -> Bool {
        // Runs start on a whole second.
        run.source == "apple_health" && DateFormatting.parseTimestamp(run.startDate)
            .map { abs($0.timeIntervalSince(workoutStart)) < 2 } == true
    }
}
