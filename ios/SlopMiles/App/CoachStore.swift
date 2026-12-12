import Foundation
import Observation

/// Coach chat state: sessions, the open conversation, and in-flight turns.
@Observable
final class CoachStore {
    @ObservationIgnored weak var session: AppSession?

    private(set) var sessions: [CoachChatSession] = []
    private(set) var activeSessionID: String?
    private(set) var messages: [CoachChatMessage] = []
    private(set) var hasLoaded = false

    /// A turn can take minutes, during which the user can open a different conversation.
    private var pendingTurn: (sessionID: String?, text: String)?
    private var loadID: UUID?
    var pendingMessage: String? {
        pendingTurn?.sessionID == activeSessionID ? pendingTurn?.text : nil
    }
    private(set) var busyMessageIDs: Set<String> = []

    var isSending: Bool { pendingTurn != nil }
    var isLoading: Bool { loadID != nil }
    var activeSession: CoachChatSession? { sessions.first { $0.id == activeSessionID } }
    var visibleSessions: [CoachChatSession] { sessions.filter { !$0.isArchived } }
    var archivedSessions: [CoachChatSession] { sessions.filter(\.isArchived) }

    private func call<T>(_ operation: (APIClient) async throws -> T) async throws -> T {
        guard let session else { throw CancellationError() }
        return try await session.call(operation)
    }

    /// Loads a conversation (the server's default when `sessionID` is nil).
    func load(sessionID: String? = nil) async throws {
        let id = UUID()
        loadID = id
        defer { if loadID == id { loadID = nil } }
        let response = try await call { try await $0.coachChat(sessionID: sessionID ?? activeSessionID) }
        guard loadID == id else { return }
        sessions = response.sessions
        activeSessionID = response.activeSessionId
        messages = response.messages
        hasLoaded = true
    }

    func open(_ chat: CoachChatSession) async throws {
        activeSessionID = chat.id
        messages = []
        try await load(sessionID: chat.id)
    }

    /// Starts a blank conversation; the server creates the session with the first message.
    func startNewChat() {
        loadID = nil
        activeSessionID = nil
        messages = []
    }

    func send(_ text: String) async throws {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty, !isSending else { return }
        let sessionID = activeSessionID
        pendingTurn = (sessionID, message)
        defer { pendingTurn = nil }
        let reportID = session?.currentReport?.id
        do {
            let response = try await call {
                try await $0.sendCoachMessage(message, sessionID: sessionID, reportID: reportID)
            }
            sessions = response.sessions
            if activeSessionID == sessionID {
                // Invalidate a refresh that started before the turn completed.
                loadID = nil
                activeSessionID = response.session.id
                for superseded in response.supersededMessages ?? [] { replace(superseded) }
                for item in [response.userMessage, response.assistantMessage]
                    where !messages.contains(where: { $0.id == item.id }) {
                    messages.append(item)
                }
            }
            if let report = response.updatedReport { session?.replace(report) }
            if response.assistantMessage.actions?.vdotUpdated != nil { await session?.loadSettings() }
        } catch {
            // The turn may have finished on the server even if the connection dropped
            // (e.g. the app was backgrounded): reload to pick it up.
            if sessionID != nil, activeSessionID == sessionID, (try? await load(sessionID: sessionID)) != nil,
               activeSessionID == sessionID,
               messages.contains(where: { $0.role == .user && $0.content == message }) {
                return
            }
            throw error
        }
    }

    func apply(_ message: CoachChatMessage) async throws {
        busyMessageIDs.insert(message.id)
        defer { busyMessageIDs.remove(message.id) }
        let response = try await call { try await $0.applyProposal(messageID: message.id) }
        replace(response.message)
        if let report = response.updatedReport { session?.replace(report) }
        if response.message.actions?.proposal?.racesAdded != nil
            || response.message.actions?.proposal?.racesUpdated != nil
            || response.message.actions?.proposal?.racesRemoved != nil {
            await session?.loadRaces()
        }
        if response.autoAmendmentStarted == true { session?.watchGeneration() }
    }

    func discard(_ message: CoachChatMessage) async throws {
        busyMessageIDs.insert(message.id)
        defer { busyMessageIDs.remove(message.id) }
        replace(try await call { try await $0.discardProposal(messageID: message.id) })
    }

    func setArchived(_ chat: CoachChatSession, archived: Bool) async throws {
        sessions = try await call { try await $0.setSessionArchived(id: chat.id, archived: archived) }
        if archived, chat.id == activeSessionID { startNewChat() }
    }

    func rename(_ chat: CoachChatSession, to title: String) async throws {
        sessions = try await call { try await $0.renameSession(id: chat.id, title: title) }
    }

    func delete(_ chat: CoachChatSession) async throws {
        sessions = try await call { try await $0.deleteSession(id: chat.id) }
        if chat.id == activeSessionID { startNewChat() }
    }

    private func replace(_ message: CoachChatMessage) {
        if let index = messages.firstIndex(where: { $0.id == message.id }) {
            messages[index] = message
        }
    }
}
