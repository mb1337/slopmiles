import SwiftUI

/// The Chat tab: the conversation list, with each conversation pushed on top of it.
struct CoachView: View {
    @State private var showingThread = false

    var body: some View {
        NavigationStack {
            ChatListView(showingThread: $showingThread)
                .navigationDestination(isPresented: $showingThread) {
                    ChatThreadView()
                }
        }
    }
}

// MARK: - Conversation list

/// Every conversation, newest first, with a box at the bottom that starts a new one.
private struct ChatListView: View {
    @Binding var showingThread: Bool

    @Environment(CoachStore.self) private var coach
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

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
                ChatComposer(
                    text: draft,
                    placeholder: "Start a new chat...",
                    canSend: !coach.isSending && coach.hasLoaded,
                    focused: $inputFocused,
                    send: send
                )
            }
            .slopScreenBackground()
            // The app header and the tab already say where this is; the title names the back button.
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
        } else if coach.sessions.isEmpty, coach.pendingNewChatText == nil {
            ScrollView {
                ChatGreeting { suggestion in
                    draft.wrappedValue = suggestion
                    inputFocused = true
                }
                .padding(16)
            }
        } else {
            // A plain list: full-width rows on the page with hairlines between, no cards.
            List {
                Text("Chat")
                    .displayFont(28)
                    .foregroundStyle(SlopTheme.ink)
                    .accessibilityAddTraits(.isHeader)
                    .listRowInsets(EdgeInsets(top: 8, leading: 20, bottom: 6, trailing: 20))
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
                        .listRowInsets(Self.rowInsets)
                        .listRowSeparatorTint(SlopTheme.border)
                        .listRowBackground(theme.ground)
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
            .onChange(of: coach.archivedSessions.isEmpty) { _, empty in
                // With nothing archived the pills go away, so show the active list again.
                if empty { filter = .active }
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
        guard chat.id != coach.activeSessionID || coach.messages.isEmpty else { return }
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
                replying: coach.replyingSessionID == chat.id
            )
        }
        .buttonStyle(.plain)
        .foregroundStyle(SlopTheme.ink)
        .listRowInsets(Self.rowInsets)
        .listRowSeparatorTint(SlopTheme.border)
        .listRowBackground(theme.ground)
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

    private static let rowInsets = EdgeInsets(top: 12, leading: 20, bottom: 12, trailing: 20)

    private func rowLabel(title: String, preview: String?, detail: String?, replying: Bool) -> some View {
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

// MARK: - Conversation

/// One conversation, pushed over the list; the back button returns to it.
private struct ChatThreadView: View {
    @Environment(CoachStore.self) private var coach
    @Environment(\.dismiss) private var dismiss

    @State private var error: ErrorMessage?
    @FocusState private var inputFocused: Bool

    private let bottomID = "bottom"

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
                            Text("Sending...")
                                .bodyFont(10, weight: .medium)
                                .foregroundStyle(SlopTheme.faint)
                                .padding(.horizontal, 4)
                        }
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        ThinkingIndicator()
                    }
                    Color.clear.frame(height: 1).id(bottomID)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 24)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: coach.messages.count) { scrollToBottom(proxy) }
            .onChange(of: coach.pendingMessage) { scrollToBottom(proxy) }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                ChatComposer(
                    text: draft,
                    placeholder: "Message Coach...",
                    canSend: !coach.isSending && !coach.isLoading,
                    focused: $inputFocused,
                    send: { sendDraft() }
                )
            }
        }
        .task {
            if let queued = coach.queuedNewChatMessage {
                coach.queuedNewChatMessage = nil
                send(queued)
            }
        }
        .slopScreenBackground()
        .navigationTitle(coach.activeSession?.title ?? String(localized: "New conversation"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await $error.capture("Couldn't load chat") { try await coach.refresh() }
        }
        .onChange(of: coach.activeSessionID) { old, new in
            // Archived or deleted from elsewhere: there is nothing left to show here.
            if old != nil, new == nil, coach.pendingMessage == nil { dismiss() }
        }
        .errorAlert($error)
    }

    private func sendDraft() {
        guard let text = draft.wrappedValue.nonEmpty else { return }
        draft.wrappedValue = ""
        send(text)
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

    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        withAnimation { proxy.scrollTo(bottomID, anchor: .bottom) }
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

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(placeholder, text: $text, axis: .vertical)
                .lineLimit(1...6)
                .focused(focused)
                .bodyFont(16)
                .padding(.horizontal, 4)
                .padding(.top, 4)

            HStack(spacing: 8) {
                // The keyboard covers the tab bar, so give a visible way out besides dragging.
                if focused.wrappedValue {
                    Button {
                        focused.wrappedValue = false
                    } label: {
                        Image(systemName: "keyboard.chevron.compact.down")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(SlopTheme.body)
                            .frame(width: 36, height: 36)
                            .background(theme.ground, in: .circle)
                            .overlay(Circle().strokeBorder(SlopTheme.borderStrong))
                            .contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Hide keyboard")
                    .transition(.move(edge: .leading).combined(with: .opacity))
                }

                if let settings = session.settings {
                    ChatModelMenu(settings: settings)
                }

                Spacer(minLength: 0)

                let enabled = canSend && text.nonEmpty != nil
                Button(action: send) {
                    Image(systemName: "arrow.up")
                        .font(.system(size: 16, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(width: 36, height: 36)
                        .background(theme.accentSolid, in: .circle)
                }
                .buttonStyle(.plain)
                .disabled(!enabled)
                .opacity(enabled ? 1 : 0.45)
                .accessibilityLabel("Send")
            }
        }
        .padding(10)
        .background(theme.panel, in: .rect(cornerRadius: 22, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(focused.wrappedValue ? theme.accent : SlopTheme.inputBorder, lineWidth: 1)
        )
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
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
    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 10) {
            MascotTile(size: 24)
            ProgressView()
                .controlSize(.small)
                .tint(theme.accent)
            Text("Coach is lacing up a reply…")
                .bodyFont(12, weight: .semibold)
                .foregroundStyle(SlopTheme.secondary)
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .combine)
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
            lines.append(("flag", String(localized: "Add race: \(race.name) (\(race.distance)) on \(DateFormatting.monthDay(race.date))")))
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

// MARK: - Chat model

/// The chat model chip in the message box: shows the chat model (and effort) and picks another.
private struct ChatModelMenu: View {
    let settings: AppSettings

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    var body: some View {
        let slot = ProviderModelSlot(settings: settings, task: .chat)
        let store = session.providerModels
        let models = store.models(for: slot.provider)
        let label = slot.activeLabel(models)
        let request = ProviderModelStore.Request(provider: slot.provider, cliAvailable: slot.cliAvailable)
        Menu {
            Picker("Chat model", selection: binding(slot.model) { slot.fields(selecting: $0, from: models) }) {
                if slot.allowsDefaultModel {
                    Text(slot.defaultModelLabel(models)).tag("")
                }
                ForEach(slot.modelOptions(models)) { model in
                    Text(model.label).tag(model.id)
                }
            }
            .pickerStyle(.inline)
            let effortLevels = slot.effortLevels(models)
            if let effort = slot.effort, !effortLevels.isEmpty {
                Picker(effort.label, selection: binding(effort.value) { [effort.key: $0] }) {
                    Text("Default").tag("")
                    ForEach(effortLevels, id: \.self) { level in
                        Text(ProviderModelSlot.effortLabel(level)).tag(level)
                    }
                }
                .pickerStyle(.menu)
            }
            Section {
                Button {
                    Task { await store.load(request) }
                } label: {
                    Label(store.isLoading(slot.provider) ? "Refreshing Models…" : "Refresh Models", systemImage: "arrow.clockwise")
                }
                .disabled(store.isLoading(slot.provider))
                .menuActionDismissBehavior(.disabled)
            } header: {
                if store.entries[slot.provider]?.error != nil {
                    Text("Couldn't list live \(slot.provider.cliName) models")
                }
            }
        } label: {
            HStack(spacing: 6) {
                Text(label)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Image(systemName: "chevron.down")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(SlopTheme.muted)
            }
            .bodyFont(12, weight: .semibold)
            .foregroundStyle(SlopTheme.body)
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .background(theme.ground, in: .capsule)
            .overlay(Capsule().strokeBorder(SlopTheme.borderStrong))
            .contentShape(.capsule)
        }
        .menuOrder(.fixed)
        .disabled(isSaving)
        .opacity(isSaving ? 0.6 : 1)
        .accessibilityLabel("Chat model: \(label)")
        .task(id: request) { await store.load(request) }
        .errorAlert($error)
    }

    private func binding(_ value: String, fields: @escaping (String) -> [String: String]) -> Binding<String> {
        Binding(get: { value }, set: { newValue in
            guard newValue != value else { return }
            Task {
                isSaving = true
                defer { isSaving = false }
                await $error.capture("Couldn't change the chat model") {
                    try await session.updateSettings(SettingsPatch(providerFields: fields(newValue)))
                }
            }
        })
    }
}
