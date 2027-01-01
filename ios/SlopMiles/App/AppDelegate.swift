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
        // The watch starts the app in the background to show a workout, and doesn't wait long.
        LiveWorkoutStore.shared.listen()
        WatchLink.shared.activate()
        // Before launch finishes, since Health may have started the app for a new workout.
        StravaUploader.shared.resume()
        // Register on every launch so silent CloudKit sync pushes arrive (and APNs tokens stay fresh)
        // without prompting the user for notification permissions.
        application.registerForRemoteNotifications()
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushRegistrar.shared.didRegister(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushRegistrar.shared.didFailToRegister(error)
    }

    /// Silent push wakeup for CloudKit `CKSyncEngine` changes from another iOS device (e.g. iPhone <-> iPad).
    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        let done = UncheckedSendable(completionHandler)
        Task { @MainActor in
            let handled = await SyncCoordinator.shared.handleRemoteNotification()
            done.value(handled ? .newData : .noData)
        }
    }
}

// These use the completion-handler variants, not the `async` ones, on purpose. For an `async`
// delegate method Swift's thunk calls UIKit's completion handler from whatever thread the
// method finished on. `didReceive`'s handler updates the app snapshot, which asserts it is on
// the main thread, so tapping a notification crashed the app. Here the handler is always
// called on the main queue.
extension AppDelegate: UNUserNotificationCenterDelegate {
    /// Shows notifications while the app is open too, and lets the app refresh what changed.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        let userInfo = notification.request.content.userInfo
        let category = userInfo["category"] as? String ?? ""
        let relayCredential = userInfo[PushRelay.credentialKey] as? String
        let handler = UncheckedSendable(completionHandler)
        DispatchQueue.main.async {
            // Setup for the push relay, not news for the athlete.
            if let relayCredential {
                PushRegistrar.shared.didReceive(relayCredential: relayCredential)
                handler.value([])
                return
            }
            PushRegistrar.shared.didReceiveInForeground(category: category)
            handler.value([.banner, .list, .sound])
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let isTap = response.actionIdentifier == UNNotificationDefaultActionIdentifier
        let url = response.notification.request.content.userInfo["url"] as? String
        let handler = UncheckedSendable(completionHandler)
        DispatchQueue.main.async {
            if isTap { PushRegistrar.shared.didOpenNotification(url: url) }
            handler.value()
        }
    }
}

/// Carries a UIKit completion handler to the main queue. UIKit expects it to be called there,
/// and it is called exactly once.
private nonisolated struct UncheckedSendable<Value>: @unchecked Sendable {
    let value: Value
    init(_ value: Value) { self.value = value }
}
