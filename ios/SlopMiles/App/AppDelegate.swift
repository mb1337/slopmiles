import UIKit
import UserNotifications

/// Receives the APNs device token and notification callbacks, which SwiftUI's `App` doesn't
/// expose, and hands them to `PushRegistrar`.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Set before launch finishes so a tap that cold-launches the app is delivered.
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushRegistrar.shared.didRegister(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushRegistrar.shared.didFailToRegister(error)
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    /// Shows notifications while the app is open too, and lets the app refresh what changed.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let category = notification.request.content.userInfo["category"] as? String ?? ""
        await MainActor.run { PushRegistrar.shared.didReceiveInForeground(category: category) }
        return [.banner, .list, .sound]
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse
    ) async {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
        let url = response.notification.request.content.userInfo["url"] as? String
        await MainActor.run { PushRegistrar.shared.didOpenNotification(url: url) }
    }
}
