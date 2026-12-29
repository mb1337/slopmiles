import AppIntents

/// The Action button on Apple Watch Ultra, and Siri: gets today's run ready. The next press starts
/// it, and the ones after that mark splits.
struct StartRunIntent: StartWorkoutIntent {
    enum Style: String, AppEnum {
        case today

        static let typeDisplayRepresentation: TypeDisplayRepresentation = "Run"
        static let caseDisplayRepresentations: [Style: DisplayRepresentation] = [.today: "Today's Run"]
    }

    static let title: LocalizedStringResource = "Start Run"
    static let description = IntentDescription("Gets today's run ready while GPS and heart rate lock on. Press again to start it, and during it to mark a split.")
    static var suggestedWorkouts: [StartRunIntent] { [StartRunIntent(style: .today)] }

    @Parameter(title: "Run") var workoutStyle: Style

    init() {}
    init(style: Style) { workoutStyle = style }

    var displayRepresentation: DisplayRepresentation { "Today's Run" }

    @MainActor
    func perform() async throws -> some IntentResult {
        let run = RunSession.shared
        if run.phase == .idle {
            let plan = PhoneLink.shared.todaysPlans().first { !PhoneLink.shared.isDone($0) }
            await run.prepare(plan: plan, units: PhoneLink.shared.units)
        } else {
            // Until the run has started, the watch may send the second press here too.
            await run.pressActionButton()
        }
        guard run.phase == .ready || run.phase == .running else { return .result() }
        return .result(actionButtonIntent: RunButtonIntent())
    }
}

/// Every press after the first.
struct RunButtonIntent: AppIntent {
    static let title: LocalizedStringResource = "Start or Mark Split"
    static let isDiscoverable = false

    @MainActor
    func perform() async throws -> some IntentResult {
        let run = RunSession.shared
        await run.pressActionButton()
        guard run.phase == .ready || run.phase == .running else { return .result() }
        return .result(actionButtonIntent: RunButtonIntent())
    }
}
