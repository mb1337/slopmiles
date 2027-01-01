import Foundation
import Testing
@testable import SlopMiles

@Suite("Push notifications")
struct PushNotificationTests {
    @Test(arguments: [
        ("/?date=2026-12-08", NotificationRoute.training(date: "2026-12-08")),
        ("/", NotificationRoute.training(date: nil)),
        ("/?date=not-a-date", NotificationRoute.training(date: nil)),
        ("/reviews", NotificationRoute.reviews),
        ("/roadmap?assessment=assess-1", NotificationRoute.roadmap(assessmentID: "assess-1")),
        ("/roadmap", NotificationRoute.roadmap(assessmentID: nil)),
        ("/chat?session=chat-1", NotificationRoute.chat(sessionID: "chat-1")),
        ("/settings/notifications", NotificationRoute.notificationSettings),
    ])
    func mapsWebRoutesToTabs(path: String, expected: NotificationRoute) {
        #expect(NotificationRoute(webPath: path) == expected)
    }

    @Test func ignoresUnknownRoutes() {
        #expect(NotificationRoute(webPath: "/somewhere-else") == nil)
        #expect(NotificationRoute(webPath: nil) == nil)
        #expect(NotificationRoute(webPath: "") == nil)
    }

    @Test func opensWidgetLinksOnTraining() {
        #expect(NotificationRoute(appURL: WidgetSnapshot.trainingURL(day: "2026-12-08")) == .training(date: "2026-12-08"))
        #expect(NotificationRoute(appURL: WidgetSnapshot.trainingURL(day: nil)) == .training(date: nil))
        #expect(NotificationRoute(appURL: FitnessSnapshot.racesURL) == .races)
        #expect(NotificationRoute(appURL: URL(string: "slopmiles://pair?server=http://x")!) == nil)
        #expect(NotificationRoute(appURL: URL(string: "https://training/?date=2026-12-08")!) == nil)
    }

    @Test func formatsDeviceTokensAsLowercaseHex() {
        let token = Data([0x00, 0x0f, 0xab, 0xff])
        #expect(PushRegistrar.hexString(token) == "000fabff")
    }

    @Test func readsAPNsEnvironmentFromProvisioningProfile() {
        func profile(_ environment: String?) -> Data {
            let entitlement = environment.map { "<key>aps-environment</key><string>\($0)</string>" } ?? ""
            let plist = """
            <?xml version="1.0" encoding="UTF-8"?>
            <!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
            <plist version="1.0"><dict><key>Name</key><string>SlopMiles</string>
            <key>Entitlements</key><dict>\(entitlement)</dict></dict></plist>
            """
            // Real profiles wrap the plist in CMS signature bytes.
            return Data([0x30, 0x80, 0x06, 0x09]) + Data(plist.utf8) + Data([0x00, 0x00, 0xa0])
        }
        #expect(APNsEnvironment.environment(inProvisioningProfile: profile("development")) == "development")
        #expect(APNsEnvironment.environment(inProvisioningProfile: profile("production")) == "production")
        #expect(APNsEnvironment.environment(inProvisioningProfile: profile(nil)) == nil)
    }

    @Test func decodesPushStatusWithNativeDevices() throws {
        let json = """
        {"vapidPublicKey":"BAbc","config":{"workoutsEnabled":true,"workoutLeadMinutes":30,
          "weeklyReviewsEnabled":true,"assessmentsEnabled":false},
         "subscriptions":[
          {"id":"a1","endpoint":"apns:a1","endpointHost":"APNs (sandbox)","label":"iPhone app",
           "createdAt":"2026-12-12T15:00:00.000Z","updatedAt":"2026-12-12T15:00:00.000Z","kind":"apns"},
          {"id":"w1","endpoint":"https://web.push.apple.com/x","endpointHost":"web.push.apple.com",
           "label":"iPhone · Safari PWA","createdAt":"2026-12-01T15:00:00.000Z",
           "updatedAt":"2026-12-01T15:00:00.000Z","lastError":"Gone"}],
         "apns":{"configured":false,"error":"No APNs key found."}}
        """
        let status = try JSONDecoder().decode(PushStatusResponse.self, from: Data(json.utf8))
        #expect(status.config.workoutLeadMinutes == 30)
        #expect(status.config.assessmentsEnabled == false)
        #expect(status.subscriptions.map(\.isNative) == [true, false])
        #expect(status.subscriptions[1].kind == nil)
        #expect(status.apns == APNsStatus(configured: false, error: "No APNs key found."))
    }

    @Test func decodesPushStatusFromServersWithoutNativePush() throws {
        let json = """
        {"vapidPublicKey":"BAbc","config":{"workoutsEnabled":false,"workoutLeadMinutes":0,
          "weeklyReviewsEnabled":true,"assessmentsEnabled":true},"subscriptions":[]}
        """
        let status = try JSONDecoder().decode(PushStatusResponse.self, from: Data(json.utf8))
        #expect(status.apns == nil)
    }

    @Test func offersNativePushOnlyWhenTheServerCanSend() {
        func offers(_ apns: APNsStatus?, isRegistered: Bool = false, hasRelay: Bool = true) -> Bool {
            PushStore.offersNativePush(apns: apns, isRegistered: isRegistered, hasRelay: hasRelay)
        }
        // No key, or a server without native push: hide this phone's controls.
        #expect(!offers(nil))
        #expect(!offers(APNsStatus(configured: false)))
        // The push relay needs a server and a build that know it.
        #expect(offers(APNsStatus(configured: false, relay: true)))
        #expect(!offers(APNsStatus(configured: false, relay: true), hasRelay: false))
        // A working key, or a broken one whose error should show.
        #expect(offers(APNsStatus(configured: true), hasRelay: false))
        #expect(offers(APNsStatus(configured: false, error: "APNS_KEY_ID must be…"), hasRelay: false))
        // Already registered: keep the controls so the phone can be turned off.
        #expect(offers(APNsStatus(configured: false), isRegistered: true))
    }

    @Test func prefersTheRelayForStoreBuildsAndServersWithoutAKey() {
        let withKey = APNsStatus(configured: true, relay: true)
        #expect(PushStore.prefersRelay(apns: withKey, environment: "production"))
        #expect(!PushStore.prefersRelay(apns: withKey, environment: "development"))
        #expect(PushStore.prefersRelay(apns: APNsStatus(configured: false, relay: true), environment: "development"))
        #expect(!PushStore.prefersRelay(apns: APNsStatus(configured: true), environment: "production"))
    }

    /// Encrypted by `encryptPushMessage` in `server/services/pushRelay.ts`, with a key of 32 sevens.
    @Test func opensWhatTheServerEncrypts() throws {
        let message = "1C5wGOSBgUuQdkRxNehGt6W8ODCcU26oMXf0IqZZB36LMInGO3fDHG1eJAnGrr5sxr8d8ka0_mxUjZpWEuRIgtyioAlbxcpqyX-zgFqlnAmNbcz4io_q9M--A2MB6pPBHiS5AO8Z8rBaT71fFq6FQ6NpZ1iRJvGyei23ewgaXlaY0KaChX137Yq8VXpj"
        let push = try #require(EncryptedPush(message: message, key: Data(repeating: 7, count: 32)))
        #expect(push.title == "Coach")
        #expect(push.body == "Ease off today 🏃")
        #expect(push.url == "/chat?session=1")
        #expect(push.tag == "slopmiles-chat-1")
        #expect(push.category == "chat")
        #expect(EncryptedPush(message: message, key: Data(repeating: 8, count: 32)) == nil)
        #expect(EncryptedPush(message: String(message.dropLast(4)), key: Data(repeating: 7, count: 32)) == nil)
    }

    @Test func encodesOnlyChangedPreferences() throws {
        let data = try JSONEncoder().encode(PushConfigPatch(workoutLeadMinutes: 45))
        let object = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        #expect(object?.count == 1)
        #expect(object?["workoutLeadMinutes"] as? Int == 45)
    }

    @Test func remembersRegistrationPerServer() throws {
        let defaults = try #require(UserDefaults(suiteName: "push-tests-\(UUID().uuidString)"))
        let serverA = try #require(URL(string: "http://192.168.1.50:3001"))
        let serverB = try #require(URL(string: "http://slopmiles.local:3001"))

        let store = PushStore(serverURL: serverA, defaults: defaults)
        #expect(!store.isEnabledOnThisDevice)
        let encoded = try JSONEncoder().encode(PushStore.Registration(deviceID: "a1", deviceToken: "abcd"))
        defaults.set(encoded, forKey: "pushRegistration:\(serverA.absoluteString)")

        #expect(PushStore(serverURL: serverA, defaults: defaults).thisDeviceID == "a1")
        #expect(!PushStore(serverURL: serverB, defaults: defaults).isEnabledOnThisDevice)

        let reloaded = PushStore(serverURL: serverA, defaults: defaults)
        reloaded.forgetRegistration()
        #expect(!PushStore(serverURL: serverA, defaults: defaults).isEnabledOnThisDevice)
    }
}
