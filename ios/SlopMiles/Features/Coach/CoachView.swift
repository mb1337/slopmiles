import SwiftUI

struct CoachView: View {
    @Environment(CoachStore.self) private var coach
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    @State private var draft = ""
    @State private var showingSessions = false
    @State private var error: ErrorMessage?
    @FocusState private var inputFocused: Bool

    private let bottomID = "bottom"

    var body: some View {
        VStack(spacing: 0) {
            toolbar
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 24) {
                        if !coach.hasLoaded {
                            if let loadError = coach.loadError, !coach.isLoading {
                                MascotEmptyState(String(localized: "Couldn't load chat"), message: loadError) {
                                    Button("Try Again") {
                                        Task { try? await coach.load() }
                                    }
                                    .buttonStyle(AccentButtonStyle(fullWidth: false))
                                }
                            } else {
                                LoadingView(title: "Loading conversation…")
                                    .frame(height: 260)
                            }
                        } else if coach.messages.isEmpty, coach.pendingMessage == nil {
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
                                emptyState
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
                .safeAreaInset(edge: .bottom, spacing: 0) { composer }
            }
        }
        .slopScreenBackground()
        .sheet(isPresented: $showingSessions) {
            SessionsSheet()
        }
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
        .errorAlert($error)
    }

    // MARK: Toolbar

    /// Laid out like the web chat header on a phone: the chat model on the left, then New and Sessions.
    private var toolbar: some View {
        HStack(spacing: 8) {
            if let settings = session.settings {
                ChatModelMenu(settings: settings)
                    .disabled(coach.isSending)
            }

            Spacer(minLength: 4)

            Button {
                coach.startNewChat()
                inputFocused = true
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(theme.accent)
                    .frame(width: 44, height: 44)
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .disabled(coach.isSending || coach.messages.isEmpty)
            .opacity(coach.isSending || coach.messages.isEmpty ? 0.45 : 1)
            .accessibilityLabel("New session")

            Button {
                showingSessions = true
            } label: {
                Label("Sessions", systemImage: "list.bullet.rectangle")
                    .labelStyle(TightLabelStyle())
                    .bodyFont(13, weight: .bold)
                    .foregroundStyle(SlopTheme.ink)
                    .padding(.horizontal, 12)
                    .frame(minHeight: 44)
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .fixedSize()
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(theme.ground)
        .overlay(alignment: .bottom) { Hairline() }
    }

    // MARK: Empty state

    private var emptyState: some View {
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
                        draft = suggestion
                        inputFocused = true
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

    /// `CHAT_STARTER_PROMPTS`: starters fill the box rather than sending, so they can be edited first.
    private var suggestions: [String] {
        [
            String(localized: "How should I approach this week?"),
            String(localized: "My legs feel heavy today. Should I adjust?"),
            String(localized: "I can't run tomorrow. Can we move the workout?"),
            String(localized: "What pace should my easy runs be?"),
        ]
    }

    // MARK: Composer

    private var composer: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("Message Coach...", text: $draft, axis: .vertical)
                .lineLimit(1...6)
                .focused($inputFocused)
                .slopField(focused: inputFocused)

            Button {
                send()
            } label: {
                Image(systemName: "paperplane")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 46, height: 46)
                    .background(theme.accentSolid, in: .rect(cornerRadius: 12))
            }
            .buttonStyle(.plain)
            .disabled(coach.isSending || coach.isLoading || draft.nonEmpty == nil)
            .opacity(coach.isSending || coach.isLoading || draft.nonEmpty == nil ? 0.45 : 1)
            .accessibilityLabel("Send")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(theme.ground)
        .overlay(alignment: .top) { Hairline() }
    }

    private func send() {
        guard let text = draft.nonEmpty else { return }
        let sessionID = coach.activeSessionID
        draft = ""
        Task {
            await $error.capture("Your coach couldn't reply") {
                do {
                    try await coach.send(text)
                } catch {
                    if coach.activeSessionID == sessionID, draft.isEmpty { draft = text }
                    throw error
                }
            }
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy) {
        withAnimation { proxy.scrollTo(bottomID, anchor: .bottom) }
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

// MARK: - Sessions

private struct SessionsSheet: View {
    @Environment(CoachStore.self) private var coach
    @Environment(\.dismiss) private var dismiss
    @Environment(\.slop) private var theme

    @State private var renaming: CoachChatSession?
    @State private var newTitle = ""
    @State private var deleting: CoachChatSession?
    @State private var error: ErrorMessage?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(coach.visibleSessions) { chat in
                        row(chat)
                    }
                }
                if !coach.archivedSessions.isEmpty {
                    Section("Archived") {
                        ForEach(coach.archivedSessions) { chat in
                            row(chat)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(theme.ground)
            .overlay {
                if coach.sessions.isEmpty {
                    ContentUnavailableView("No conversations yet", systemImage: "bubble.left.and.bubble.right")
                }
            }
            .navigationTitle("Conversations")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", role: .close) { dismiss() }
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
        .presentationDetents([.medium, .large])
    }

    private func row(_ chat: CoachChatSession) -> some View {
        HStack(spacing: 4) {
            Button {
                dismiss()
                Task { try? await coach.open(chat) }
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack {
                        Text(chat.title).bodyFont(14, weight: .bold).lineLimit(1)
                        if chat.id == coach.activeSessionID {
                            Image(systemName: "checkmark").foregroundStyle(theme.accent)
                        }
                    }
                    if let preview = chat.lastMessagePreview {
                        Text(preview).bodyFont(12).foregroundStyle(SlopTheme.muted).lineLimit(2)
                    }
                    Text(DateFormatting.relative(chat.updatedAt))
                        .bodyFont(11, weight: .medium)
                        .foregroundStyle(SlopTheme.faint)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)

            Menu {
                renameButton(chat)
                archiveButton(chat)
                Button("Delete", systemImage: "trash", role: .destructive) { deleting = chat }
            } label: {
                Image(systemName: "ellipsis")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(SlopTheme.muted)
                    .frame(width: 44, height: 44)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Options for \(chat.title)")
        }
        .foregroundStyle(SlopTheme.ink)
        .listRowBackground(theme.panel)
        .swipeActions {
            // Not `role: .destructive`, which removes the row before the deletion is confirmed.
            Button("Delete", systemImage: "trash") { deleting = chat }
                .tint(.red)
            archiveButton(chat)
                .tint(.indigo)
        }
        .contextMenu { renameButton(chat) }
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

// MARK: - Chat model

/// The web chat header's model button: shows the chat model (and effort) and picks another.
private struct ChatModelMenu: View {
    let settings: AppSettings

    @Environment(AppSession.self) private var session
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
            if let effort = slot.effort {
                Picker(effort.label, selection: binding(effort.value) { [effort.key: $0] }) {
                    Text("Default").tag("")
                    ForEach(slot.effortLevels(models), id: \.self) { level in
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
            .frame(minHeight: 44)
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
            .contentShape(.rect)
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
