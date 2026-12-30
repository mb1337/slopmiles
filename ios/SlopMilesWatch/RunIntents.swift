import AppIntents
import OSLog

/// The Action button on Apple Watch Ultra, and Siri: gets today's next run or strength workout ready.
/// The next press starts it, and the ones after that mark splits or end sets.
struct StartRunIntent: StartWorkoutIntent {
    enum Style: String, AppEnum {
        case today

        static let typeDisplayRepresentation: TypeDisplayRepresentation = "Workout"
        static let caseDisplayRepresentations: [Style: DisplayRepresentation] = [.today: "Today's Workout"]
    }

    static let title: LocalizedStringResource = "Start Workout"
    static let description = IntentDescription("Gets today's next run or strength workout ready while GPS and heart rate lock on. Press again to start it once you've picked a shoe, and during it to mark a split or finish a set.")
    static var suggestedWorkouts: [StartRunIntent] { [StartRunIntent(style: .today)] }

    @Parameter(title: "Workout") var workoutStyle: Style

    init() {}
    init(style: Style) { workoutStyle = style }

    var displayRepresentation: DisplayRepresentation { "Today's Workout" }

    @MainActor
    func perform() async throws -> some IntentResult {
        let run = RunSession.shared
        if run.phase == .idle {
            switch PhoneLink.shared.todaysPlans().first(where: { !PhoneLink.shared.isDone($0) }) {
            case .strength(let plan): await run.prepare(strength: plan)
            case .run(let plan): await run.prepare(plan: plan, units: PhoneLink.shared.units)
            case nil: await run.prepare(plan: nil, units: PhoneLink.shared.units)
            }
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
    static let title: LocalizedStringResource = "Start, Mark Split or Finish Set"
    static let isDiscoverable = false

    @MainActor
    func perform() async throws -> some IntentResult {
        let run = RunSession.shared
        await run.pressActionButton()
        guard run.phase == .ready || run.phase == .running else { return .result() }
        return .result(actionButtonIntent: RunButtonIntent())
    }
}

/// Action and side button together on Apple Watch Ultra, which ignores them in an app without these two.
struct PauseRunIntent: PauseWorkoutIntent {
    static let title: LocalizedStringResource = "Pause Workout"

    @MainActor
    func perform() async throws -> some IntentResult {
        if !RunSession.shared.isPaused { RunSession.shared.pressSideButtons() }
        return .result()
    }
}

struct ResumeRunIntent: ResumeWorkoutIntent {
    static let title: LocalizedStringResource = "Resume Workout"

    @MainActor
    func perform() async throws -> some IntentResult {
        if RunSession.shared.isPaused { RunSession.shared.pressSideButtons() }
        return .result()
    }
}

enum ActionButton {
    private static let log = Logger(subsystem: "app.slopmiles.watch", category: "button")

    /// Has the Action button mark splits and end sets from here on. The watch only knows that by itself
    /// for a workout the button started, not for one started on the screen, from the iPhone, or picked up
    /// again after a crash. It takes this only once the workout is being recorded.
    static func follow() async {
        do {
            try await StartRunIntent(style: .today).donate(result: .result(actionButtonIntent: RunButtonIntent()))
            log.info("The Action button follows the workout")
        } catch {
            log.error("The Action button won't follow the workout: \(error)")
        }
    }
}
