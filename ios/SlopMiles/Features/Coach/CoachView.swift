import SwiftUI

/// The Chat tab: the conversation list, with the open conversation beside it where there is room
/// (iPad) and pushed on top of it otherwise. What's open and what's typed live in `CoachStore`, so
/// both survive a change of width.
struct CoachView: View {
    @State private var showingThread = false
    @State private var isSplit = UIDevice.current.userInterfaceIdiom == .pad

    @Environment(CoachStore.self) private var coach

    var body: some View {
        Group {
            if isSplit {
                HStack(spacing: 0) {
                    ChatListView(showingThread: $showingThread)
                        .frame(width: 300)
                    Hairline(vertical: true)
                        .ignoresSafeArea(edges: .bottom)
                    if coach.hasLoaded {
                        ChatThreadView()
                    } else {
                        // The list shows the loading state, or why it failed.
                        Color.clear
                    }
                }
                .slopScreenBackground()
            } else {
                NavigationStack {
                    ChatListView(showingThread: $showingThread)
                        .clearsWindowControls()
                        .navigationDestination(isPresented: $showingThread) {
                            ChatThreadView()
                        }
                }
            }
        }
        .measuresSplit($isSplit)
        .onChange(of: coach.requestedSessionID, initial: true) { _, id in
            guard let id else { return }
            coach.requestedSessionID = nil
            Task {
                // Loaded first: a thread pushed while its messages arrive ends up scrolled short of
                // the newest one. A failure shows in the conversation, with a way to retry.
                try? await coach.open(sessionID: id)
                showingThread = true
            }
        }
    }
}

// MARK: - Conversation list

/// Every conversation, newest first. On its own it has a box at the bottom that starts a new one;
/// beside a conversation, a button does.
private struct ChatListView: View {
    @Binding var showingThread: Bool

    @Environment(CoachStore.self) private var coach
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.isSplit) private var isSplit

    @State private var renaming: CoachChatSession?
    @State private var newTitle = ""
    @State private var deleting: CoachChatSession?
    @State private var filter: SessionFilter = .active
    @State private var error: ErrorMessage?
    @FocusState private var inputFocused: Bool

    private var draft: Binding<String> {
        Binding(
            get: { coach.drafts[CoachStore.newChatDraftKey, default: ""] },
            set: { coach.drafts[CoachStore.newChatDraftKey] = $0 }
        )
    }

    var body: some View {
        content
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if !isSplit {
                    ChatComposer(
                        text: draft,
                        placeholder: "Start a new chat...",
                        canSend: !coach.isSending && coach.hasLoaded,
                        focused: $inputFocused,
                        send: send
                    )
                }
            }
            .slopScreenBackground()
            // The tab already says where this is; the title names the back button.
            .navigationTitle("Chat")
            .toolbar(.hidden, for: .navigationBar)
            // With the bar hidden, the soft top edge effect would blur the list's own "Chat" title.
            .scrollEdgeEffectHidden(true, for: .top)
            .task {
                if !coach.hasLoaded {
                    try? await coach.load()
                }
            }
            .refreshable {
                if coach.hasLoaded {
                    await $error.capture("Couldn't load chat") { try await coach.refresh() }
                } else {
                    try? await coach.load()
                }
            }
            .alert("Rename Conversation", isPresented: Binding(
                get: { renaming != nil },
                set: { if !$0 { renaming = nil } }
            )) {
                TextField("Title", text: $newTitle)
                Button("Cancel", role: .cancel) {}
                Button("Rename") {
                    guard let chat = renaming, let title = newTitle.nonEmpty else { return }
                    Task { await $error.capture("Couldn't rename") { try await coach.rename(chat, to: title) } }
                }
            }
            .errorAlert($error)
    }

    @ViewBuilder
    private var content: some View {
        if !coach.hasLoaded {
            ScrollView {
                if let loadError = coach.loadError, !coach.isLoading {
                    MascotEmptyState(String(localized: "Couldn't load chat"), message: loadError) {
                        Button("Try Again") {
                            Task { try? await coach.load() }
                        }
                        .buttonStyle(AccentButtonStyle(fullWidth: false))
                    }
                    .padding(.top, 40)
                } else {
                    LoadingView(title: "Loading conversations…")
                        .frame(height: 260)
                }
            }
            .onTapGesture { inputFocused = false }
        } else if coach.sessions.isEmpty, coach.pendingNewChatText == nil, !isSplit {
            ScrollView {
                ChatGreeting { suggestion in
                    draft.wrappedValue = suggestion
                    inputFocused = true
                }
                .padding(16)
            }
            // Not simultaneous, so a starter's tap focuses the box instead of also dismissing it.
            .onTapGesture { inputFocused = false }
        } else {
            // A plain list: full-width rows on the page with hairlines between, no cards.
            List {
                title
                    .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 6, trailing: isSplit ? 8 : 20))
                    .listRowSeparator(.hidden)
                    .listRowBackground(theme.ground)
                // Like the web list: Active and Archived filters, once anything is archived.
                if !coach.archivedSessions.isEmpty {
                    filterPills
                        .listRowInsets(EdgeInsets(top: 4, leading: 20, bottom: 8, trailing: 20))
                        .listRowSeparator(.hidden)
                        .listRowBackground(theme.ground)
                }
                if filter == .active, let pending = coach.pendingNewChatText {
                    Section {
                        Button {
                            // Showing the new conversation means none other is open.
                            if coach.activeSessionID != nil { coach.startNewChat() }
                            showingThread = true
                        } label: {
                            rowLabel(
                                title: String(localized: "New conversation"),
                                preview: pending,
                                detail: nil,
                                replying: true
                            )
                        }
                        .buttonStyle(.plain)
                        .modifier(ChatRowStyle(isSelected: isSplit && coach.activeSessionID == nil))
                    }
                }
                Section {
                    let shown = filter == .archived ? coach.archivedSessions : coach.visibleSessions
                    ForEach(shown) { chat in
                        row(chat)
                    }
                    if shown.isEmpty, coach.pendingNewChatText == nil || filter == .archived {
                        Text(filter == .archived
                             ? "No archived conversations."
                             : coach.archivedSessions.isEmpty
                             ? "No conversations yet."
                             : "No active conversations. Check Archived for older chats.")
                            .bodyFont(12)
                            .foregroundStyle(SlopTheme.muted)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 20)
                            .listRowSeparator(.hidden)
                            .listRowBackground(theme.ground)
                    }
                }
            }
            .listStyle(.plain)
            .listSectionSeparator(.hidden)
            // Simultaneous so rows still open their conversations; a plain tap gesture swallows them.
            .simultaneousGesture(TapGesture().onEnded { inputFocused = false })
            .onChange(of: coach.archivedSessions.isEmpty) { _, empty in
                // With nothing archived the pills go away, so show the active list again.
                if empty { filter = .active }
            }
        }
    }

    private var title: some View {
        HStack(spacing: 0) {
            Text("Chat")
                .displayFont(28)
                .foregroundStyle(SlopTheme.ink)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            if isSplit {
                Button {
                    coach.startNewChat()
                } label: {
                    Image(systemName: "square.and.pencil")
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(theme.accent)
                        .frame(width: 44, height: 44)
                        .contentShape(.rect)
                        .pointerHighlight(cornerRadius: 10)
                }
                .buttonStyle(.plain)
                .disabled(coach.activeSessionID == nil)
                .opacity(coach.activeSessionID == nil ? 0.4 : 1)
                .accessibilityLabel("New chat")
            }
        }
    }

    private enum SessionFilter { case active, archived }

    /// The web list's `Active (3)` / `Archived (1)` pills.
    private var filterPills: some View {
        HStack(spacing: 6) {
            filterPill(.active, title: "Active (\(coach.visibleSessions.count))", systemImage: nil)
            filterPill(.archived, title: "Archived (\(coach.archivedSessions.count))", systemImage: "archivebox")
            Spacer(minLength: 0)
        }
    }

    private func filterPill(_ value: SessionFilter, title: LocalizedStringKey, systemImage: String?) -> some View {
        let selected = filter == value
        return Button {
            withAnimation(.snappy(duration: 0.2)) { filter = value }
        } label: {
            HStack(spacing: 4) {
                if let systemImage {
                    Image(systemName: systemImage).font(.system(size: 11, weight: .semibold))
                }
                Text(title).bodyFont(12, weight: .bold)
            }
            .foregroundStyle(selected ? theme.ground : SlopTheme.secondary)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .background(selected ? SlopTheme.ink : .clear, in: .rect(cornerRadius: 8))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// Opens a new conversation, which sends the message itself so a failure shows there.
    private func send() {
        guard let text = draft.wrappedValue.nonEmpty, !coach.isSending else { return }
        draft.wrappedValue = ""
        coach.startNewChat()
        coach.queuedNewChatMessage = text
        showingThread = true
    }

    private func open(_ chat: CoachChatSession) {
        showingThread = true
        // A conversation whose reply is still coming is already open.
        guard chat.id != coach.activeSessionID || coach.messages.isEmpty || coach.isBehind(chat) else { return }
        Task { try? await coach.open(chat) }
    }

    private func row(_ chat: CoachChatSession) -> some View {
        Button {
            open(chat)
        } label: {
            rowLabel(
                title: chat.title,
                preview: chat.lastMessagePreview,
                detail: DateFormatting.relative(chat.updatedAt),
                replying: coach.replyingSessionID == chat.id,
                unread: chat.unread == true
            )
        }
        .buttonStyle(.plain)
        .foregroundStyle(SlopTheme.ink)
        .modifier(ChatRowStyle(isSelected: isSplit && chat.id == coach.activeSessionID))
        .accessibilityAddTraits(isSplit && chat.id == coach.activeSessionID ? .isSelected : [])
        .swipeActions {
            // Not `role: .destructive`, which removes the row before the deletion is confirmed.
            Button("Delete", systemImage: "trash") { deleting = chat }
                .tint(.red)
            archiveButton(chat)
                .tint(.indigo)
        }
        // Archive and Delete are swipe actions; a long press offers them too, with Rename.
        .contextMenu {
            renameButton(chat)
            archiveButton(chat)
            Button("Delete", systemImage: "trash", role: .destructive) { deleting = chat }
        }
        .confirmationDialog(
            "Delete this conversation?",
            isPresented: Binding(get: { deleting?.id == chat.id }, set: { if !$0 { deleting = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete Conversation", role: .destructive) {
                Task { await $error.capture("Couldn't delete conversation") { try await coach.delete(chat) } }
            }
        } message: {
            Text("“\(chat.title)” and its messages are permanently deleted. Archive it instead to keep them.")
        }
    }

    private func rowLabel(title: String, preview: String?, detail: String?, replying: Bool, unread: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                Text(title).bodyFont(15, weight: .bold).lineLimit(1)
                Spacer(minLength: 0)
                if replying {
                    HStack(spacing: 4) {
                        ProgressView().controlSize(.mini)
                        Text("Replying").bodyFont(11, weight: .bold)
                    }
                    .foregroundStyle(theme.accent)
                } else if unread {
                    UnreadDot(label: "New reply")
                }
            }
            if let preview {
                Text(preview).bodyFont(13).foregroundStyle(SlopTheme.muted).lineLimit(2)
            }
            if let detail {
                Text(detail)
                    .bodyFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.faint)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
    }

    private func renameButton(_ chat: CoachChatSession) -> some View {
        Button("Rename", systemImage: "pencil") {
            newTitle = chat.title
            renaming = chat
        }
    }

    private func archiveButton(_ chat: CoachChatSession) -> some View {
        Button(chat.isArchived ? "Unarchive" : "Archive", systemImage: "archivebox") {
            Task { await $error.capture("Couldn't archive conversation") { try await coach.setArchived(chat, archived: !chat.isArchived) } }
        }
    }
}

/// A conversation's row on the page ground, filled like the other lists' when it is open beside it.
private struct ChatRowStyle: ViewModifier {
    let isSelected: Bool
    @Environment(\.slop) private var theme

    func body(content: Content) -> some View {
        content
            .listRowInsets(EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20))
            .listRowSeparatorTint(SlopTheme.border)
            .listRowSeparator(isSelected ? .hidden : .automatic)
            .listRowBackground(
                RoundedRectangle(cornerRadius: 10)
                    .fill(isSelected ? theme.softTint : .clear)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(theme.ground)
            )
    }
}

// MARK: - Conversation

/// One conversation, beside the list or pushed over it with a back button that returns to it.
private struct ChatThreadView: View {
    @Environment(CoachStore.self) private var coach
    @Environment(\.dismiss) private var dismiss
    @Environment(\.isSplit) private var isSplit

    @Environment(\.scenePhase) private var scenePhase

    @State private var error: ErrorMessage?
    /// Identifies this window's thread to `CoachStore`, which marks replies read while one is shown.
    @State private var threadID = UUID()
    @State private var isOnScreen = false
    @FocusState private var inputFocused: Bool

    private let bottomID = "bottom"
    /// The widest a conversation gets, so replies stay readable.
    static let maxWidth: CGFloat = 720

    private var title: String { coach.activeSession?.title ?? String(localized: "New conversation") }

    /// A new conversation shares its draft with the list's box.
    private var draftKey: String { coach.activeSessionID ?? CoachStore.newChatDraftKey }

    private var draft: Binding<String> {
        let key = draftKey
        return Binding(
            get: { coach.drafts[key, default: ""] },
            set: { coach.drafts[key] = $0 }
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            // Beside the list there is no navigation bar to name the conversation.
            if isSplit { header }
            thread
        }
        .slopScreenBackground()
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .onChange(of: coach.activeSessionID) { old, new in
            // Archived or deleted from elsewhere: there is nothing left to show here.
            if !isSplit, old != nil, new == nil, coach.pendingMessage == nil { dismiss() }
        }
        .onAppear {
            isOnScreen = true
            coach.setThreadShown(scenePhase == .active, in: threadID)
        }
        .onDisappear {
            isOnScreen = false
            coach.setThreadShown(false, in: threadID)
        }
        .onChange(of: scenePhase) { _, phase in
            coach.setThreadShown(isOnScreen && phase == .active, in: threadID)
        }
        .errorAlert($error)
    }

    private var header: some View {
        Text(title)
            .displayFont(16)
            .foregroundStyle(SlopTheme.ink)
            .lineLimit(1)
            .padding(.horizontal, 24)
            .frame(maxWidth: .infinity, minHeight: 52)
            .overlay(alignment: .bottom) { Hairline() }
            .accessibilityAddTraits(.isHeader)
    }

    private var thread: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 24) {
                    if coach.messages.isEmpty, coach.pendingMessage == nil {
                        if coach.isLoading {
                            LoadingView(title: "Loading conversation…")
                                .frame(height: 260)
                        } else if coach.activeSessionID != nil, let loadError = coach.loadError {
                            MascotEmptyState(String(localized: "Couldn't load chat"), message: loadError) {
                                Button("Try Again") {
                                    Task { try? await coach.load() }
                                }
                                .buttonStyle(AccentButtonStyle(fullWidth: false))
                            }
                        } else {
                            ChatGreeting { suggestion in
                                draft.wrappedValue = suggestion
                                inputFocused = true
                            }
                        }
                    }
                    ForEach(coach.messages) { message in
                        MessageView(message: message, error: $error)
                            .id(message.id)
                    }
                    if let pending = coach.pendingMessage {
                        VStack(alignment: .trailing, spacing: 4) {
                            UserBubble(text: pending)
                            Text(coach.pendingProgress == nil ? "Sending..." : "Sent")
                                .bodyFont(10, weight: .medium)
                                .foregroundStyle(SlopTheme.faint)
                                .padding(.horizontal, 4)
                        }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        if let text = coach.pendingProgress?.text.nonEmpty {
                            MarkdownView(text)
                                .equatable()
                                .bodyFont(14)
                                .foregroundStyle(SlopTheme.ink)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        ThinkingIndicator(activity: coach.pendingProgress?.activity, isStopping: coach.isStopping)
                    }
                    Color.clear.frame(height: 1).id(bottomID)
                }
                .padding(.horizontal, isSplit ? 24 : 16)
                .padding(.vertical, 24)
                .frame(maxWidth: Self.maxWidth)
                .frame(maxWidth: .infinity)
            }
            // A short conversation starts at the top beside the list, and by the box on a phone.
            .defaultScrollAnchor(.bottom)
            .defaultScrollAnchor(isSplit ? .top : .bottom, for: .alignment)
            .scrollDismissesKeyboard(.interactively)
            // Tapping the conversation puts the keyboard away; buttons and starters keep their taps.
            .onTapGesture { inputFocused = false }
            .onChange(of: ThreadContent(coach)) { old, new in
                if new.continues(old) {
                    withAnimation { proxy.scrollTo(bottomID, anchor: .bottom) }
                } else {
                    proxy.scrollTo(bottomID, anchor: .bottom)
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                ChatComposer(
                    text: draft,
                    placeholder: "Message Coach...",
                    canSend: !coach.isSending && !coach.isLoading,
                    focused: $inputFocused,
                    send: { sendDraft() },
                    stop: coach.pendingProgress == nil ? nil : { stop() },
                    isStopping: coach.isStopping
                )
            }
        }
        .task {
            if let queued = coach.queuedNewChatMessage {
                coach.queuedNewChatMessage = nil
                send(queued)
            }
        }
        .refreshable {
            await $error.capture("Couldn't load chat") { try await coach.refresh() }
        }
    }

    private func sendDraft() {
        guard let text = draft.wrappedValue.nonEmpty else { return }
        draft.wrappedValue = ""
        send(text)
    }

    private func stop() {
        Task { await $error.capture("Couldn't stop the reply") { try await coach.stopTurn() } }
    }

    /// Sends `text`, putting it back in the box if the coach never got it.
    private func send(_ text: String) {
        let sessionID = coach.activeSessionID
        let key = draftKey
        Task {
            await $error.capture("Your coach couldn't reply") {
                do {
                    try await coach.send(text)
                } catch {
                    if coach.activeSessionID == sessionID, coach.drafts[key, default: ""].isEmpty {
                        coach.drafts[key] = text
                    }
                    throw error
                }
            }
        }
    }
}

/// What the thread shows, to tell a message joining the conversation on screen (scroll to it) from
/// another conversation loading (start at its end, without scrolling through it).
private struct ThreadContent: Equatable {
    var sessionID: String?
    var messageCount: Int
    var pendingMessage: String?

    init(_ coach: CoachStore) {
        sessionID = coach.activeSessionID
        messageCount = coach.messages.count
        pendingMessage = coach.pendingMessage
    }

    func continues(_ old: ThreadContent) -> Bool {
        // A new conversation gets its ID along with the first reply.
        if old.sessionID == nil { return sessionID == nil || (old.pendingMessage != nil && messageCount > 0) }
        // Opening a conversation empties the thread until its messages load.
        return sessionID == old.sessionID && old.messageCount > 0
    }
}

// MARK: - Shared pieces

/// The greeting and starter prompts for an empty chat. Starters fill the box rather than sending,
/// so they can be edited first (`CHAT_STARTER_PROMPTS`).
private struct ChatGreeting: View {
    let pick: (String) -> Void

    @Environment(AppSession.self) private var session

    var body: some View {
        VStack(spacing: 0) {
            MascotTile(size: 64)
                .padding(.bottom, 16)
            Text("Hey \(session.settings?.athlete.name.nonEmpty ?? String(localized: "Runner")) — how are the legs?")
                .displayFont(20)
                .multilineTextAlignment(.center)
            Text("Ask about your plan, report how a run felt, or request a change.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
                .multilineTextAlignment(.center)
                .padding(.top, 6)
            VStack(spacing: 8) {
                ForEach(suggestions, id: \.self) { suggestion in
                    Button {
                        pick(suggestion)
                    } label: {
                        Text(suggestion)
                            .bodyFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.body)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.top, 20)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 24)
    }

    private var suggestions: [String] {
        [
            String(localized: "How should I approach this week?"),
            String(localized: "My legs feel heavy today. Should I adjust?"),
            String(localized: "I can't run tomorrow. Can we move the workout?"),
            String(localized: "What pace should my easy runs be?"),
        ]
    }
}

/// The message box, as one card: the text on top, then the chat model and the send button.
private struct ChatComposer: View {
    @Binding var text: String
    let placeholder: LocalizedStringKey
    let canSend: Bool
    var focused: FocusState<Bool>.Binding
    let send: () -> Void
    /// Set while a reply is on its way: the send button becomes a stop button.
    var stop: (() -> Void)?
    var isStopping = false

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.isSplit) private var isSplit

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(placeholder, text: $text, axis: .vertical)
                .lineLimit(1...6)
                .focused(focused)
                .bodyFont(16)
                .padding(.horizontal, 4)
                .padding(.top, 4)

            HStack(spacing: 8) {
                if let settings = session.settings {
                    ProviderModelMenu(settings: settings, task: .chat)
                }

                Spacer(minLength: 0)

                let enabled = stop == nil ? canSend && text.nonEmpty != nil : !isStopping
                Button(action: stop ?? send) {
                    Image(systemName: stop == nil ? "arrow.up" : "stop.fill")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 36, height: 36)
                        .background(theme.accentSolid, in: .circle)
                }
                .buttonStyle(.plain)
                .disabled(!enabled)
                .opacity(enabled ? 1 : 0.45)
                .keyboardShortcut(stop == nil ? .return : .init("."))
                .accessibilityLabel(stop == nil ? "Send" : "Stop Reply")
            }
        }
        .padding(10)
        .background(theme.panel, in: .rect(cornerRadius: 22, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(focused.wrappedValue ? theme.accent : SlopTheme.inputBorder, lineWidth: 1)
        )
        .padding(.horizontal, isSplit ? 20 : 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .frame(maxWidth: ChatThreadView.maxWidth)
        .frame(maxWidth: .infinity)
        .background(theme.ground)
        .animation(.snappy(duration: 0.2), value: focused.wrappedValue)
    }
}

// MARK: - Messages

private struct UserBubble: View {
    let text: String
    @Environment(\.slop) private var theme

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            Text(text)
                .bodyFont(14)
                .lineSpacing(3)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .foregroundStyle(.white)
                .background(theme.accentSolid, in: .rect(cornerRadius: 16))
                .textSelection(.enabled)
        }
    }
}

private struct ThinkingIndicator: View {
    let activity: String?
    let isStopping: Bool
    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 10) {
            MascotTile(size: 24)
            ProgressView()
                .controlSize(.small)
                .tint(theme.accent)
            label
                .bodyFont(12, weight: .semibold)
                .foregroundStyle(SlopTheme.secondary)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
    }

    private var label: Text {
        if isStopping { return Text("Stopping…") }
        if let activity { return Text(verbatim: "\(activity)…") }
        return Text("Coach is lacing up a reply…")
    }
}

private struct MessageView: View {
    let message: CoachChatMessage
    @Binding var error: ErrorMessage?

    var body: some View {
        VStack(alignment: message.role == .user ? .trailing : .leading, spacing: 6) {
            switch message.role {
            case .user:
                UserBubble(text: message.content)
            case .assistant:
                VStack(alignment: .leading, spacing: 14) {
                    MarkdownView(message.content)
                        .equatable()
                        .bodyFont(14)
                        .foregroundStyle(SlopTheme.ink)
                    if let actions = message.actions {
                        ActionsSummary(actions: actions.excludingAppliedProposal)
                        if let proposal = actions.proposal {
                            ProposalCard(message: message, proposal: proposal, error: $error)
                        }
                    }
                }
            }
            if let date = DateFormatting.parseTimestamp(message.createdAt) {
                Text(date.formatted(.dateTime.month(.abbreviated).day().hour().minute()))
                    .bodyFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.faint)
                    .padding(.horizontal, message.role == .user ? 4 : 0)
            }
        }
        .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
    }
}

/// A `rounded-xl border border-l-3` callout card, tinted by status.
private struct TintedCard<Content: View>: View {
    let hue: Hue?
    @ViewBuilder var content: Content
    @Environment(\.slop) private var theme

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 12)
        VStack(alignment: .leading, spacing: 8) { content }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(hue.map { Color(light: $0.c50, dark: $0.c900, lightAlpha: 0.55, darkAlpha: 0.3) } ?? theme.panel, in: shape)
            .overlay(alignment: .leading) {
                UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 12)
                    .fill(hue.map { Color(light: $0.c500, dark: $0.c400) } ?? Color(hex: Hue.stone.c400))
                    .frame(width: 3)
            }
            .overlay(shape.strokeBorder(hue.map { Color(light: $0.c300, dark: $0.c500, lightAlpha: 0.6, darkAlpha: 0.25) } ?? SlopTheme.border))
            .clipShape(shape)
    }
}

/// Changes the coach made that aren't listed on a proposal card.
private struct ActionsSummary: View {
    let actions: CoachChatActions

    private var lines: [(String, String)] {
        var lines: [(String, String)] = []
        for change in actions.updatedWorkouts ?? [] {
            lines.append(("calendar", "\(change.dayOfWeek): \(change.changeSummary)"))
        }
        for memory in actions.memoriesAdded ?? [] {
            lines.append(("brain", String(localized: "Remembered: \(memory.content)")))
        }
        for memory in actions.memoriesUpdated ?? [] {
            lines.append(("brain", String(localized: "Updated memory: \(memory.content)")))
        }
        for memory in actions.memoriesRemoved ?? [] {
            lines.append(("brain", String(localized: "Forgot: \(memory.content)")))
        }
        for note in (actions.runNotesAdded ?? []) + (actions.runNotesUpdated ?? []) {
            lines.append(("note.text", String(localized: "Note on \(note.runName): \(note.content)")))
        }
        for note in actions.runNotesRemoved ?? [] {
            lines.append(("note.text", String(localized: "Removed note on \(note.runName)")))
        }
        for correction in actions.runCorrectionsApplied ?? [] {
            lines.append(("pencil", "\(correction.runName): \(correction.changeSummary)"))
        }
        for removal in actions.runCorrectionsRemoved ?? [] {
            lines.append(("arrow.uturn.backward", String(localized: "Undid correction on \(removal.runName)")))
        }
        if let vdot = actions.vdotUpdated {
            lines.append(("gauge.with.needle", String(localized: "VDOT set to \(vdot.value.formatted(.number.precision(.fractionLength(1))))")))
        }
        if let amended = actions.reviewAmended {
            lines.append(("arrow.triangle.2.circlepath", amended.summary ?? amended.reason))
        }
        return lines
    }

    var body: some View {
        if !lines.isEmpty {
            TintedCard(hue: .sky) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                    Label(line.1, systemImage: line.0)
                        .labelStyle(TightLabelStyle())
                        .bodyFont(12)
                        .foregroundStyle(Color(light: 0x082F49, dark: 0xBAE6FD))
                }
            }
        }
    }
}

/// Plan, race, or roadmap changes the coach proposed; the athlete applies or discards them.
private struct ProposalCard: View {
    let message: CoachChatMessage
    let proposal: CoachChatProposal
    @Binding var error: ErrorMessage?

    @Environment(CoachStore.self) private var coach

    private var changes: [(String, String)] {
        var lines: [(String, String)] = []
        for w in proposal.workouts ?? [] {
            lines.append(("calendar", "\(w.dayOfWeek) \(DateFormatting.monthDay(w.date)): \(w.changeSummary)"))
        }
        for race in proposal.racesAdded ?? [] {
            let line = String(localized: "Add race: \(race.name) (\(race.distance)) on \(DateFormatting.monthDay(race.date))")
            lines.append(("flag", race.finishTime.map { String(localized: "\(line), finished in \($0)") } ?? line))
        }
        for race in proposal.racesUpdated ?? [] {
            lines.append(("flag", "\(race.name): \(race.changeSummary)"))
        }
        for race in proposal.racesRemoved ?? [] {
            lines.append(("flag.slash", String(localized: "Remove race: \(race.name)")))
        }
        for memory in proposal.notesRemoved ?? [] {
            lines.append(("brain", String(localized: "Forget: \(memory.content)")))
        }
        for note in proposal.runNotesRemoved ?? [] {
            lines.append(("note.text", String(localized: "Remove note on \(note.runName)")))
        }
        for correction in proposal.runCorrections ?? [] {
            lines.append(("pencil", "\(correction.runName): \(correction.changeSummary)"))
        }
        for removal in proposal.runCorrectionsRemoved ?? [] {
            lines.append(("arrow.uturn.backward", String(localized: "Undo correction on \(removal.runName)")))
        }
        if let amendment = proposal.reviewAmendment {
            lines.append(("arrow.triangle.2.circlepath", String(localized: "Rewrite plan: \(amendment.summary ?? amendment.reason)")))
        }
        if let roadmap = proposal.roadmap {
            lines.append(("map", roadmap.isNew
                ? String(localized: "New roadmap: \(roadmap.draft.title)")
                : "\(roadmap.draft.title): \(roadmap.changeSummary)"))
        }
        return lines
    }

    private var hue: Hue? {
        switch proposal.status {
        case .pending: .amber
        case .applied: .emerald
        case .discarded, .superseded: nil
        }
    }

    private var title: LocalizedStringKey {
        switch proposal.status {
        case .pending: "Proposed Changes"
        case .applied: "Changes Applied"
        case .superseded: "Replaced by a Newer Proposal"
        case .discarded: "Proposed Changes Discarded"
        }
    }

    var body: some View {
        let busy = coach.busyMessageIDs.contains(message.id)
        let textColor: Color = switch proposal.status {
        case .pending: Color(light: 0x451A03, dark: 0xFDE68A)
        case .applied: Color(light: 0x022C22, dark: 0xA7F3D0)
        default: SlopTheme.secondary
        }
        TintedCard(hue: hue) {
            Label(title, systemImage: "calendar")
                .labelStyle(TightLabelStyle())
                .displayFont(14)
            ForEach(Array(changes.enumerated()), id: \.offset) { _, line in
                Label(line.1, systemImage: line.0)
                    .labelStyle(TightLabelStyle())
                    .bodyFont(12)
            }
            if proposal.status == .pending {
                HStack(spacing: 8) {
                    Button {
                        Task { await $error.capture("Couldn't apply changes") { try await coach.apply(message) } }
                    } label: {
                        HStack(spacing: 6) {
                            if busy { ProgressView().controlSize(.small).tint(.white) } else { Image(systemName: "checkmark") }
                            Text("Apply changes")
                        }
                        .bodyFont(12, weight: .bold)
                    }
                    .buttonStyle(AccentButtonStyle(fullWidth: false))

                    Button("Discard") {
                        Task { await $error.capture("Couldn't discard changes") { try await coach.discard(message) } }
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
                .disabled(busy)
                .padding(.top, 4)
            }
        }
        .foregroundStyle(textColor)
    }
}

