import Foundation
import Observation

/// Coach chat state: sessions, the open conversation, and in-flight turns.
@Observable
final class CoachStore {
    @ObservationIgnored weak var session: AppSession?

    private(set) var sessions: [CoachChatSession] = [] {
        didSet { followPendingSummaries() }
    }
    private(set) var activeSessionID: String?
    private(set) var messages: [CoachChatMessage] = []
    private(set) var hasLoaded = false
    /// Why the last conversation load failed, shown inline until a load succeeds.
    private(set) var loadError: String?

    /// A turn can take minutes, during which the user can open a different conversation.
    private var pendingTurn: (id: String, sessionID: String?, text: String)?
    /// What the coach is doing for the pending turn: nil until the server has it (older ones never do).
    private var progress: CoachTurnProgress?
    private(set) var isStopping = false
    private var loadID: UUID?
    /// Reloads the list while the server is still writing a title or reply summary.
    @ObservationIgnored private var summaryRefresh: Task<Void, Never>?
    var pendingMessage: String? {
        pendingTurn?.sessionID == activeSessionID ? pendingTurn?.text : nil
    }
    /// Progress of the open conversation's turn. There is nothing to stop while this is nil.
    var pendingProgress: CoachTurnProgress? { pendingMessage == nil ? nil : progress }
    /// The first message of a new conversation that the coach is still answering.
    var pendingNewChatText: String? {
        guard let pendingTurn, pendingTurn.sessionID == nil else { return nil }
        return pendingTurn.text
    }
    /// The conversation whose reply is on its way (nil for none, or a new one).
    var replyingSessionID: String? { pendingTurn?.sessionID }

    /// Unsent text: a new conversation's (the list's box) under `newChatDraftKey`, others under their ID.
    var drafts: [String: String] = [:]
    static let newChatDraftKey = "new"
    /// A first message written on the list, sent by the new conversation once it is on screen.
    var queuedNewChatMessage: String?
    private(set) var busyMessageIDs: Set<String> = []
    /// A conversation to open, from a tapped notification; consumed by `CoachView`.
    var requestedSessionID: String?
    /// The windows showing a conversation right now. A reply counts as read once it's in one.
    @ObservationIgnored private var windowsShowingThread: Set<UUID> = []

    var isSending: Bool { pendingTurn != nil }
    var isLoading: Bool { loadID != nil }
    var activeSession: CoachChatSession? { sessions.first { $0.id == activeSessionID } }
    /// A reply is waiting that hasn't been on screen, on any device.
    var hasUnread: Bool { sessions.contains { $0.unread == true } }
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
        loadError = nil
        defer { if loadID == id { loadID = nil } }
        do {
            let response = try await call { try await $0.coachChat(sessionID: sessionID ?? activeSessionID) }
            guard loadID == id else { return }
            sessions = response.sessions
            activeSessionID = response.activeSessionId
            messages = response.messages
            hasLoaded = true
            loadError = nil
            markShownConversationRead()
        } catch where error.isCancellation {
            throw CancellationError()
        } catch {
            if loadID == id { loadError = error.localizedDescription }
            throw error
        }
    }

    /// Reloads the open conversation, or only the list while a new one is being composed.
    func refresh() async throws {
        guard hasLoaded, activeSessionID == nil else { return try await load() }
        let id = UUID()
        loadID = id
        defer { if loadID == id { loadID = nil } }
        let response = try await call { try await $0.coachChat(sessionID: nil) }
        guard loadID == id else { return }
        sessions = response.sessions
    }

    /// Reloads only the list, to learn about replies without opening the chat. Fails quietly:
    /// older servers don't have it.
    func refreshSessions() async {
        guard !isSending, !isLoading,
              let latest = try? await call({ try await $0.coachSessions() }),
              !isSending, !isLoading else { return }
        sessions = latest
        if let open = activeSession, !messages.isEmpty, isBehind(open) {
            // Continued on another device: show what was added there.
            try? await load(sessionID: open.id)
        } else {
            markShownConversationRead()
        }
    }

    /// The open conversation has messages on the server that aren't shown here yet.
    func isBehind(_ chat: CoachChatSession) -> Bool { messages.count < chat.messageCount }

    func setThreadShown(_ shown: Bool, in window: UUID) {
        if shown { windowsShowingThread.insert(window) } else { windowsShowingThread.remove(window) }
        markShownConversationRead()
    }

    /// Marks the open conversation read while it is on screen. Call after changing `sessions` or
    /// `messages`, before returning to the run loop, so a reply being read never flashes a dot.
    private func markShownConversationRead() {
        guard !windowsShowingThread.isEmpty, !messages.isEmpty, let id = activeSessionID,
              let index = sessions.firstIndex(where: { $0.id == id }), sessions[index].unread == true,
              !isBehind(sessions[index])
        else { return }
        sessions[index].unread = nil
        Task {
            // If this fails the server still has it unread, and the next load shows that.
            try? await call { try await $0.markSessionRead(id: id) }
            await PushRegistrar.removeDelivered(tag: "slopmiles-chat-\(id)")
        }
    }

    /// The server writes a long reply's list summary (and sometimes the title) after the reply,
    /// and always finishes or gives up within a couple of minutes: reload the list until it has.
    private func followPendingSummaries() {
        guard sessions.contains(where: { $0.summaryPending == true }) else {
            summaryRefresh?.cancel()
            summaryRefresh = nil
            return
        }
        guard summaryRefresh == nil else { return }
        summaryRefresh = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, !Task.isCancelled else { return }
            self.summaryRefresh = nil
            // A turn in flight returns the newer list itself.
            guard !self.isSending,
                  let response = try? await self.call({ try await $0.coachChat(sessionID: nil) }),
                  !Task.isCancelled, !self.isSending else { return }
            self.sessions = response.sessions
            self.markShownConversationRead()
        }
    }

    func open(_ chat: CoachChatSession) async throws {
        try await open(sessionID: chat.id)
    }

    /// Opens a conversation, or reloads it when it is already open.
    func open(sessionID: String) async throws {
        if activeSessionID != sessionID {
            activeSessionID = sessionID
            messages = []
        }
        try await load(sessionID: sessionID)
    }

    /// Starts a blank conversation; the server creates the session with the first message.
    func startNewChat() {
        loadID = nil
        activeSessionID = nil
        messages = []
        if hasLoaded { loadError = nil }
    }

    func send(_ text: String) async throws {
        let message = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty, !isSending else { return }
        let actions = try await runTurn(message)
        await reload(after: actions)
    }

    /// Sends a message and shows the reply. Returns what the coach changed during the turn.
    private func runTurn(_ message: String) async throws -> CoachChatActions? {
        let sessionID = activeSessionID
        let baseline = TurnBaseline(
            sessionID: sessionID,
            // The list still knows the count when opening the conversation failed.
            messageCount: max(messages.count, activeSession?.messageCount ?? 0),
            knownSessionIDs: hasLoaded ? Set(sessions.map(\.id)) : nil
        )
        let turnID = UUID().uuidString
        pendingTurn = (turnID, sessionID, message)
        let following = Task { [weak self] in await self?.followTurn(turnID) }
        defer {
            following.cancel()
            pendingTurn = nil
            progress = nil
            isStopping = false
        }
        do {
            let response = try await call {
                try await $0.sendCoachMessage(message, sessionID: sessionID, turnID: turnID)
            }
            sessions = response.sessions
            if activeSessionID == sessionID {
                // Invalidate a refresh that started before the turn completed.
                loadID = nil
                activeSessionID = response.session.id
                hasLoaded = true
                loadError = nil
                for superseded in response.supersededMessages ?? [] { replace(superseded) }
                for item in [response.userMessage, response.assistantMessage]
                    where !messages.contains(where: { $0.id == item.id }) {
                    messages.append(item)
                }
                markShownConversationRead()
            }
            if let report = response.updatedReport { session?.replace(report) }
            return response.assistantMessage.actions
        } catch let error as APIError where error.isTurnStopped {
            // The server saved nothing. Not a failure to report, but the message goes back in the box.
            throw CancellationError()
        } catch {
            // The turn may have finished on the server even if the connection dropped
            // (e.g. the app was backgrounded): pick it up from there.
            guard let recovered = try? await recoverTurn(message, since: baseline) else { throw error }
            sessions = recovered.chat.sessions
            if activeSessionID == sessionID {
                loadID = nil
                activeSessionID = recovered.chat.activeSessionId
                messages = recovered.chat.messages
                hasLoaded = true
                loadError = nil
                markShownConversationRead()
            }
            return recovered.actions
        }
    }

    private func followTurn(_ id: String) async {
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(700))
            // A missed update doesn't matter: the reply comes with the message's own request.
            guard let latest = try? await call({ try await $0.coachTurn(id: id) }),
                  !Task.isCancelled, pendingTurn?.id == id else { continue }
            progress = latest
        }
    }

    /// Stops the reply on its way. When it is already being saved, it shows as usual.
    func stopTurn() async throws {
        guard let id = pendingTurn?.id, !isStopping else { return }
        isStopping = true
        do {
            try await call { try await $0.stopCoachTurn(id: id) }
        } catch {
            if pendingTurn?.id == id { isStopping = false }
            throw error
        }
    }

    /// What the app knew before sending, so an older message with the same text isn't mistaken
    /// for the one just sent.
    private struct TurnBaseline {
        var sessionID: String?
        var messageCount: Int
        /// Nil when conversations never loaded, so a new one can't be told apart.
        var knownSessionIDs: Set<String>?
    }

    /// Finds the finished turn for `message` on the server, if there is one.
    private func recoverTurn(
        _ message: String,
        since baseline: TurnBaseline
    ) async throws -> (chat: CoachChatResponse, actions: CoachChatActions?)? {
        func finished(_ chat: CoachChatResponse, after count: Int) -> (chat: CoachChatResponse, actions: CoachChatActions?)? {
            let new = chat.messages.dropFirst(count)
            guard let sent = new.lastIndex(where: { $0.role == .user && $0.content == message }) else { return nil }
            return (chat, new[sent...].first { $0.role == .assistant }?.actions)
        }

        if let sessionID = baseline.sessionID {
            let chat = try await call { try await $0.coachChat(sessionID: sessionID) }
            // The server answers with its default conversation if this one is gone.
            guard chat.activeSessionId == sessionID else { return nil }
            return finished(chat, after: baseline.messageCount)
        }

        // The server created the conversation with this message, so look for one that wasn't there.
        guard let known = baseline.knownSessionIDs else { return nil }
        let latest = try await call { try await $0.coachChat(sessionID: nil) }
        for candidate in latest.sessions where !known.contains(candidate.id) {
            let chat = latest.activeSessionId == candidate.id
                ? latest
                : try await call { try await $0.coachChat(sessionID: candidate.id) }
            guard chat.activeSessionId == candidate.id,
                  chat.messages.first(where: { $0.role == .user })?.content == message else { continue }
            return finished(chat, after: 0)
        }
        return nil
    }

    /// Reloads what the coach's changes touched outside the chat.
    private func reload(after actions: CoachChatActions?) async {
        guard let session, let actions else { return }
        // Amending a review syncs runs first, and can set VDOT.
        let amended = actions.reviewAmended != nil
        let correctedRuns = actions.changedRunCorrections || amended
        if actions.vdotUpdated != nil || amended { await session.loadSettings() }
        if correctedRuns || actions.changedRunNotes { try? await session.loadRuns() }
        if correctedRuns {
            await session.loadShoes()
            await session.loadReports()
        }
    }

    func apply(_ message: CoachChatMessage) async throws {
        busyMessageIDs.insert(message.id)
        defer { busyMessageIDs.remove(message.id) }
        let response = try await call { try await $0.applyProposal(messageID: message.id) }
        replace(response.message)
        if let report = response.updatedReport { session?.replace(report) }
        if response.autoAmendmentStarted == true { session?.watchGeneration() }
        let actions = response.message.actions
        if actions?.proposal?.racesAdded != nil
            || actions?.proposal?.racesUpdated != nil
            || actions?.proposal?.racesRemoved != nil {
            await session?.loadRaces()
        }
        if response.updatedRoadmap != nil { await session?.loadRoadmaps() }
        await reload(after: actions)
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
