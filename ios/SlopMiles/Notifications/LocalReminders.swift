import Foundation
import UserNotifications

/// A reminder to show at a local date and minute (`GET /api/reminders`, on this phone only).
nonisolated struct UpcomingReminder: Decodable, Sendable, Equatable {
    struct Content: Decodable, Sendable, Equatable {
        var title: String
        var body: String
        var url: String
        var tag: String
        var category: String
    }

    var date: String
    var minuteOfDay: Int
    var notification: Content

    /// Nil once it's in the past.
    func request(now: Date = .now, calendar: Calendar = .current) -> UNNotificationRequest? {
        let parts = date.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let when = DateComponents(
            year: parts[0], month: parts[1], day: parts[2], hour: minuteOfDay / 60, minute: minuteOfDay % 60
        )
        guard let date = calendar.date(from: when), date > now else { return nil }
        let content = UNMutableNotificationContent()
        content.title = notification.title
        content.body = notification.body
        content.sound = .default
        content.threadIdentifier = notification.category
        content.userInfo = ["url": notification.url, "tag": notification.tag, "category": notification.category]
        return UNNotificationRequest(
            identifier: LocalReminders.prefix + self.date + "-" + notification.tag, content: content,
            trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)
        )
    }
}

/// Workout reminders without a server: iOS shows them at their time, with the app closed too.
nonisolated enum LocalReminders {
    static let prefix = "local-reminder-"

    /// Takes the place of all the reminders set before, so moved and finished workouts lose theirs.
    static func replace(with reminders: [UpcomingReminder]) async {
        let center = UNUserNotificationCenter.current()
        let requests = reminders.compactMap { $0.request() }
        let kept = Set(requests.map(\.identifier))
        let old = await center.pendingNotificationRequests().map(\.identifier)
            .filter { $0.hasPrefix(prefix) && !kept.contains($0) }
        center.removePendingNotificationRequests(withIdentifiers: old)
        let status = await center.notificationSettings().authorizationStatus
        guard status == .authorized || status == .provisional || status == .ephemeral else { return }
        for request in requests { try? await center.add(request) }
    }
}
