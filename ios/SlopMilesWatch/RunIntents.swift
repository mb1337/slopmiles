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
        if run.phase == .running {
            run.pressSplit()
        } else {
            let plan = PhoneLink.shared.todaysPlans().first
            LocationFeed.shared.start()
            await run.start(plan: plan, units: PhoneLink.shared.units, surface: StartView.surface(for: plan))
        }
        return .result(actionButtonIntent: MarkSplitIntent())
    }
}

struct MarkSplitIntent: AppIntent {
    static let title: LocalizedStringResource = "Mark Split"
    static let isDiscoverable = false

    @MainActor
    func perform() async throws -> some IntentResult {
        RunSession.shared.pressSplit()
        return .result(actionButtonIntent: MarkSplitIntent())
    }
}
