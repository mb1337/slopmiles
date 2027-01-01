import Foundation

nonisolated struct AthleteProfile: Codable, Sendable, Hashable {
    var name: String
    var goalEvent: String?
    var runDaysPerWeek: Int?
    var preferredLongRunDay: String?
    var units: UnitPreference
    /// Where the athlete usually runs, for the coach's weather lookups.
    var location: String?
    var injuriesOrConstraints: String?
    var coachingPhilosophy: String?
    var strengthDaysPerWeek: Int?
    var strengthEquipment: String?
    var strengthNotes: String?
    /// In bpm, as the athlete knows it. Without one it's estimated from their runs and age.
    var maxHeartRate: Int?

    /// What the maximum heart rate can be.
    static let maxHeartRates = 100...230

    private enum CodingKeys: String, CodingKey {
        case name, goalEvent, runDaysPerWeek, preferredLongRunDay, units, location, injuriesOrConstraints
        case coachingPhilosophy, strengthDaysPerWeek, strengthEquipment, strengthNotes, maxHeartRate
    }

    /// The profile as it's saved. Compare with this, so a trailing space in the name isn't an edit.
    var trimmingName: AthleteProfile {
        var profile = self
        profile.name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return profile
    }

    /// Writes every field, since `PUT /api/settings` merges the profile: a missing
    /// `runDaysPerWeek` would keep the old value, while `null` means "Flexible". The same goes for `maxHeartRate`.
    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(name, forKey: .name)
        try c.encode(goalEvent ?? "", forKey: .goalEvent)
        if let runDaysPerWeek { try c.encode(runDaysPerWeek, forKey: .runDaysPerWeek) } else { try c.encodeNil(forKey: .runDaysPerWeek) }
        try c.encode(preferredLongRunDay ?? "", forKey: .preferredLongRunDay)
        try c.encode(units, forKey: .units)
        try c.encode(location ?? "", forKey: .location)
        try c.encode(injuriesOrConstraints ?? "", forKey: .injuriesOrConstraints)
        try c.encode(coachingPhilosophy ?? "", forKey: .coachingPhilosophy)
        try c.encode(strengthDaysPerWeek ?? 0, forKey: .strengthDaysPerWeek)
        try c.encode(strengthEquipment ?? "", forKey: .strengthEquipment)
        try c.encode(strengthNotes ?? "", forKey: .strengthNotes)
        if let maxHeartRate { try c.encode(maxHeartRate, forKey: .maxHeartRate) } else { try c.encodeNil(forKey: .maxHeartRate) }
    }
}

nonisolated struct ScheduleConfig: Codable, Sendable, Hashable {
    /// The server's `coachEnabled`. Setting it does nothing.
    var enabled: Bool
    var dayOfWeek: Int
    var hour: Int
    var minute: Int
    var timezone: String
    var lookbackDays: Int
    /// Default lookback for the initial assessment and macrocycle length (days).
    var assessmentLookbackDays: Int?
}

/// The subset of `AppSettings` the app displays. Unknown keys are ignored by `JSONDecoder`.
nonisolated struct AppSettings: Codable, Sendable, Hashable {
    var dataSource: String
    /// False in production, where synthetic demo runs are disabled on the server.
    var demoDataAvailable: Bool?
    var aiProvider: String
    var themeColor: ThemeColorID
    /// "system", "light" or "dark" — the web header's light/dark toggle.
    var themeMode: String?
    var athlete: AthleteProfile
    var schedule: ScheduleConfig
    var currentVdot: VdotRecord?
    /// Local 24h "HH:MM" per lowercase weekday name.
    var defaultWorkoutTimes: [String: String]?
    var appleHealth: AppleHealthStatus?
    var garmin: GarminStatus?
    /// Push notification preferences, shared by the web app and every device.
    var notifications: PushNotificationConfig?
    /// False on a fresh server until first-run setup is finished or skipped.
    var onboardingCompleted: Bool
    /// Whether an AI coach plans and reviews. Missing on servers where it can't be turned off.
    var coachEnabled: Bool?

    // AI models (optional so older servers still decode)
    var agyModel: String?
    var agyChatModel: String?
    var agyReasoningEffort: String?
    var agyChatReasoningEffort: String?
    /// The small model for chat titles and reply summaries (older servers may send it blank).
    var agySummaryModel: String?
    var agySummaryReasoningEffort: String?
    var agyCliAvailable: Bool?
    var codexModel: String?
    var codexChatModel: String?
    var codexReasoningEffort: String?
    var codexChatReasoningEffort: String?
    var codexSummaryModel: String?
    var codexSummaryReasoningEffort: String?
    var codexCliAvailable: Bool?
    var piModel: String?
    var piChatModel: String?
    var piThinkingLevel: String?
    var piChatThinkingLevel: String?
    var piSummaryModel: String?
    var piSummaryThinkingLevel: String?
    var piCliAvailable: Bool?
    var claudeModel: String?
    var claudeChatModel: String?
    var claudeEffort: String?
    var claudeChatEffort: String?
    var claudeSummaryModel: String?
    var claudeSummaryEffort: String?
    var claudeCliAvailable: Bool?
}

/// A partial `PUT /api/settings` body. Only the fields that are set are sent.
nonisolated struct SettingsPatch: Encodable, Sendable {
    var athlete: AthleteProfile?
    var schedule: ScheduleConfig?
    var aiProvider: String?
    /// Local 24h "HH:MM" per lowercase weekday name.
    var defaultWorkoutTimes: [String: String]?
    /// Provider model and effort settings, such as `codexModel` (an empty value means the CLI default).
    var providerFields: [String: String] = [:]
    /// `apple_health` or `demo`.
    var dataSource: String?
    /// Finishes first-run setup (`true`) or asks every app to show it again (`false`).
    var onboardingCompleted: Bool?
    var coachEnabled: Bool?
    /// With `coachEnabled`: saves the workouts planned by hand to the library, before the coach replaces them.
    var keepPlannedWorkouts: Bool?

    private struct Key: CodingKey {
        var stringValue: String
        var intValue: Int? { nil }
        init(_ string: String) { stringValue = string }
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: Key.self)
        try c.encodeIfPresent(athlete, forKey: Key("athlete"))
        try c.encodeIfPresent(schedule, forKey: Key("schedule"))
        try c.encodeIfPresent(aiProvider, forKey: Key("aiProvider"))
        try c.encodeIfPresent(defaultWorkoutTimes, forKey: Key("defaultWorkoutTimes"))
        try c.encodeIfPresent(dataSource, forKey: Key("dataSource"))
        try c.encodeIfPresent(onboardingCompleted, forKey: Key("onboardingCompleted"))
        try c.encodeIfPresent(coachEnabled, forKey: Key("coachEnabled"))
        try c.encodeIfPresent(keepPlannedWorkouts, forKey: Key("keepPlannedWorkouts"))
        for (key, value) in providerFields { try c.encode(value, forKey: Key(key)) }
    }
}

nonisolated struct SettingsUpdateResponse: Decodable, Sendable {
    var settings: AppSettings
    var updatedReports: [WeeklyReport]?
    var scheduler: SchedulerStatus?
}

/// `AiModelInfo`
nonisolated struct AiModelInfo: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var label: String
    var reasoningEfforts: [String]?
    var defaultReasoningEffort: String?
    var isDefault: Bool?

    /// `${label} (${id})`, or just the id when it already contains the label.
    var optionLabel: String { id.contains(label) ? id : "\(label) (\(id))" }
}

nonisolated struct ProviderModelsResponse: Decodable, Sendable {
    var models: [AiModelInfo]
    var live: Bool?
    var error: String?
}

/// The AI coding CLIs the server can run (`AiProviderMode`).
nonisolated enum AIProvider: String, CaseIterable, Identifiable, Sendable {
    case agy = "antigravity_cli"
    case codex = "codex_cli"
    case pi = "pi_cli"
    case claude = "claude_cli"

    var id: String { rawValue }

    init(settingsValue: String?) {
        self = AIProvider(rawValue: settingsValue ?? "") ?? .agy
    }

    var displayName: String {
        switch self {
        case .agy: "Antigravity CLI"
        case .codex: "Codex CLI"
        case .pi: "Pi Agent"
        case .claude: "Claude Code"
        }
    }

    var cliName: String {
        switch self {
        case .agy: "agy"
        case .codex: "codex"
        case .pi: "pi"
        case .claude: "claude"
        }
    }

    /// `GET` path that lists the models this provider can use.
    var modelsPath: String {
        switch self {
        case .agy: "api/agy/models"
        case .codex: "api/codex/models"
        case .pi: "api/pi/models"
        case .claude: "api/claude/models"
        }
    }

    func signInCommand(inDocker: Bool) -> String {
        switch self {
        case .agy: inDocker ? "docker compose exec -it slopmiles agy" : "agy login"
        case .codex: inDocker ? "docker compose exec -it slopmiles codex login --device-auth" : "codex login --device-auth"
        case .pi: inDocker ? "docker compose exec -it slopmiles pi auth login <provider> --no-browser" : "pi auth login <provider>"
        case .claude: inDocker ? "docker compose exec -it slopmiles claude auth login" : "claude auth login"
        }
    }

    /// Stand-ins, as in `shared/aiModels.ts`, until the CLI has listed its own models.
    var fallbackModels: [AiModelInfo] {
        switch self {
        case .agy:
            [
                .init(id: "gemini-4-neon", label: "Gemini Neon", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "gemini-4-carbon", label: "Gemini Carbon", reasoningEfforts: ["low", "medium", "high"]),
                .init(id: "gemini-helium", label: "Gemini Helium", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "gemini-4-hydrogen", label: "Gemini Hydrogen", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "claude-opus-5-5", label: "Claude Opus 5.5", reasoningEfforts: ["low", "medium", "high"]),
                .init(id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", reasoningEfforts: ["low", "medium", "high"]),
            ]
        case .codex:
            [
                .init(id: "gpt-6.3-astra", label: "GPT-6.3-Astra", reasoningEfforts: ["low", "medium", "high", "xhigh"], defaultReasoningEffort: "low"),
                .init(id: "gpt-6.2-sol", label: "GPT-6.2-Sol", reasoningEfforts: ["low", "medium", "high", "xhigh"], defaultReasoningEffort: "low"),
                .init(id: "gpt-6.1-terra", label: "GPT-6.1 Terra", reasoningEfforts: ["low", "medium", "high", "xhigh"], defaultReasoningEffort: "low"),
                .init(id: "gpt-6-luna", label: "GPT-6-Luna", reasoningEfforts: ["low", "medium", "high", "xhigh"], defaultReasoningEffort: "medium"),
            ]
        case .pi:
            []
        case .claude:
            [
                .init(id: "claude-opus-5-6", label: "Claude Opus 5.6", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "claude-fable-5-2", label: "Claude Fable 5.2", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "claude-haiku-5-5", label: "Claude Haiku 5.5", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "claude-opus-5-5", label: "Claude Opus 5.5", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
                .init(id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
            ]
        }
    }
}

/// The model (and effort) setting the active provider uses for one task (`getProviderModelSlot`).
nonisolated struct ProviderModelSlot: Sendable, Hashable {
    /// `summary` is the small model behind chat titles and reply summaries (`getSummaryModelSlot`).
    enum Task: Sendable { case review, chat, summary }

    struct Effort: Sendable, Hashable {
        /// Codex calls it reasoning effort, pi calls it thinking level.
        var label: String
        var value: String
        var key: String
        var fallbackLevels: [String]
    }

    var task: Task
    var provider: AIProvider
    var cliAvailable: Bool
    var model: String
    var modelKey: String
    var effort: Effort

    init(settings: AppSettings, task: Task) {
        self.task = task
        provider = AIProvider(settingsValue: settings.aiProvider)
        // (model, model key, effort, effort key) for this task.
        let slot: (String?, String, String?, String)
        switch provider {
        case .codex:
            cliAvailable = settings.codexCliAvailable ?? true
            slot = switch task {
            case .review: (settings.codexModel, "codexModel", settings.codexReasoningEffort, "codexReasoningEffort")
            case .chat: (settings.codexChatModel, "codexChatModel", settings.codexChatReasoningEffort, "codexChatReasoningEffort")
            case .summary: (settings.codexSummaryModel, "codexSummaryModel", settings.codexSummaryReasoningEffort, "codexSummaryReasoningEffort")
            }
            effort = Effort(
                label: String(localized: "Reasoning Effort"),
                value: slot.2 ?? "",
                key: slot.3,
                fallbackLevels: ["low", "medium", "high", "xhigh"]
            )
        case .pi:
            cliAvailable = settings.piCliAvailable ?? true
            slot = switch task {
            case .review: (settings.piModel, "piModel", settings.piThinkingLevel, "piThinkingLevel")
            case .chat: (settings.piChatModel, "piChatModel", settings.piChatThinkingLevel, "piChatThinkingLevel")
            case .summary: (settings.piSummaryModel, "piSummaryModel", settings.piSummaryThinkingLevel, "piSummaryThinkingLevel")
            }
            effort = Effort(
                label: String(localized: "Thinking Level"),
                value: slot.2 ?? "",
                key: slot.3,
                fallbackLevels: ["off", "minimal", "low", "medium", "high", "xhigh"]
            )
        case .claude:
            cliAvailable = settings.claudeCliAvailable ?? true
            slot = switch task {
            case .review: (settings.claudeModel, "claudeModel", settings.claudeEffort, "claudeEffort")
            case .chat: (settings.claudeChatModel, "claudeChatModel", settings.claudeChatEffort, "claudeChatEffort")
            case .summary: (settings.claudeSummaryModel, "claudeSummaryModel", settings.claudeSummaryEffort, "claudeSummaryEffort")
            }
            effort = Effort(
                label: String(localized: "Effort"),
                value: slot.2 ?? "",
                key: slot.3,
                fallbackLevels: ["low", "medium", "high", "xhigh"]
            )
        case .agy:
            cliAvailable = settings.agyCliAvailable ?? true
            slot = switch task {
            case .review: (settings.agyModel, "agyModel", settings.agyReasoningEffort, "agyReasoningEffort")
            case .chat: (settings.agyChatModel, "agyChatModel", settings.agyChatReasoningEffort, "agyChatReasoningEffort")
            case .summary: (settings.agySummaryModel, "agySummaryModel", settings.agySummaryReasoningEffort, "agySummaryReasoningEffort")
            }
            effort = Effort(
                label: String(localized: "Reasoning Effort"),
                value: slot.2 ?? "",
                key: slot.3,
                fallbackLevels: ["low", "medium", "high", "xhigh"]
            )
        }
        model = slot.0 ?? ""
        modelKey = slot.1
    }

    /// `resolveSlot`: the slot with a real model and effort. The server already sends both, except
    /// for pi before its models are known.
    func resolved(_ models: [AiModelInfo]) -> ProviderModelSlot {
        var slot = self
        if model.isEmpty {
            slot.model = (models.first { $0.isDefault == true } ?? models.first)?.id ?? ""
        }
        let preferred = models.first { $0.id == slot.model }?.defaultReasoningEffort
        slot.effort.value = Self.resolveEffort(effort.value, levels: effortLevels(of: slot.model, in: models), preferred: preferred)
        return slot
    }

    private static let effortOrder = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"]

    /// `resolveEffort` in `shared/aiModels.ts`: a saved level the model doesn't take becomes the
    /// highest one below it; with none saved it is the preferred one, else medium.
    private static func resolveEffort(_ saved: String, levels: [String], preferred: String? = nil) -> String {
        if levels.contains(saved) { return saved }
        if !saved.isEmpty {
            let below = effortOrder.prefix { $0 != saved }.filter(levels.contains)
            return below.last ?? levels.first ?? ""
        }
        if let preferred, levels.contains(preferred) { return preferred }
        return levels.contains("medium") ? "medium" : levels.first ?? ""
    }

    /// The models to offer, keeping a saved model that isn't in the list selectable.
    func modelOptions(_ models: [AiModelInfo]) -> [AiModelInfo] {
        if !model.isEmpty, !models.contains(where: { $0.id == model }) {
            return [AiModelInfo(id: model, label: model)] + models
        }
        return models
    }

    /// What the web chat header's model button reads (`activeChatModelLabel`):
    /// the selected model's name, then the effort when one is set.
    func activeLabel(_ models: [AiModelInfo]) -> String {
        guard !model.isEmpty else { return String(localized: "No \(provider.cliName) models") }
        let base = models.first { $0.id == model }?.label ?? model
        return effort.value.isEmpty ? base : "\(base) · \(Self.effortLabel(effort.value))"
    }

    /// `getEffortLevels`: the levels a model takes; none means it has no effort to choose.
    func effortLevels(of model: String, in models: [AiModelInfo]) -> [String] {
        models.first { $0.id == model }?.reasoningEfforts ?? effort.fallbackLevels
    }

    /// The settings that switch to `newModel`, moving an effort it doesn't take to one it does in
    /// the same save.
    func fields(selecting newModel: String, from models: [AiModelInfo]) -> [String: String] {
        var fields = [modelKey: newModel]
        let levels = effortLevels(of: newModel, in: models)
        if !effort.value.isEmpty, !levels.contains(effort.value) {
            fields[effort.key] = Self.resolveEffort(effort.value, levels: levels)
        }
        return fields
    }

    /// `formatReasoningEffortLabel`
    static func effortLabel(_ effort: String) -> String {
        let trimmed = effort.trimmingCharacters(in: .whitespaces).lowercased()
        if trimmed == "xhigh" { return "XHigh" }
        return trimmed.prefix(1).uppercased() + trimmed.dropFirst()
    }
}

nonisolated extension AiModelInfo {
    init(id: String, label: String, reasoningEfforts: [String]? = nil, defaultReasoningEffort: String? = nil) {
        self.init(id: id, label: label, reasoningEfforts: reasoningEfforts, defaultReasoningEffort: defaultReasoningEffort, isDefault: nil)
    }
}

/// `GET /api/vdot`, `PUT /api/vdot`, `DELETE /api/vdot`
nonisolated struct VdotResponse: Decodable, Sendable {
    var currentVdot: VdotRecord?
}

/// `DELETE /api/run-corrections/:runId`
nonisolated struct RunCorrectionDeleteResponse: Decodable, Sendable {
    var ok: Bool
    var runs: [SyncedRun]?
    var updatedReports: [WeeklyReport]?
    var autoAmendmentStarted: Bool?
}

/// The weekdays in `defaultWorkoutTimes`, Monday first as in the web editor.
nonisolated enum WeekdayKey: String, CaseIterable, Sendable, Identifiable {
    case monday, tuesday, wednesday, thursday, friday, saturday, sunday
    var id: String { rawValue }

    /// Index into `Calendar.weekdaySymbols` (Sunday = 0).
    var calendarIndex: Int {
        switch self {
        case .sunday: 0
        case .monday: 1
        case .tuesday: 2
        case .wednesday: 3
        case .thursday: 4
        case .friday: 5
        case .saturday: 6
        }
    }

    var shortName: String { Calendar.current.shortWeekdaySymbols[calendarIndex] }
    var fullName: String { Calendar.current.weekdaySymbols[calendarIndex] }
}

/// Default workout times grouped by time, as DefaultWorkoutTimesEditor.tsx shows them.
nonisolated enum WorkoutTimeGroups {
    struct Group: Equatable, Sendable {
        var time: String
        var days: [WeekdayKey]
    }

    /// `normalizeScheduledTime`: "7:5" is rejected, "7:05" becomes "07:05".
    static func normalizedTime(_ value: String?) -> String? {
        guard let parts = value?.trimmingCharacters(in: .whitespaces).split(separator: ":", omittingEmptySubsequences: false),
              parts.count == 2, (1...2).contains(parts[0].count), parts[1].count == 2,
              let hour = Int(parts[0]), let minute = Int(parts[1]),
              (0...23).contains(hour), (0...59).contains(minute)
        else { return nil }
        return String(format: "%02d:%02d", hour, minute)
    }

    /// `normalizeDefaultWorkoutTimes`: every weekday, falling back to the server's defaults.
    static func normalized(_ times: [String: String]?) -> [WeekdayKey: String] {
        var result: [WeekdayKey: String] = [:]
        for day in WeekdayKey.allCases {
            result[day] = normalizedTime(times?[day.rawValue]) ?? PlannedWorkout.defaultTimes[day.rawValue] ?? "07:00"
        }
        return result
    }

    /// One group per distinct time, ordered by each group's first weekday (Monday first).
    static func grouped(_ times: [WeekdayKey: String]) -> [Group] {
        var groups: [Group] = []
        for day in WeekdayKey.allCases {
            guard let time = times[day] else { continue }
            if let index = groups.firstIndex(where: { $0.time == time }) {
                groups[index].days.append(day)
            } else {
                groups.append(Group(time: time, days: [day]))
            }
        }
        return groups
    }

    /// "Weekdays", "Weekend", "Every day", "Mon–Thu", "Mon, Wed, Fri"…
    static func describe(_ days: [WeekdayKey]) -> String {
        let all = WeekdayKey.allCases
        let indices = Set(days.compactMap { all.firstIndex(of: $0) }).sorted()
        switch indices {
        case []: return String(localized: "No days")
        case Array(0...6): return String(localized: "Every day")
        case Array(0...4): return String(localized: "Weekdays")
        case [5, 6]: return String(localized: "Weekend")
        default: break
        }
        let isRun = zip(indices, indices.dropFirst()).allSatisfy { $1 == $0 + 1 }
        if isRun, indices.count >= 3, let first = indices.first, let last = indices.last {
            return "\(all[first].shortName)–\(all[last].shortName)"
        }
        return indices.map { all[$0].shortName }.joined(separator: ", ")
    }

    /// "Weekdays 7:00 AM · Weekend 8:00 AM"
    static func summary(_ times: [String: String]?) -> String {
        grouped(normalized(times))
            .map { "\(describe($0.days)) \(DateFormatting.clockTime($0.time))" }
            .joined(separator: " · ")
    }

    /// The first half hour from 5:00 AM that no row uses yet, for a new row.
    static func unusedTime(_ used: Set<String>) -> String {
        for minutes in stride(from: 5 * 60, to: 24 * 60, by: 30) {
            let time = String(format: "%02d:%02d", minutes / 60, minutes % 60)
            if !used.contains(time) { return time }
        }
        return "12:00"
    }
}

/// The athlete's current Daniels VDOT, which anchors training paces.
nonisolated struct VdotRecord: Codable, Sendable, Hashable {
    var value: Double
    var source: String
    var detail: String
    var effortDate: String
    var runId: String?
    var setBy: String
    var updatedAt: String
}

// MARK: - AI harnesses

nonisolated struct HarnessJobState: Decodable, Sendable, Hashable {
    var action: String
    var status: String
    var startedAt: String
    var finishedAt: String?
    var message: String?
    var error: String?
    var outputTail: String?

    var isRunning: Bool { status == "running" }
}

nonisolated struct HarnessInfo: Decodable, Sendable, Hashable, Identifiable {
    var provider: String
    var cliName: String
    var displayName: String
    var installed: Bool
    var source: String
    var path: String?
    var version: String?
    var latestVersion: String?
    var updateAvailable: Bool
    var canUpdate: Bool
    var canInstallManaged: Bool
    var canUninstall: Bool
    var manualUpdateHint: String?
    var job: HarnessJobState?

    var id: String { provider }
    var isRunning: Bool { job?.isRunning == true }
}

nonisolated struct HarnessesStatusResponse: Decodable, Sendable {
    var harnesses: [HarnessInfo]
    var harnessesDir: String
    var inDocker: Bool
    var checkedAt: String
}

nonisolated struct HarnessActionResponse: Decodable, Sendable {
    var ok: Bool
    var started: Bool
    var harness: HarnessInfo
    var harnesses: [HarnessInfo]
    var settings: AppSettings
}
