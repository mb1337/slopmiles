import Foundation
import Testing
@testable import SlopMiles

/// Hold A's reply until the user has opened B.
private nonisolated final class ChatProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var started = AsyncStream<Void>.makeStream()
    nonisolated(unsafe) static var release = AsyncStream<Void>.makeStream()

    static func reset() {
        started = AsyncStream<Void>.makeStream()
        release = AsyncStream<Void>.makeStream()
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        if request.httpMethod == "POST" {
            Self.started.continuation.finish()
            Task { @Sendable [self] in
                for await _ in Self.release.stream {}
                respond("""
                {"session":{"id":"A","title":"First","createdAt":"","updatedAt":"","messageCount":2},
                 "sessions":[],"userMessage":{"id":"a1","role":"user","content":"Hello","createdAt":""},
                 "assistantMessage":{"id":"a2","role":"assistant","content":"Hi","createdAt":""}}
                """)
            }
        } else {
            let id = request.url?.query == "sessionId=B" ? "B" : "A"
            respond("""
            {"activeSessionId":"\(id)","messages":[{"id":"\(id)","role":"user","content":"\(id)","createdAt":""}],
             "sessions":[],"memories":[]}
            """)
        }
    }

    private func respond(_ json: String) {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(json.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

@MainActor
@Test func replyStaysInTheConversationThatSentIt() async throws {
    ChatProtocol.reset()
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [ChatProtocol.self]
    let client = APIClient(baseURL: URL(string: "https://chat.test")!, token: nil, session: URLSession(configuration: configuration))
    let session = AppSession(client: client, onAuthLost: {})
    let coach = session.coach
    try await coach.load(sessionID: "A")
    let turn = Task { try await coach.send("Hello") }
    for await _ in ChatProtocol.started.stream {}
    defer { ChatProtocol.release.continuation.finish() }
    #expect(coach.pendingMessage == "Hello")
    try await coach.open(.init(id: "B", title: "Second", createdAt: "", updatedAt: "", messageCount: 1))
    #expect(coach.pendingMessage == nil)
    ChatProtocol.release.continuation.finish()
    try await turn.value
    #expect(coach.activeSessionID == "B")
    #expect(coach.messages.map(\.id) == ["B"])
    #expect(!coach.isSending)
}

@Suite("Coach chat")
@MainActor
struct CoachStoreTests {
    private func chat(_ id: String, count: Int) -> String {
        #"{"id":"\#(id)","title":"\#(id)","createdAt":"","updatedAt":"","messageCount":\#(count)}"#
    }

    private func message(_ id: String, _ role: String, _ content: String, actions: String = "{}") -> String {
        #"{"id":"\#(id)","role":"\#(role)","content":"\#(content)","createdAt":"","actions":\#(actions)}"#
    }

    private func conversation(_ active: String?, sessions: [String], messages: [String]) -> String {
        """
        {"activeSessionId":\(active.map { "\"\($0)\"" } ?? "null"),"sessions":[\(sessions.joined(separator: ","))],
         "messages":[\(messages.joined(separator: ","))],"memories":[]}
        """
    }

    private var earlier: [String] { [message("u1", "user", "Thanks"), message("a1", "assistant", "Anytime")] }

    private func dropConnection(_ server: StubServer) {
        server.set("POST /api/coach/chat", status: 502, #"{"error":"Dropped"}"#)
    }

    // MARK: Unread replies

    @Test func aReplyIsReadOnceItsConversationIsShown() async throws {
        let (session, server) = StubServer.makeSession("chat-unread")
        let unread = #"{"id":"A","title":"A","createdAt":"","updatedAt":"","messageCount":2,"unread":true}"#
        server.set("GET /api/coach/chat", conversation("A", sessions: [unread], messages: earlier))
        try await session.coach.load()
        #expect(session.coach.hasUnread)

        let window = UUID()
        session.coach.setThreadShown(true, in: window)
        #expect(!session.coach.hasUnread)

        // Answered from another device: not read until that reply is here too.
        let continued = #"{"id":"A","title":"A","createdAt":"","updatedAt":"","messageCount":4,"unread":true}"#
        server.set("GET /api/coach/chat", conversation("A", sessions: [continued], messages: earlier))
        try await session.coach.load()
        #expect(session.coach.hasUnread)
    }

    // MARK: Dropped connections

    @Test func aRepeatedMessageIsNotMistakenForTheOneThatFailed() async throws {
        let (session, server) = StubServer.makeSession("chat-repeat")
        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 2)], messages: earlier))
        try await session.coach.load()
        dropConnection(server)
        await #expect(throws: APIError.self) { try await session.coach.send("Thanks") }
        #expect(!session.coach.isSending)

        let finished = earlier + [message("u2", "user", "Thanks"), message("a2", "assistant", "Sure")]
        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 4)], messages: finished))
        try await session.coach.send("Thanks")
        #expect(session.coach.messages.map(\.id) == ["u1", "a1", "u2", "a2"])
    }

    @Test func aConversationThatFailedToOpenStillHasABaseline() async throws {
        let (session, server) = StubServer.makeSession("chat-unopened")
        server.set("GET /api/coach/chat", conversation(nil, sessions: [chat("A", count: 2)], messages: []))
        try await session.coach.load()
        server.set("GET /api/coach/chat", status: 502, "{}")
        let unopened = try #require(session.coach.sessions.first)
        await #expect(throws: APIError.self) { try await session.coach.open(unopened) }

        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 2)], messages: earlier))
        dropConnection(server)
        await #expect(throws: APIError.self) { try await session.coach.send("Thanks") }
    }

    @Test func aNewConversationIsRecovered() async throws {
        let (session, server) = StubServer.makeSession("chat-new")
        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 2)], messages: earlier))
        try await session.coach.load()
        session.coach.startNewChat()
        dropConnection(server)
        // "A" starts with the same text, but was there before.
        await #expect(throws: APIError.self) { try await session.coach.send("Thanks") }
        #expect(session.coach.activeSessionID == nil)

        // Another device started "C" meanwhile, and it's the server's default.
        let sessions = [chat("C", count: 2), chat("B", count: 2), chat("A", count: 2)]
        server.set("GET /api/coach/chat", conversation("C", sessions: sessions, messages: [message("u3", "user", "Other")]))
        let note = #"{"runNotesAdded":[{"id":"n","runId":"r","runName":"Run","runDate":"2026-12-14","content":"Sore"}]}"#
        server.set("GET /api/coach/chat?sessionId=B", conversation("B", sessions: sessions, messages: [
            message("u2", "user", "Thanks"), message("a2", "assistant", "Sure", actions: note),
        ]))
        try await session.coach.send("Thanks")
        #expect(session.coach.activeSessionID == "B")
        #expect(session.coach.messages.map(\.id) == ["u2", "a2"])
        #expect(server.count("GET /api/runs") == 1)
    }

    @Test func aStoppedMessageIsNotAnErrorAndIsNotLookedUp() async throws {
        let (session, server) = StubServer.makeSession("chat-stopped")
        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 2)], messages: earlier))
        try await session.coach.load()
        server.set("POST /api/coach/chat", status: 409, #"{"error":"Stopped","code":"TURN_STOPPED"}"#)
        await #expect(throws: CancellationError.self) { try await session.coach.send("Thanks") }
        #expect(!session.coach.isSending)
        #expect(session.coach.messages.map(\.id) == ["u1", "a1"])
        #expect(server.count("GET /api/coach/chat") == 1)
    }

    // MARK: Refreshing

    @Test func refreshingKeepsANewChatOpen() async throws {
        let (session, server) = StubServer.makeSession("chat-refresh")
        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 2)], messages: earlier))
        try await session.coach.refresh()
        #expect(session.coach.activeSessionID == "A")

        session.coach.startNewChat()
        server.set("GET /api/coach/chat", conversation("B", sessions: [chat("B", count: 2), chat("A", count: 2)], messages: earlier))
        try await session.coach.refresh()
        #expect(session.coach.activeSessionID == nil)
        #expect(session.coach.messages.isEmpty)
        #expect(session.coach.sessions.map(\.id) == ["B", "A"])
        #expect(!session.coach.isLoading)
    }

    // MARK: Applying

    private let removal = #"[{"runId":"r","runName":"Long Run","runDate":"2026-12-13","previousReason":"GPS"}]"#

    private func apply(_ name: String, actions: String, extra: String = "") async throws -> (AppSession, StubServer) {
        let (session, server) = StubServer.makeSession(name)
        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 1)], messages: [message("a1", "assistant", "Proposed")]))
        try await session.coach.load()
        server.set("POST /api/coach/chat/messages/a1/apply", #"{"message":\#(message("a1", "assistant", "Proposed", actions: actions))\#(extra)}"#)
        try await session.coach.apply(try #require(session.coach.messages.first))
        return (session, server)
    }

    @Test func applyingACorrectionReloadsRunsAndShoes() async throws {
        let (session, server) = try await apply("apply-runs", actions: """
        {"runCorrectionsRemoved":\(removal),"proposal":{"status":"applied","runCorrectionsRemoved":\(removal)}}
        """)
        for path in ["runs", "shoes", "reports"] { #expect(server.count("GET /api/\(path)") == 1, "\(path)") }
        #expect(server.count("GET /api/roadmaps") == 0)
        #expect(session.coach.messages.first?.actions?.proposal?.status == .applied)
    }

    @Test func applyingARoadmapReloadsRoadmaps() async throws {
        let (_, server) = try await apply(
            "apply-roadmap",
            actions: #"{"proposal":{"status":"applied","roadmap":{"isNew":true,"changeSummary":"","draft":{"title":"T","summary":""}}}}"#,
            extra: """
            ,"updatedRoadmap":{"id":"r1","createdAt":"","generatorMode":"ai","modelUsed":"m","title":"T","summary":"",
             "startDate":"2026-12-07","endDate":"2027-02-28","phases":[]}
            """
        )
        #expect(server.count("GET /api/roadmaps") == 1)
        #expect(server.count("GET /api/runs") == 0)
    }

    @Test func appliedChangesAreListedOnce() throws {
        func actions(_ status: String) throws -> CoachChatActions {
            try JSONDecoder().decode(CoachChatActions.self, from: Data("""
            {"memoriesAdded":[{"id":"m","content":"c","category":"goal","source":"coach_chat","createdAt":"","updatedAt":""}],
             "memoriesRemoved":[{"id":"x","content":"old"}],"runCorrectionsRemoved":\(removal),
             "proposal":{"status":"\(status)","runCorrectionsRemoved":\(removal)}}
            """.utf8)).excludingAppliedProposal
        }
        let applied = try actions("applied")
        #expect(applied.runCorrectionsRemoved == nil)
        // Made during the turn itself, so the proposal card doesn't list them.
        #expect(applied.memoriesAdded?.count == 1)
        #expect(applied.memoriesRemoved?.count == 1)
        #expect(try actions("pending").runCorrectionsRemoved?.count == 1)
    }

    @Test func loadFailureRecordsErrorUntilRetrySucceeds() async throws {
        let (session, server) = StubServer.makeSession("chat-load-error")
        server.set("GET /api/coach/chat", status: 503, #"{"error":"Offline"}"#)
        await #expect(throws: APIError.self) { try await session.coach.load() }
        #expect(!session.coach.hasLoaded)
        #expect(!session.coach.isLoading)
        #expect(session.coach.loadError == "Offline")

        server.set("GET /api/coach/chat", conversation("A", sessions: [chat("A", count: 2)], messages: earlier))
        try await session.coach.load()
        #expect(session.coach.hasLoaded)
        #expect(session.coach.loadError == nil)
    }

    @Test func cancelledLoadDoesNotRecordLoadError() async {
        let (session, server) = StubServer.makeSession("chat-load-cancel")
        server.fail("GET /api/coach/chat", URLError(.cancelled))
        await #expect(throws: CancellationError.self) { try await session.coach.load() }
        #expect(!session.coach.hasLoaded)
        #expect(!session.coach.isLoading)
        #expect(session.coach.loadError == nil)
    }
}
