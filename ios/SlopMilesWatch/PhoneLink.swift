import Foundation
import Observation
import WatchConnectivity

/// The workouts, tracks and shoes the iPhone sent, kept on the watch.
@Observable
final class PhoneLink: NSObject {
    static let shared = PhoneLink()

    private(set) var book: RunPlanBook? {
        didSet { cachedWorkouts = book?.workouts ?? [] }
    }
    /// Sorted once whenever `book` changes instead of rebuilding on every `StartView` render. Observed, since
    /// it's all that some views read.
    private var cachedWorkouts: [WatchPlan] = []
    var units: UnitPreference {
        book?.units ?? (Locale.current.measurementSystem == .metric ? .km : .mi)
    }

    var shoes: [WatchShoe] { book?.shoes ?? [] }

    /// Workouts saved on this watch, which the iPhone only hears of later.
    private var done = Set(UserDefaults.standard.stringArray(forKey: "done") ?? []) {
        didSet { UserDefaults.standard.set(Array(done), forKey: "done") }
    }

    /// The names of the shoe photos that have arrived.
    private(set) var photos: Set<String> = []

    @ObservationIgnored private let file = URL.documentsDirectory.appending(path: "plans.json")
    private nonisolated static let photoFolder = URL.documentsDirectory.appending(path: "shoes")
    /// Made anew each time: a calendar keeps the time zone it was made in, and the athlete may travel.
    private nonisolated static var gregorian: Calendar { Calendar(identifier: .gregorian) }
    @ObservationIgnored private var persistTask: Task<Void, Never>?

    override init() {
        super.init()
        let loaded = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(RunPlanBook.self, from: $0) }
        book = loaded
        cachedWorkouts = loaded?.workouts ?? []
        findPhotos()
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    /// Skipped or planned again on this watch, by plan, until the iPhone's plan says the same.
    private var skips = UserDefaults.standard.dictionary(forKey: "skips") as? [String: Bool] ?? [:] {
        didSet { UserDefaults.standard.set(skips, forKey: "skips") }
    }

    func isDone(_ plan: WatchPlan) -> Bool { (plan.isDone || done.contains(plan.id)) && !isSkipped(plan) }
    /// Neither done nor skipped.
    func isLeft(_ plan: WatchPlan) -> Bool { !isDone(plan) && !isSkipped(plan) }

    func isSkipped(_ plan: WatchPlan) -> Bool {
        // Without the race there's nothing to warm up for.
        if let race = race(around: plan), isSkipped(race) { return !done.contains(plan.id) }
        return skips[plan.id] ?? plan.isSkipped
    }

    func canSkip(_ plan: WatchPlan) -> Bool {
        plan.skipTarget != nil && isLeft(plan) && cachedWorkouts.contains { $0.id == plan.id }
    }

    func setSkipped(_ plan: WatchPlan, _ isSkipped: Bool) {
        // Skipped along with its race, it's planned again along with it.
        if !isSkipped, let race = race(around: plan), self.isSkipped(race) { return setSkipped(race, false) }
        guard let target = plan.skipTarget else { return }
        skips[plan.id] = isSkipped
        let skip = WatchSkip(workoutID: target.workoutID, part: target.part, isSkipped: isSkipped)
        // Gets there when the two next talk, in order.
        guard WCSession.isSupported(), let data = try? JSONEncoder().encode(skip) else { return }
        WCSession.default.transferUserInfo([WatchSkip.key: data])
    }

    func send(_ note: WatchNote) {
        // Like a skip, it gets there when the two next talk.
        guard WCSession.isSupported(), let data = try? JSONEncoder().encode(note) else { return }
        WCSession.default.transferUserInfo([WatchNote.key: data])
    }

    /// The race that a warm-up or cooldown belongs to.
    private func race(around plan: WatchPlan) -> WatchPlan? {
        guard let target = plan.skipTarget, target.part == .warmup || target.part == .cooldown else { return nil }
        return cachedWorkouts.first { $0.id == target.workoutID }
    }

    /// `others` are the earlier parts of a race day, which it's too late for now.
    func markDone(_ plan: WatchPlan, others: [String] = []) {
        // Done after all.
        if skips[plan.id] ?? plan.isSkipped { setSkipped(plan, false) }
        let skipped = Set(cachedWorkouts.filter(isSkipped).map(\.id))
        done.formUnion(Set(others).subtracting(skipped).union([plan.id]))
    }

    /// Today's workouts, those still to do first.
    func todaysPlans(now: Date = .now) -> [WatchPlan] {
        let today = Self.day(of: now)
        let plans = cachedWorkouts.filter { $0.date == today }
        return plans.filter(isLeft) + plans.filter { !isLeft($0) }
    }

    /// The workouts after today.
    func laterPlans(now: Date = .now) -> [WatchPlan] {
        let today = Self.day(of: now)
        return cachedWorkouts.filter { $0.date > today }
    }

    /// The athlete's own workouts, to start any day.
    var saved: [WatchPlan] { book?.saved ?? [] }

    /// "Today", "Tomorrow" or "Sat, Jan 2" for a plan's date.
    static func dayName(_ day: String, now: Date = .now) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        let calendar = gregorian
        guard parts.count == 3,
              let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return day }
        if calendar.isDate(date, inSameDayAs: now) { return String(localized: "Today") }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return String(localized: "Tomorrow")
        }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    static func day(of date: Date) -> String {
        let parts = gregorian.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    private func receive(_ decoded: RunPlanBook?) {
        guard var book = decoded else { return }
        // The iPhone sends its plans before it knows the tracks and shoes.
        book.tracks = book.tracks ?? self.book?.tracks
        book.shoes = book.shoes ?? self.book?.shoes
        book.saved = book.saved ?? self.book?.saved
        self.book = book
        done.formIntersection(cachedWorkouts.map(\.id))
        skips = skips.filter { id, isSkipped in
            cachedWorkouts.contains { $0.id == id && !$0.isDone && $0.isSkipped != isSkipped }
        }
        let removedPhotos = photos.subtracting(shoes.compactMap(\.photo))
        let file = self.file
        let bookToSave = book
        let previous = persistTask
        persistTask = Task.detached(priority: .utility) {
            await previous?.value
            try? JSONEncoder().encode(bookToSave).write(to: file, options: .atomic)
            for old in removedPhotos {
                try? FileManager.default.removeItem(at: Self.photoFolder.appending(path: old))
            }
            await MainActor.run {
                // Looked up only now, or a photo that came in the meantime would be missing.
                self.findPhotos()
                self.tellPhotos()
            }
        }
    }

    private func findPhotos() {
        photos = Set((try? FileManager.default.contentsOfDirectory(atPath: Self.photoFolder.path)) ?? [])
    }

    /// So the iPhone sends the others, also after the watch app was installed again.
    private func tellPhotos() {
        guard WCSession.isSupported(), WCSession.default.activationState == .activated else { return }
        try? WCSession.default.updateApplicationContext([ShoePhotos.contextKey: photos.sorted()])
    }

    /// Where a shoe's photo is, once it has arrived.
    func photo(of shoe: WatchShoe) -> URL? {
        shoe.photo.flatMap { photos.contains($0) ? Self.photoFolder.appending(path: $0) : nil }
    }

    private nonisolated static func keepPhoto(at file: URL, as name: String) {
        try? FileManager.default.createDirectory(at: photoFolder, withIntermediateDirectories: true)
        let kept = photoFolder.appending(path: name)
        try? FileManager.default.removeItem(at: kept)
        try? FileManager.default.copyItem(at: file, to: kept)
    }

    #if DEBUG
    func use(_ book: RunPlanBook, photos: [String: URL] = [:]) {
        self.book = book
        for (name, file) in photos { Self.keepPhoto(at: file, as: name) }
        findPhotos()
    }
    #endif
}

extension PhoneLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: (any Error)?) {
        let decoded = (session.receivedApplicationContext["runs"] as? Data)
            .flatMap { try? JSONDecoder().decode(RunPlanBook.self, from: $0) }
        Task { @MainActor in
            if let decoded { self.receive(decoded) } else { self.tellPhotos() }
        }
    }

    /// A shoe's photo. The file is gone once this returns.
    nonisolated func session(_: WCSession, didReceive file: WCSessionFile) {
        guard let name = file.metadata?[ShoePhotos.nameKey] as? String else { return }
        Self.keepPhoto(at: file.fileURL, as: name)
        Task { @MainActor in
            self.findPhotos()
            self.tellPhotos()
        }
    }

    /// A button on the iPhone's live screen, or a workout to start from there. It waits for the answer.
    nonisolated func session(_: WCSession, didReceiveMessageData data: Data, replyHandler: @escaping (Data) -> Void) {
        let reply = Reply(send: replyHandler)
        let liveCommand = LiveCommand(encoded: data)
        let startCommand = liveCommand == nil ? StartCommand(encoded: data) : nil
        Task { @MainActor in
            var answer: Data?
            if let command = liveCommand {
                if let workout = await RunSession.shared.handle(command) {
                    answer = await Task.detached(priority: .userInitiated) { try? workout.encoded() }.value
                }
            } else if let command = startCommand {
                let startAnswer = await RunSession.shared.handle(command)
                answer = await Task.detached(priority: .userInitiated) { try? startAnswer.encoded() }.value
            }
            reply.send(answer ?? Data())
        }
    }

    nonisolated func session(_: WCSession, didReceiveApplicationContext context: [String: Any]) {
        let decoded = (context["runs"] as? Data)
            .flatMap { try? JSONDecoder().decode(RunPlanBook.self, from: $0) }
        Task { @MainActor in
            if let decoded { self.receive(decoded) } else { self.tellPhotos() }
        }
    }
}

/// WatchConnectivity takes the answer on any queue, once.
private nonisolated struct Reply: @unchecked Sendable {
    let send: (Data) -> Void
}
