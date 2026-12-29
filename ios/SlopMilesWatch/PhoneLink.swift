import Foundation
import Observation
import WatchConnectivity

/// The runs the iPhone sent, kept on the watch.
@Observable
final class PhoneLink: NSObject {
    static let shared = PhoneLink()

    private(set) var book: RunPlanBook?
    var units: UnitPreference {
        book?.units ?? (Locale.current.measurementSystem == .metric ? .km : .mi)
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

    /// Today's runs still to do.
    func todaysPlans(now: Date = .now) -> [RunPlan] {
        let today = Self.day(of: now)
        return book?.plans.filter { $0.date == today && !$0.isDone } ?? []
    }

    /// The next run after today.
    func nextPlan(now: Date = .now) -> RunPlan? {
        let today = Self.day(of: now)
        return book?.plans.first { $0.date > today }
    }

    static func day(of date: Date) -> String {
        let parts = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    private func receive(_ data: Data?) {
        guard let data, let book = try? JSONDecoder().decode(RunPlanBook.self, from: data) else { return }
        self.book = book
        try? data.write(to: file, options: .atomic)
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

    nonisolated func session(_: WCSession, didReceiveApplicationContext context: [String: Any]) {
        let data = context["runs"] as? Data
        Task { @MainActor in self.receive(data) }
    }
}
