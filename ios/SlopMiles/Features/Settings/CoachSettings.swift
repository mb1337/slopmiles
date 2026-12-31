import SwiftUI

// MARK: - Coach on or off

struct CoachSwitchSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var isAsking = false
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    var body: some View {
        let count = session.upcomingHandBuiltCount
        SettingsSection(
            String(localized: "AI Coach"),
            subtitle: session.hasCoach
                ? String(localized: "Reviews your training, plans your weeks and answers in Chat, with the AI provider below. Turn it off to plan by yourself. Nothing is deleted.")
                : String(localized: "Off: nothing is sent to an AI, and you plan by yourself. Turned on, it reviews your training, plans your weeks and answers in Chat, with the AI provider you set up below."),
            showsRule: false
        ) {
            Toggle(isOn: Binding(
                get: { session.hasCoach },
                set: { on in
                    if on, count > 0 { isAsking = true } else { save(on) }
                }
            )) {
                Text(session.hasCoach ? "On" : "Off")
                    .bodyFont(14, weight: .semibold)
                    .foregroundStyle(SlopTheme.ink)
            }
            .accessibilityLabel("AI Coach")
            .tint(theme.accent)
            // The alert only comes up when the body reads `isAsking`.
            .disabled(isSaving || isAsking)
        }
        .alert("Let the coach plan your weeks?", isPresented: $isAsking) {
            Button("Save My Workouts and Turn On") { save(true, keepingWorkouts: true) }
            Button("Turn On") { save(true) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The coach's plan replaces the workouts you planned on the same days. Save them to My Workouts first if you want to keep them.")
        }
        .errorAlert($error)
    }

    private func save(_ enabled: Bool, keepingWorkouts: Bool = false) {
        isSaving = true
        Task {
            defer { isSaving = false }
            await $error.capture("Couldn't change the coach") {
                try await session.setCoach(enabled: enabled, keepingWorkouts: keepingWorkouts)
            }
        }
    }
}

// MARK: - Weekly auto-review

/// When the coach writes the weekly review and next week's plan (ScheduleView.tsx).
/// Changes save as they're made; Run Now starts a review (or the Initial Assessment) right away.
struct AutoReviewSection: View {
    let settings: AppSettings
    var showsRule = false

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    /// Saves run in order, each on top of the last one's result, because a save sends the whole schedule.
    @State private var saveQueue: Task<Void, Never>?
    @State private var showingTimeZones = false
    @State private var error: ErrorMessage?

    private var schedule: ScheduleConfig { settings.schedule }

    static let lookbackOptions = [7, 10, 14]
    static let cycleOptions = [28, 42, 56, 84, 112, 168]

    var body: some View {
        SettingsSection(
            String(localized: "Weekly Auto-Review"),
            subtitle: String(localized: "When your coach writes the weekly review and next week's plan."),
            showsRule: showsRule
        ) {
            Toggle(isOn: binding(\.enabled)) {
                Text(schedule.enabled ? "Enabled" : "Paused")
                    .bodyFont(14, weight: .semibold)
                    .foregroundStyle(SlopTheme.ink)
            }
            .tint(theme.accent)

            FieldLabel(String(localized: "Review Time")) {
                RowTimePicker(label: String(localized: "Review Time"), time: reviewTime) { await setReviewTime($0) }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .slopField()
                Text("Every \(Calendar.current.weekdaySymbols[schedule.dayOfWeek]), the night before your week starts. Set the week start in Profile.")
                    .bodyFont(11)
                    .foregroundStyle(SlopTheme.muted)
            }

            HStack(alignment: .top, spacing: 12) {
                FieldLabel(String(localized: "Weekly Lookback")) {
                    Picker("Weekly Lookback", selection: binding(\.lookbackDays)) {
                        ForEach(options(Self.lookbackOptions, current: schedule.lookbackDays), id: \.self) { days in
                            Text("Last \(days) days").tag(days)
                        }
                    }
                    .menuPickerField()
                }
                FieldLabel(String(localized: "Default Cycle Window")) {
                    Picker("Default Cycle Window", selection: cycleBinding) {
                        ForEach(options(Self.cycleOptions, current: schedule.assessmentLookbackDays ?? 84), id: \.self) { days in
                            Text(days % 7 == 0 ? String(localized: "\(days / 7) weeks") : String(localized: "\(days) days")).tag(days)
                        }
                    }
                    .menuPickerField()
                    Text("Initial assessment lookback and macrocycle length")
                        .bodyFont(11)
                        .foregroundStyle(SlopTheme.muted)
                }
            }

            FieldLabel(String(localized: "Time Zone")) {
                Button {
                    showingTimeZones = true
                } label: {
                    HStack {
                        Text(schedule.timezone.replacingOccurrences(of: "_", with: " "))
                            .foregroundStyle(SlopTheme.ink)
                        Spacer()
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(SlopTheme.muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .slopField()
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Time zone, \(schedule.timezone)")
                let local = TimeZone.current.identifier
                if local != schedule.timezone {
                    Button("Use this \(UIDevice.current.model)'s time zone (\(local.replacingOccurrences(of: "_", with: " ")))") {
                        save { $0.timezone = local }
                    }
                    .buttonStyle(GhostButtonStyle(color: theme.accent))
                    .padding(.leading, -10)
                }
            }

            runNow
        }
        .task {
            await session.checkGeneration()
        }
        .sheet(isPresented: $showingTimeZones) {
            TimeZonePickerSheet(selection: schedule.timezone) { zone in
                save { $0.timezone = zone }
            }
        }
        .errorAlert($error)
    }

    private var runNow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Hairline()
            Button {
                Task { await session.runReview() }
            } label: {
                HStack(spacing: 8) {
                    if session.isGenerating {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "play.fill").foregroundStyle(theme.accent)
                    }
                    Text(session.isGenerating ? "Generating…" : session.needsInitialAssessment ? "Run Initial Assessment Now" : "Run Review Now")
                }
            }
            .buttonStyle(OutlineButtonStyle())
            .disabled(session.isGenerating)
            .padding(.top, 8)
            if let job = session.generationJob {
                GenerationBanner(job: job)
            } else if let message = session.reviewError {
                Label(message, systemImage: "exclamationmark.triangle.fill")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.rose.strongText)
            }
            if let retryAt = session.usageLimitRetryAt {
                let zone = TimeZone(identifier: schedule.timezone) ?? .current
                Label(
                    "Retry after usage limit: \(DateFormatting.dateTime(retryAt, in: zone))",
                    systemImage: "clock.arrow.trianglehead.counterclockwise.rotate.90"
                )
                .bodyFont(12, weight: .medium)
                .foregroundStyle(SlopTheme.muted)
            }
        }
    }

    private func options(_ base: [Int], current: Int) -> [Int] {
        base.contains(current) ? base : (base + [current]).sorted()
    }

    private func binding<Value>(_ keyPath: WritableKeyPath<ScheduleConfig, Value>) -> Binding<Value> {
        Binding(get: { schedule[keyPath: keyPath] }, set: { value in save { $0[keyPath: keyPath] = value } })
    }

    private var cycleBinding: Binding<Int> {
        Binding(get: { schedule.assessmentLookbackDays ?? 84 }, set: { value in save { $0.assessmentLookbackDays = value } })
    }

    private var reviewTime: String { String(format: "%02d:%02d", schedule.hour, schedule.minute) }

    private func setReviewTime(_ time: String) async {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2 else { return }
        await enqueueSave {
            $0.hour = parts[0]
            $0.minute = parts[1]
        }
    }

    private func save(_ change: @escaping (inout ScheduleConfig) -> Void) {
        Task { await enqueueSave(change) }
    }

    private func enqueueSave(_ change: @escaping (inout ScheduleConfig) -> Void) async {
        let previous = saveQueue
        let task = Task {
            await previous?.value
            let current = session.settings?.schedule ?? schedule
            var next = current
            change(&next)
            guard next != current else { return }
            await $error.capture("Couldn't save the schedule") {
                try await session.updateSettings(SettingsPatch(schedule: next))
            }
        }
        saveQueue = task
        await task.value
    }
}

/// A searchable list of IANA time zones.
private struct TimeZonePickerSheet: View {
    let selection: String
    let onSelect: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var zones: [String] {
        let all = TimeZone.knownTimeZoneIdentifiers
        guard !query.isEmpty else { return all }
        let needle = query.replacingOccurrences(of: " ", with: "_")
        return all.filter { $0.localizedCaseInsensitiveContains(needle) }
    }

    var body: some View {
        NavigationStack {
            List(zones, id: \.self) { zone in
                Button {
                    onSelect(zone)
                    dismiss()
                } label: {
                    HStack {
                        Text(zone.replacingOccurrences(of: "_", with: " "))
                            .foregroundStyle(SlopTheme.ink)
                        Spacer()
                        if zone == selection {
                            Image(systemName: "checkmark").foregroundStyle(.tint)
                        }
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .navigationTitle("Time Zone")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}

// MARK: - AI provider & models

/// Which AI CLI on the server coaches you, and the model it uses for weekly reviews
/// (SettingsView.tsx "AI Provider" + ScheduleView.tsx "Weekly Review Model").
struct AIProviderSection: View {
    let settings: AppSettings

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var isSaving = false
    @State private var isCheckingUpdates = false
    @State private var harnesses: [HarnessInfo] = []
    @State private var runningProviders: Set<String> = []
    @State private var confirmingUninstall = false
    @State private var error: ErrorMessage?

    private var provider: AIProvider { AIProvider(settingsValue: settings.aiProvider) }
    private var anyHarnessRunning: Bool { harnesses.contains { $0.isRunning } }

    private func harnessInfo(for option: AIProvider) -> HarnessInfo? {
        harnesses.first { $0.provider == option.rawValue }
    }

    var body: some View {
        SettingsSection(
            String(localized: "AI Provider"),
            subtitle: String(localized: "The AI CLI on your server that writes reviews and plans, and answers in Chat.")
        ) {
            Button {
                Task { await loadHarnesses(checkUpdates: true) }
            } label: {
                HStack(spacing: 4) {
                    if isCheckingUpdates {
                        ProgressView().controlSize(.mini)
                    } else {
                        Image(systemName: "arrow.clockwise")
                    }
                    Text("Check Updates")
                }
            }
            .buttonStyle(GhostButtonStyle(color: theme.accent))
            .disabled(isCheckingUpdates)
        } content: {
            VStack(spacing: 8) {
                ForEach(AIProvider.allCases) { option in
                    providerRow(option)
                }
            }
            if let activeInfo = harnessInfo(for: provider) {
                harnessActions(activeInfo)
            }
            let installed = harnessInfo(for: provider)?.installed
            ProviderModelPicker(settings: settings, task: .review, cliAvailable: installed)
            // Both list the same CLI's models, so the review picker alone reports a failure.
            ProviderModelPicker(settings: settings, task: .chat, cliAvailable: installed, showsLoadError: false)
            ProviderModelPicker(settings: settings, task: .summary, cliAvailable: installed, showsLoadError: false)
        }
        .task { await loadHarnesses(checkUpdates: false) }
        .task(id: anyHarnessRunning) {
            guard anyHarnessRunning else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.5))
                guard !Task.isCancelled else { break }
                await loadHarnesses(checkUpdates: false)
                if !anyHarnessRunning { break }
            }
        }
        .errorAlert($error)
    }

    private func providerRow(_ option: AIProvider) -> some View {
        let selected = option == provider
        let info = harnessInfo(for: option)
        let available = info?.installed ?? Self.isAvailable(option, settings)
        let isRunning = info?.isRunning == true
        let detailText: String = if isRunning {
            info?.job?.action == "update" ? "Updating \(option.cliName)…" : "Installing \(option.cliName)…"
        } else if available {
            [
                option.cliName,
                info?.version.map { "v\($0)" },
                info?.source == "managed" ? "managed" : (info?.source == "system" ? "system" : "found on server"),
            ]
            .compactMap { $0 }
            .joined(separator: " · ")
        } else {
            "\(option.cliName) not installed"
        }

        return Button {
            guard !selected else { return }
            Task {
                isSaving = true
                defer { isSaving = false }
                await $error.capture("Couldn't change the AI provider") {
                    try await session.updateSettings(SettingsPatch(aiProvider: option.rawValue))
                }
            }
        } label: {
            HStack(spacing: 10) {
                Image(systemName: "terminal")
                    .foregroundStyle(SlopTheme.ink)
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.displayName)
                        .displayFont(15)
                        .foregroundStyle(SlopTheme.ink)
                    Text(detailText)
                        .monoFont(11, weight: .medium)
                        .foregroundStyle(isRunning ? theme.accent : (available ? SlopTheme.muted : Hue.amber.strongText))
                }
                Spacer()
                if isRunning {
                    ProgressView().controlSize(.small)
                } else if info?.updateAvailable == true {
                    Pill(text: "Update", hue: .amber)
                }
                if selected {
                    Text("Active")
                        .bodyFont(10, weight: .bold)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(theme.accentSolid, in: .rect(cornerRadius: 6))
                }
            }
            .padding(12)
            .background(selected ? theme.softTint.opacity(0.65) : theme.panel.opacity(0.6), in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(selected ? theme.accent : SlopTheme.border))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(isSaving)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private func harnessActions(_ info: HarnessInfo) -> some View {
        let isRunning = info.isRunning
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if !info.installed {
                    Button {
                        runHarnessAction("Couldn't install \(info.displayName)") {
                            try await session.call { try await $0.installHarness(provider, select: false) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if isRunning { ProgressView().controlSize(.small).tint(.white) }
                            else { Image(systemName: "arrow.down.circle") }
                            Text(isRunning ? "Installing…" : "Install \(info.cliName)")
                        }
                    }
                    .buttonStyle(AccentButtonStyle())
                    .disabled(isSaving || isRunning)
                } else if info.canUpdate {
                    let updateTitle = info.updateAvailable && info.latestVersion != nil
                        ? "Update to v\(info.latestVersion!)"
                        : "Update \(info.cliName)"
                    Button {
                        runHarnessAction("Couldn't update \(info.displayName)") {
                            try await session.call { try await $0.updateHarness(provider) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if isRunning { ProgressView().controlSize(.small) }
                            else { Image(systemName: "arrow.up.circle") }
                            Text(isRunning ? "Updating…" : updateTitle)
                        }
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isSaving || isRunning || session.isGenerating)
                } else if info.canInstallManaged {
                    Button {
                        runHarnessAction("Couldn't install managed \(info.displayName)") {
                            try await session.call { try await $0.installHarness(provider, select: false) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if isRunning { ProgressView().controlSize(.small) }
                            else { Image(systemName: "arrow.down.circle") }
                            Text(isRunning ? "Installing…" : "Install Managed Copy")
                        }
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isSaving || isRunning || session.isGenerating)
                }

                if info.canUninstall {
                    Button(role: .destructive) {
                        confirmingUninstall = true
                    } label: {
                        Label("Remove", systemImage: "trash").labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isSaving || isRunning || session.isGenerating)
                    .confirmationDialog(
                        "Remove \(info.displayName)?",
                        isPresented: $confirmingUninstall,
                        titleVisibility: .visible
                    ) {
                        Button("Remove \(info.cliName)", role: .destructive) {
                            runHarnessAction("Couldn't remove \(info.displayName)") {
                                try await session.call { try await $0.uninstallHarness(provider) }
                            }
                        }
                    } message: {
                        Text("This uninstalls the copy SlopMiles manages on your server. Without another copy there, your coach can't work until you install it again.")
                    }
                }
            }

            if let hint = info.manualUpdateHint, info.updateAvailable {
                Text(hint)
                    .bodyFont(12)
                    .foregroundStyle(.secondary)
            }

            if let job = info.job {
                let message = job.status == "error" ? (job.error ?? job.message) : job.message
                if let message, !message.isEmpty {
                    Label(
                        message,
                        systemImage: job.status == "error"
                            ? "exclamationmark.triangle.fill"
                            : (job.status == "success" ? "checkmark.circle.fill" : "clock")
                    )
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(
                        job.status == "error"
                            ? Hue.rose.strongText
                            : (job.status == "success" ? Hue.emerald.strongText : SlopTheme.secondary)
                    )
                }
            }
        }
    }

    private func loadHarnesses(checkUpdates: Bool) async {
        if checkUpdates { isCheckingUpdates = true }
        defer { if checkUpdates { isCheckingUpdates = false } }
        do {
            let response = try await session.call { try await $0.harnesses(checkUpdates: checkUpdates) }
            await applyHarnesses(response.harnesses)
        } catch {
            if checkUpdates {
                self.error = ErrorMessage("Couldn't check for updates", error)
            }
        }
    }

    private func applyHarnesses(_ next: [HarnessInfo]) async {
        let nextRunning = Set(next.filter { $0.isRunning }.map(\.provider))
        let finishedAny = !runningProviders.subtracting(nextRunning).isEmpty
        runningProviders = nextRunning
        harnesses = next
        if finishedAny {
            // In its own task: the polling that calls this is cancelled once nothing is running.
            await Task { await session.loadSettings() }.value
        }
    }

    private func runHarnessAction(
        _ errorTitle: LocalizedStringResource,
        _ action: @escaping () async throws -> HarnessActionResponse
    ) {
        Task {
            isSaving = true
            defer { isSaving = false }
            await $error.capture(errorTitle) {
                let response = try await action()
                await applyHarnesses(response.harnesses)
                await session.loadSettings()
            }
        }
    }

    static func isAvailable(_ provider: AIProvider, _ settings: AppSettings) -> Bool {
        switch provider {
        case .agy: settings.agyCliAvailable ?? true
        case .codex: settings.codexCliAvailable ?? true
        case .pi: settings.piCliAvailable ?? true
        case .claude: settings.claudeCliAvailable ?? true
        }
    }
}

/// Model (and reasoning effort or thinking level) for one task, picked from the same menu as
/// the chat box's, from the models the server's CLI reports.
struct ProviderModelPicker: View {
    let settings: AppSettings
    let task: ProviderModelSlot.Task
    /// Whether the CLI is installed, when the caller knows better than `settings`.
    var cliAvailable: Bool?
    var showsLoadError = true

    @Environment(AppSession.self) private var session

    var body: some View {
        let provider = ProviderModelSlot(settings: settings, task: task).provider
        FieldLabel(ProviderModelMenu.title(task)) {
            ProviderModelMenu(settings: settings, task: task, cliAvailable: cliAvailable)
                .frame(maxWidth: .infinity, alignment: .leading)
            if showsLoadError, let loadError = session.providerModels.entries[provider]?.error {
                Text("Couldn't list live \(provider.cliName) models: \(loadError)")
                    .bodyFont(11, weight: .semibold)
                    .foregroundStyle(Hue.rose.strongText)
            }
        }
    }
}

// MARK: - Coach memories

/// Notes the coach keeps about you: add, edit and forget them, or restore ones it cleaned up.
struct CoachMemoriesSection: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var memories: [CoachMemory] = []
    @State private var retired: [CoachMemory] = []
    @State private var showRetired = false
    @State private var hasLoaded = false
    @State private var editing: MemoryEditorTarget?
    @State private var deleting: CoachMemory?
    @State private var error: ErrorMessage?

    static let categories = ["injury", "schedule", "preference", "goal", "general"]

    var body: some View {
        SettingsSection(
            String(localized: "Coach Memories"),
            subtitle: String(localized: "Injuries, preferences and goals your coach remembers. It cleans up ones that no longer matter.")
        ) {
            Button {
                editing = .new
            } label: {
                Label("Add", systemImage: "plus").labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: theme.accent))
        } content: {
            if !hasLoaded {
                LoadingView(title: "Loading memories…").frame(height: 80)
            } else if memories.isEmpty {
                Text("No memories yet. Add one, or mention injuries, preferences or goals in chat and your coach will remember them.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                VStack(spacing: 0) {
                    ForEach(Array(memories.enumerated()), id: \.element.id) { index, memory in
                        if index > 0 { Hairline() }
                        row(memory)
                    }
                }
                .slopOutlined()
            }
            if !retired.isEmpty { retiredList }
        }
        .task { await load() }
        .sheet(item: $editing) { target in
            MemoryEditorSheet(memory: target.memory) { content, category in
                if let memory = target.memory {
                    apply(try await session.call { try await $0.updateMemory(id: memory.id, content: content, category: category) })
                } else {
                    apply(try await session.call { try await $0.createMemory(content: content, category: category) })
                }
            }
        }
        .errorAlert($error)
    }

    private func row(_ memory: CoachMemory) -> some View {
        HStack(alignment: .top, spacing: 4) {
            Button {
                editing = .edit(memory)
            } label: {
                VStack(alignment: .leading, spacing: 4) {
                    Pill(text: memory.category.capitalized, hue: .sky)
                    Text(memory.content)
                        .bodyFont(13)
                        .foregroundStyle(SlopTheme.ink)
                        .multilineTextAlignment(.leading)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityHint("Edit memory")
            Button {
                deleting = memory
            } label: {
                Image(systemName: "trash")
                    .font(.system(size: 13))
                    .foregroundStyle(SlopTheme.faint)
                    .frame(width: 36, height: 36)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Forget memory")
            .confirmationDialog(
                "Forget this memory?",
                isPresented: Binding(get: { deleting?.id == memory.id }, set: { if !$0 { deleting = nil } }),
                titleVisibility: .visible
            ) {
                Button("Forget Memory", role: .destructive) {
                    Task {
                        await $error.capture("Couldn't delete memory") {
                            apply(try await session.call { try await $0.deleteMemory(id: memory.id) })
                        }
                    }
                }
            } message: {
                Text("Your coach will no longer know: “\(memory.content)”")
            }
        }
        .padding(12)
    }

    private var retiredList: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.snappy) { showRetired.toggle() }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .bold))
                        .rotationEffect(.degrees(showRetired ? 90 : 0))
                    Text("Cleaned up")
                        .bodyFont(14, weight: .bold)
                        .foregroundStyle(SlopTheme.ink)
                    Text("\(retired.count)")
                        .monoFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                }
                .foregroundStyle(SlopTheme.secondary)
                .frame(minHeight: 36)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityValue(showRetired ? "Expanded" : "Collapsed")

            if showRetired {
                VStack(spacing: 0) {
                    ForEach(Array(retired.enumerated()), id: \.element.id) { index, memory in
                        if index > 0 { Hairline() }
                        retiredRow(memory)
                    }
                }
                .slopOutlined()
            }
        }
    }

    private func retiredRow(_ memory: CoachMemory) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                Text(memory.content)
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.secondary)
                if let reason = memory.retiredReason {
                    Text(reason)
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Restore") {
                Task {
                    await $error.capture("Couldn't restore memory") {
                        apply(try await session.call { try await $0.restoreMemory(id: memory.id) })
                    }
                }
            }
            .buttonStyle(GhostButtonStyle(color: theme.accent))
        }
        .padding(12)
    }

    private func apply(_ response: CoachMemoriesResponse) {
        memories = response.memories
        retired = response.retired ?? []
    }

    private func load() async {
        await $error.capture("Couldn't load memories") {
            apply(try await session.call { try await $0.memories() })
        }
        hasLoaded = true
    }
}

private enum MemoryEditorTarget: Identifiable {
    case new
    case edit(CoachMemory)

    var id: String {
        switch self {
        case .new: "new"
        case .edit(let memory): memory.id
        }
    }

    var memory: CoachMemory? {
        if case .edit(let memory) = self { return memory }
        return nil
    }
}

private struct MemoryEditorSheet: View {
    let memory: CoachMemory?
    let onSave: (String, String) async throws -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var content: String
    @State private var category: String
    @State private var isSaving = false
    @State private var error: ErrorMessage?
    @FocusState private var focused: Bool

    init(memory: CoachMemory?, onSave: @escaping (String, String) async throws -> Void) {
        self.memory = memory
        self.onSave = onSave
        _content = State(initialValue: memory?.content ?? "")
        _category = State(initialValue: memory?.category ?? "general")
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    FieldLabel(String(localized: "Category")) {
                        Picker("Category", selection: $category) {
                            ForEach(CoachMemoriesSection.categories, id: \.self) { item in
                                Text(item.capitalized).tag(item)
                            }
                        }
                        .menuPickerField()
                    }
                    FieldLabel(String(localized: "Memory")) {
                        TextField("Left knee gets sore after back-to-back hard days", text: $content, axis: .vertical)
                            .lineLimit(3...10)
                            .focused($focused)
                            .slopField(focused: focused, minHeight: 100)
                    }
                }
                .padding(16)
            }
            .slopScreenBackground()
            .navigationTitle(memory == nil ? "Add Memory" : "Edit Memory")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    if isSaving {
                        ProgressView()
                    } else {
                        Button("Save") { Task { await save() } }
                            .disabled(content.nonEmpty == nil)
                    }
                }
            }
            .onAppear { focused = memory == nil }
            .errorAlert($error)
        }
        .presentationDetents([.medium, .large])
    }

    private func save() async {
        guard let text = content.nonEmpty else { return }
        isSaving = true
        defer { isSaving = false }
        await $error.capture("Couldn't save memory") {
            try await onSave(text, category)
            dismiss()
        }
    }
}
