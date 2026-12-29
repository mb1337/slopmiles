import AppIntents

/// The Action button on Apple Watch Ultra, and Siri: starts today's run, then marks splits.
struct StartRunIntent: StartWorkoutIntent {
    enum Style: String, AppEnum {
        case today

        static let typeDisplayRepresentation: TypeDisplayRepresentation = "Run"
        static let caseDisplayRepresentations: [Style: DisplayRepresentation] = [.today: "Today's Run"]
    }

    static let title: LocalizedStringResource = "Start Run"
    static let description = IntentDescription("Starts today's run. Press again during it to mark a split.")
    static var suggestedWorkouts: [StartRunIntent] { [StartRunIntent(style: .today)] }

    @Parameter(title: "Run") var workoutStyle: Style

    init() {}
    init(style: Style) { workoutStyle = style }

    var displayRepresentation: DisplayRepresentation { "Today's Run" }

    @MainActor
    func perform() async throws -> some IntentResult {
        let run = RunSession.shared
        switch run.phase {
        case .running:
            run.pressSplit()
        case .idle:
            let plan = PhoneLink.shared.todaysPlans().first { !PhoneLink.shared.isDone($0) }
            LocationFeed.shared.start()
            // Give GPS a brief moment on cold launch so a saved track can be recognized.
            if plan?.usesTrackDistances == true, !TrackStore.shared.tracks.isEmpty, LocationFeed.shared.recent == nil {
                for _ in 0..<15 where LocationFeed.shared.recent == nil {
                    try? await Task.sleep(for: .milliseconds(100))
                }
            }
            await run.start(plan: plan, units: PhoneLink.shared.units, surface: StartView.surface(for: plan))
        case .starting, .saving, .summary:
            return .result()
        }
        guard run.phase == .running else { return .result() }
        return .result(actionButtonIntent: MarkSplitIntent())
    }
}

struct MarkSplitIntent: AppIntent {
    static let title: LocalizedStringResource = "Mark Split"
    static let isDiscoverable = false

    @MainActor
    func perform() async throws -> some IntentResult {
        let run = RunSession.shared
        guard run.phase == .running else { return .result() }
        run.pressSplit()
        return .result(actionButtonIntent: MarkSplitIntent())
    }
}
