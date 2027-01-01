import UserNotifications

/// Puts the text in notifications from the push relay, which carry it encrypted. iOS runs this before it
/// shows one. Without the key (before the first unlock after a restart) the relay's own text stays.
nonisolated final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(
        _ request: UNNotificationRequest,
        withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        guard let message = request.content.userInfo[EncryptedPush.messageKey] as? String,
              let key = PushEncryptionKey.current,
              let push = EncryptedPush(message: message, key: key),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent
        else { return contentHandler(request.content) }
        content.title = push.title
        content.body = push.body
        content.threadIdentifier = push.category
        // As in a notification straight from the server, which is what the app reads.
        content.userInfo = ["url": push.url, "tag": push.tag, "category": push.category]
        contentHandler(content)
    }
}
