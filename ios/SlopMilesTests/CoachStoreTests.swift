import Foundation
import Testing
@testable import SlopMiles

/// Hold A's reply until the user has opened B.
private nonisolated final class ChatProtocol: URLProtocol, @unchecked Sendable {
    static let started = AsyncStream<Void>.makeStream()
    static let release = AsyncStream<Void>.makeStream()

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
