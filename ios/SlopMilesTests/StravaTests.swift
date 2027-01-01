import CoreLocation
import Foundation
import Testing
@testable import SlopMiles

/// Strava and the sign-in service, answering from a script. One at a time, since all tests use the same hosts.
private nonisolated final class StravaStub: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private nonisolated(unsafe) static var answers: [String: [(Int, String)]] = [:]
    private nonisolated(unsafe) static var sent: [String] = []
    private nonisolated(unsafe) static var bodies: [String] = []

    /// Each route gives its answers in order, and the last one from then on. Status 0 is a lost connection.
    static func script(_ script: [String: [(Int, String)]]) {
        lock.withLock { (answers, sent, bodies) = (script, [], []) }
    }

    /// Routes in the order they were asked, with the token they came with.
    static var requests: [String] { lock.withLock { sent } }
    /// What was sent along, in the same order.
    static var requestBodies: [String] { lock.withLock { bodies } }
    static func count(_ route: String) -> Int { requests.count { $0.hasPrefix(route) } }

    static var session: URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StravaStub.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    private static func text(of stream: InputStream) -> String {
        stream.open()
        defer { stream.close() }
        var (data, buffer) = (Data(), [UInt8](repeating: 0, count: 65_536))
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { data.append(contentsOf: buffer[..<count]) }
        return String(decoding: data, as: UTF8.self)
    }

    override func startLoading() {
        let route = "\(request.httpMethod ?? "GET") \(request.url?.path ?? "")"
        let body = request.httpBodyStream.map(Self.text) ?? ""
        let (status, json) = Self.lock.withLock {
            Self.sent.append([route, request.value(forHTTPHeaderField: "Authorization")].compactMap(\.self).joined(separator: " "))
            Self.bodies.append(body)
            guard var next = Self.answers[route], let answer = next.first else { return (404, "{}") }
            if next.count > 1 { next.removeFirst() }
            Self.answers[route] = next
            return answer
        }
        guard status > 0 else {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        client?.urlProtocol(
            self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!,
            cacheStoragePolicy: .notAllowed
        )
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

private actor FakeWatchWorkouts: WatchWorkoutReading {
    private var recordings: [WatchRecording] = []

    func set(_ recordings: [WatchRecording]) { self.recordings = recordings }
    func requestWatchWorkoutAccess() async throws {}
    func watchWorkouts(since start: Date) async throws -> [UUID] { recordings.filter { $0.start >= start }.map(\.id) }
    func isWatchWorkout(_ id: UUID) async -> Bool { recordings.contains { $0.id == id } }
    func recording(of id: UUID) async throws -> WatchRecording? { recordings.first { $0.id == id } }
}

private final class FakeObserver: HealthChangeObserving {
    private(set) var isObserving = false
    func start(onUpdate: @escaping @MainActor @Sendable () async -> Void) { isObserving = true }
    func stop() { isObserving = false }
}

/// Ten minutes at 3 m/s with a fix, a heart rate and steps every second, and a pause in the sixth minute.
private func makeRun(start: Date = .now, isIndoor: Bool = false) -> WatchRecording {
    let seconds = (0..<600).filter { !(300..<360).contains($0) }
    return WatchRecording(
        id: UUID(), title: "Tempo & strides", isRun: true, isIndoor: isIndoor, start: start, duration: 600,
        pauses: [300...360], stepStarts: [0, 120, 480],
        distance: seconds.map { (Double($0), 1, 3) },
        heartRate: seconds.map { (Double($0), 0, 150) },
        steps: stride(from: 0, to: 600, by: 10).filter { !(300..<360).contains($0) }.map { (Double($0), 10, 30) },
        kilocalories: 100,
        locations: isIndoor ? [] : (0...600).map {
            CLLocation(
                coordinate: .init(latitude: 41 + Double($0) * 0.00002, longitude: -93), altitude: 250,
                horizontalAccuracy: 5, verticalAccuracy: 3, timestamp: start.addingTimeInterval(Double($0))
            )
        },
        totalMeters: 1620, hasHeartRate: true
    )
}

@Suite("Strava files")
struct StravaFileTests {
    private func lines(_ recording: WatchRecording) throws -> String {
        let data = recording.tcx()
        #expect(XMLParser(data: data).parse())
        return String(decoding: data, as: UTF8.self)
    }

    private func values(_ tag: String, in xml: String) -> [Double] {
        xml.matches(of: try! Regex("<\(tag)>([^<]+)</\(tag)>")).compactMap { $0.output[1].substring.flatMap { Double($0) } }
    }

    @Test("has a lap for each step, and leaves out pauses", arguments: [false, true])
    func laps(isIndoor: Bool) throws {
        let xml = try lines(makeRun(isIndoor: isIndoor))
        // The pause is in the second step, which took 360 seconds with it.
        #expect(values("TotalTimeSeconds", in: xml) == [120, 300, 120])
        #expect(values("Calories", in: xml).reduce(0, +) == 100)
        // Each lap says how far it was before its points say how far the run was.
        let laps = xml.components(separatedBy: "<Lap ").dropFirst()
        #expect(laps.map { values("DistanceMeters", in: $0)[0] } == [360, 900, 360])
        #expect(laps.map { $0.components(separatedBy: "<Track>").count - 1 } == [1, 2, 1])
        let points = xml.components(separatedBy: "<Trackpoint>").dropFirst()
        #expect(points.allSatisfy { $0.contains("<Position>") == !isIndoor })
        let meters = points.compactMap { values("DistanceMeters", in: $0).first }
        #expect(meters == meters.sorted() && meters.last == 1620)
        // 180 steps a minute, as TCX counts them.
        #expect(Set(values("RunCadence", in: xml)) == [90])
    }

    /// Seen on a watch: Health gives the watch app's workouts the iPhone app's ID.
    @Test("takes workouts from the watch app, and not from other apps")
    func sources() {
        let app = "app.slopmiles.ios"
        #expect(HealthKitReader.isOurs(source: app, app: app))
        #expect(HealthKitReader.isOurs(source: "\(app).watchkitapp", app: app))
        for other in ["com.apple.health.0F1E", "com.apple.workout", "com.strava.stravaride", "\(app)2"] {
            #expect(!HealthKitReader.isOurs(source: other, app: app))
        }
    }

    @Test("knows when the rest hasn't come from the watch yet")
    func completeness() {
        #expect(makeRun().isComplete)
        #expect(makeRun(isIndoor: true).isComplete)
        var run = makeRun()
        run.locations = []
        #expect(!run.isComplete)
        run = makeRun()
        run.distance.removeLast(200)
        #expect(!run.isComplete)
        run = makeRun()
        run.heartRate = []
        #expect(!run.isComplete)
    }
}

@Suite("Strava uploads", .serialized)
struct StravaUploaderTests {
    /// What outlives the app.
    @MainActor private final class Phone {
        let defaults = UserDefaults(suiteName: UUID().uuidString)!
        let health = FakeWatchWorkouts()
        var account: StravaAccount?

        func launch() -> StravaUploader {
            StravaUploader(
                api: StravaAPI(authHost: "auth.test", session: StravaStub.session), reader: health, observer: FakeObserver(),
                defaults: defaults, loadAccount: { self.account }, saveAccount: { self.account = $0; return true },
                pollDelays: [.zero, .zero]
            )
        }

        func connected() async throws -> StravaUploader {
            let strava = launch()
            try await strava.connect(callback: URL(string: "slopmiles://auth.test/strava?state=s&code=c&scope=read,activity:write")!, state: "s")
            await strava.uploadNew()
            return strava
        }
    }

    private static func tokens(_ name: String, expiresIn: Double = 21_600, athlete: String = "7") -> (Int, String) {
        (200, #"{"accessToken":"\#(name)","refreshToken":"r-\#(name)","expiresAt":\#(Date.now.timeIntervalSince1970 + expiresIn),"athlete":{"id":"\#(athlete)","name":"Ada"}}"#)
    }

    private static let processing = (201, #"{"id_str":"55","status":"Your activity is still being processed.","error":null,"activity_id":null}"#)
    private static let ready = (200, #"{"id_str":"55","status":"Your activity is ready.","error":null,"activity_id":9001}"#)
    private static let upload = "POST /api/v3/uploads"

    @Test("uploads new workouts once, and none from before connecting")
    func uploads() async throws {
        StravaStub.script(["POST /token": [Self.tokens("a")], Self.upload: [Self.processing], "GET /api/v3/uploads/55": [Self.processing, Self.ready]])
        let phone = Phone()
        let earlier = makeRun(start: .now.addingTimeInterval(-3600))
        await phone.health.set([earlier])
        let strava = try await phone.connected()
        #expect(StravaStub.count(Self.upload) == 0)

        var run = makeRun(start: .now.addingTimeInterval(1))
        run.doneSteps = "4 × 1200 m · 3 min rest"
        await phone.health.set([earlier, run])
        await strava.uploadNew()
        #expect(strava.uploads[run.id]?.activityURL?.absoluteString == "https://www.strava.com/activities/9001")
        #expect(strava.uploads[earlier.id] == nil)
        #expect(StravaStub.requestBodies.contains { $0.contains("name=\"description\"\r\n\r\n4 × 1200 m · 3 min rest\r\n") })

        let next = phone.launch()
        next.resume()
        await next.uploadNew()
        #expect(next.uploads == strava.uploads && StravaStub.count(Self.upload) == 1)
    }

    @Test("a lost answer doesn't make a second activity")
    func lostAnswer() async throws {
        let link = #"slopmiles.tcx duplicate of <a href='/activities/77' target='_blank'>Run 5</a>"#
        StravaStub.script(["POST /token": [Self.tokens("a")], Self.upload: [(0, ""), (400, #"{"id_str":"55","status":"There was an error processing your activity.","error":"\#(link)","activity_id":null}"#)]])
        let phone = Phone()
        let strava = try await phone.connected()
        let run = makeRun(start: .now.addingTimeInterval(1))
        await phone.health.set([run])
        await strava.uploadNew()
        #expect(strava.uploads[run.id]?.stage == .waiting && strava.problem != nil)
        await strava.uploadNew()
        #expect(strava.uploads[run.id]?.activityID == "77" && strava.problem == nil)
    }

    @Test("waits for the route, unless told not to")
    func waitsForRoute() async throws {
        StravaStub.script(["POST /token": [Self.tokens("a")], Self.upload: [Self.ready]])
        let phone = Phone()
        let strava = try await phone.connected()
        var run = makeRun(start: .now.addingTimeInterval(1))
        run.locations = []
        await phone.health.set([run])
        await strava.uploadNew()
        #expect(strava.uploads[run.id]?.isIncomplete == true && StravaStub.count(Self.upload) == 0)
        await strava.upload(run.id)
        #expect(strava.uploads[run.id]?.stage == .uploaded)
    }

    @Test("a workout Strava refuses doesn't hold up the next one, and can be tried again")
    func refused() async throws {
        StravaStub.script(["POST /token": [Self.tokens("a")], Self.upload: [(400, #"{"error":"The file is malformed."}"#), Self.ready]])
        let phone = Phone()
        let strava = try await phone.connected()
        let runs = [makeRun(start: .now.addingTimeInterval(1)), makeRun(start: .now.addingTimeInterval(2))]
        await phone.health.set(runs)
        await strava.uploadNew()
        let failed = try #require(runs.first { strava.uploads[$0.id]?.stage == .failed })
        #expect(strava.uploads[failed.id]?.error == "The file is malformed.")
        #expect(strava.uploads.values.count { $0.stage == .uploaded } == 1)
        await strava.upload(failed.id)
        #expect(strava.uploads[failed.id]?.stage == .uploaded)
    }

    @Test("keeps the new refresh token, since the old one stops working")
    func refreshes() async throws {
        StravaStub.script(["POST /token": [Self.tokens("a", expiresIn: 60), Self.tokens("b")], Self.upload: [Self.ready]])
        let phone = Phone()
        let strava = try await phone.connected()
        await phone.health.set([makeRun(start: .now.addingTimeInterval(1))])
        await strava.uploadNew()
        #expect(StravaStub.requests.last == "\(Self.upload) Bearer b")
        #expect(phone.account?.refreshToken == "r-b")
    }

    @Test("only a refused sign-in asks to connect again, and then it goes on where it stopped")
    func signedOut() async throws {
        StravaStub.script(["POST /token": [Self.tokens("a", expiresIn: 60), (502, "{}"), (401, "{}"), Self.tokens("c")], Self.upload: [Self.ready]])
        let phone = Phone()
        var strava = try await phone.connected()
        let run = makeRun(start: .now.addingTimeInterval(1))
        await phone.health.set([run])
        await strava.uploadNew()
        #expect(!strava.needsSignIn && strava.problem != nil)
        await strava.uploadNew()
        #expect(strava.needsSignIn && strava.uploads[run.id]?.stage == .waiting)
        strava = phone.launch()
        strava.resume()
        #expect(strava.needsSignIn)
        strava = try await phone.connected()
        #expect(!strava.needsSignIn && strava.uploads[run.id]?.stage == .uploaded)
    }

    @Test("disconnecting forgets the account and takes the app off Strava")
    func disconnects() async throws {
        StravaStub.script(["POST /token": [Self.tokens("a")], "POST /revoke": [(200, "{}")], Self.upload: [Self.ready]])
        let phone = Phone()
        let strava = try await phone.connected()
        #expect(await strava.disconnect())
        #expect(phone.account == nil && StravaStub.count("POST /revoke") == 1)
        await phone.health.set([makeRun(start: .now.addingTimeInterval(1))])
        await strava.uploadNew()
        let next = phone.launch()
        next.resume()
        #expect(!next.isConnected && StravaStub.count(Self.upload) == 0)
    }

    @Test("takes only its own answer, with permission to upload")
    func callback() throws {
        func code(_ query: String) throws -> String {
            try StravaAPI.code(from: URL(string: "slopmiles://auth.test/strava?\(query)")!, state: "s")
        }
        #expect(try code("state=s&code=c&scope=read,activity:write") == "c")
        #expect(throws: StravaError.denied) { try code("state=other&code=c&scope=activity:write") }
        #expect(throws: StravaError.denied) { try code("state=s&error=access_denied") }
        #expect(throws: StravaError.noUploadPermission) { try code("state=s&code=c&scope=read") }
    }
}
