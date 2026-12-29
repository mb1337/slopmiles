import Foundation
import Observation
import WatchConnectivity

/// The workouts and tracks the iPhone sent, kept on the watch.
@Observable
final class PhoneLink: NSObject {
    static let shared = PhoneLink()

    private(set) var book: RunPlanBook?
    var units: UnitPreference {
        book?.units ?? (Locale.current.measurementSystem == .metric ? .km : .mi)
    }

    /// Workouts saved on this watch, which the iPhone only hears of later.
    private var done = Set(UserDefaults.standard.stringArray(forKey: "done") ?? []) {
        didSet { UserDefaults.standard.set(Array(done), forKey: "done") }
    }

    @ObservationIgnored private let file = URL.documentsDirectory.appending(path: "plans.json")

    override init() {
        super.init()
        book = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(RunPlanBook.self, from: $0) }
    }

    func activate() {
        guard WCSession.isSupported() else { return }
        WCSession.default.delegate = self
        WCSession.default.activate()
    }

    func isDone(_ plan: WatchPlan) -> Bool { plan.isDone || done.contains(plan.id) }
    func markDone(_ id: String) { done.insert(id) }

    /// Today's workouts, those still to do first.
    func todaysPlans(now: Date = .now) -> [WatchPlan] {
        let today = Self.day(of: now)
        let plans = book?.workouts.filter { $0.date == today } ?? []
        return plans.filter { !isDone($0) } + plans.filter(isDone)
    }

    /// The workouts after today.
    func laterPlans(now: Date = .now) -> [WatchPlan] {
        let today = Self.day(of: now)
        return book?.workouts.filter { $0.date > today } ?? []
    }

    /// "Today", "Tomorrow" or "Sat, Jan 2" for a plan's date.
    static func dayName(_ day: String, now: Date = .now) -> String {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        let calendar = Calendar(identifier: .gregorian)
        guard parts.count == 3,
              let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return day }
        if calendar.isDate(date, inSameDayAs: now) { return String(localized: "Today") }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return String(localized: "Tomorrow")
        }
        return date.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    static func day(of date: Date) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    private func receive(_ data: Data?) {
        guard let data, var book = try? JSONDecoder().decode(RunPlanBook.self, from: data) else { return }
        // The iPhone sends its plans before it knows the tracks.
        book.tracks = book.tracks ?? self.book?.tracks
        self.book = book
        done.formIntersection(book.workouts.map(\.id))
        try? JSONEncoder().encode(book).write(to: file, options: .atomic)
    }

    #if DEBUG
    func use(_ book: RunPlanBook) { self.book = book }
    #endif
}

extension PhoneLink: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: (any Error)?) {
        let data = session.receivedApplicationContext["runs"] as? Data
        Task { @MainActor in self.receive(data) }
    }

    /// A button on the iPhone's live screen, or a workout to start from there. It waits for the answer.
    nonisolated func session(_: WCSession, didReceiveMessageData data: Data, replyHandler: @escaping (Data) -> Void) {
        let reply = Reply(send: replyHandler)
        Task { @MainActor in
            var answer: Data?
            if let command = LiveCommand(encoded: data) {
                answer = try? await RunSession.shared.handle(command)?.encoded()
            } else if let command = StartCommand(encoded: data) {
                answer = try? await RunSession.shared.handle(command).encoded()
            }
            reply.send(answer ?? Data())
        }
    }

    nonisolated func session(_: WCSession, didReceiveApplicationContext context: [String: Any]) {
        let data = context["runs"] as? Data
        Task { @MainActor in self.receive(data) }
    }
}

/// WatchConnectivity takes the answer on any queue, once.
private nonisolated struct Reply: @unchecked Sendable {
    let send: (Data) -> Void
}
