import AppIntents
import Foundation

// MARK: - Shoe

/// A shoe Siri and Shortcuts can name, or a name several pairs share.
struct ShoeEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Shoe"
    static let defaultQuery = ShoeQuery()

    let id: String
    let name: String
    let detail: String
    let synonyms: [String]

    init(_ name: ShoeNaming.Name, units: UnitFormatter) {
        id = name.id
        self.name = name.title
        synonyms = name.synonyms
        detail = if name.shoes.count > 1 {
            String(localized: "\(name.shoes.count) pairs, asks which one")
        } else {
            [name.shoes[0].notes?.nonEmpty, units.distance(meters: name.shoes[0].totalDistanceMeters)]
                .compactMap(\.self).joined(separator: " · ")
        }
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(
            title: "\(name)",
            subtitle: "\(detail)",
            synonyms: synonyms.map { "\($0)" }
        )
    }
}

struct ShoeQuery: EntityStringQuery {
    @Dependency private var model: AppModel

    @MainActor func entities(for identifiers: [ShoeEntity.ID]) async throws -> [ShoeEntity] {
        let session = try model.requireSession()
        if !identifiers.allSatisfy({ session.shoeNaming.name(id: $0) != nil }) { await session.loadShoes() }
        let naming = session.shoeNaming
        return identifiers.compactMap(naming.name(id:)).map { ShoeEntity($0, units: session.units) }
    }

    @MainActor func entities(matching string: String) async throws -> [ShoeEntity] {
        let session = try model.requireSession()
        // The shoe may have been added or named on the web since the app was last open.
        await session.loadShoes()
        return session.shoeNaming.matches(for: string).map { ShoeEntity($0, units: session.units) }
    }

    /// The rotation, in the athlete's order. Siri learns these names for the spoken phrases.
    @MainActor func suggestedEntities() async throws -> [ShoeEntity] {
        guard let session = model.session else { return [] }
        if session.shoes.isEmpty { await session.loadShoes() }
        return session.shoeNaming.names.map { ShoeEntity($0, units: session.units) }
    }
}

extension AppSession {
    var shoeNaming: ShoeNaming {
        ShoeNaming(shoes) { units.distance(meters: $0.totalDistanceMeters) }
    }
}

// MARK: - Run

struct RunEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Run"
    static let defaultQuery = RunQuery()

    let id: String
    let title: String
    let subtitle: String

    @MainActor init(_ run: SyncedRun, session: AppSession) {
        id = run.id
        title = DateFormatting.weekdayMonthDay(run.localDay(in: session.timeZone))
        subtitle = "\(session.units.distance(meters: run.distanceMeters)) · \(run.name)"
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: "\(subtitle)")
    }
}

struct RunQuery: EntityQuery {
    @Dependency private var model: AppModel

    @MainActor func entities(for identifiers: [RunEntity.ID]) async throws -> [RunEntity] {
        let session = try model.requireSession()
        if !session.hasLoadedRuns { try await session.loadRuns() }
        return session.runs.filter { identifiers.contains($0.id) }.map { RunEntity($0, session: session) }
    }

    @MainActor func suggestedEntities() async throws -> [RunEntity] {
        let session = try model.requireSession()
        if session.settings == nil { await session.loadSettings() }
        try await session.loadRuns()
        return session.runs.from(source: session.settings?.dataSource).prefix(20).map { RunEntity($0, session: session) }
    }
}

// MARK: - Intent

/// "Hey Siri, link my Pegasus to my run in SlopMiles."
struct LinkShoeToRunIntent: AppIntent {
    static let title: LocalizedStringResource = "Link Shoe to Run"
    static let description = IntentDescription("Records which shoe you wore on your latest run, or on one you pick, and adds its miles to the shoe.")

    @Parameter(title: "Shoe", requestValueDialog: "Which shoe did you wear?")
    var shoe: ShoeEntity

    @Parameter(title: "Run", description: "Leave empty for your latest run.")
    var run: RunEntity?

    @Dependency private var model: AppModel

    static var parameterSummary: some ParameterSummary {
        Summary("Link \(\.$shoe) to \(\.$run)")
    }

    init() {}

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        let session = try model.requireSession()
        let target = try await findRun(session)
        let label = Self.describe(target, session: session)

        let naming = session.shoeNaming
        guard var chosen = naming.name(id: shoe.id) else {
            throw IntentFailure(String(localized: "That shoe isn't in your rotation anymore."))
        }
        if chosen.shoes.count > 1 {
            let pick = try await $shoe.requestDisambiguation(
                among: chosen.shoes.compactMap { naming.name(id: $0.id) }.map { ShoeEntity($0, units: session.units) },
                dialog: "Which \(chosen.title)?"
            )
            guard let picked = naming.name(id: pick.id) else { return .result(dialog: "Nothing changed.") }
            chosen = picked
        }
        let worn = chosen.shoes[0], wornName = chosen.title

        if target.shoeId == worn.id {
            return .result(dialog: "\(wornName) is already linked to \(label).")
        }
        // Siri picked the run, so check before linking an older one or replacing another shoe.
        let previous = session.shoe(id: target.shoeId)
        if let previous {
            try await requestConfirmation(dialog: "\(label.capitalizedFirst) has \(naming.title(of: previous)). Replace it with \(wornName)?")
        } else if run == nil, target.localDay(in: session.timeZone) != session.today {
            try await requestConfirmation(dialog: "Your latest synced run is \(label). Link \(wornName) to it?")
        }

        do {
            try await session.setRunShoe(runID: target.id, shoeID: worn.id)
        } catch {
            throw IntentFailure(error.localizedDescription)
        }
        let total = session.shoe(id: worn.id).map { session.units.distance(meters: $0.totalDistanceMeters) }
        return .result(dialog: total.map { "Linked \(wornName) to \(label). It now has \($0)." } ?? "Linked \(wornName) to \(label).")
    }

    @MainActor private func findRun(_ session: AppSession) async throws -> SyncedRun {
        if session.settings == nil { await session.loadSettings() }
        if session.shoes.isEmpty { await session.loadShoes() }
        // A run that just ended may still be only in Apple Health.
        if run == nil, session.usesAppleHealth { await Self.uploadHealth(session, waitingUpTo: .seconds(10)) }
        do {
            try await session.loadRuns()
        } catch {
            throw IntentFailure(error.localizedDescription)
        }
        let runs = session.runs.from(source: session.settings?.dataSource)
        guard let found = run.map({ picked in runs.first { $0.id == picked.id } }) ?? runs.first else {
            throw IntentFailure(String(localized: "SlopMiles has no run to link yet."))
        }
        return found
    }

    /// Uploads new Health workouts, but goes on without them if that takes long or the phone is
    /// locked, when Health can't be read. The upload itself carries on.
    @MainActor private static func uploadHealth(_ session: AppSession, waitingUpTo limit: Duration) async {
        let (finished, signal) = AsyncStream.makeStream(of: Void.self)
        Task {
            try? await session.health.sync(reason: .foreground)
            signal.finish()
        }
        let timeout = Task {
            try? await Task.sleep(for: limit)
            signal.finish()
        }
        for await _ in finished {}
        timeout.cancel()
    }

    /// "today's 5.2 mi run", or "your 5.2 mi run on Thursday, Dec 24".
    @MainActor static func describe(_ run: SyncedRun, session: AppSession) -> String {
        let distance = session.units.distance(meters: run.distanceMeters)
        let day = run.localDay(in: session.timeZone)
        return day == session.today
            ? String(localized: "today's \(distance) run")
            : String(localized: "your \(distance) run on \(DateFormatting.weekdayMonthDay(day))")
    }
}

/// An error whose message Siri reads out.
nonisolated struct IntentFailure: Error, CustomLocalizedStringResourceConvertible {
    let message: String
    init(_ message: String) { self.message = message }
    var localizedStringResource: LocalizedStringResource { "\(message)" }
}

private extension String {
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

extension AppModel {
    var session: AppSession? {
        if case .signedIn(let session) = phase { return session }
        return nil
    }

    fileprivate func requireSession() throws -> AppSession {
        guard let session else {
            throw IntentFailure(String(localized: "Open SlopMiles and connect to your server first."))
        }
        return session
    }
}

// MARK: - Spoken phrases

struct SlopMilesShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: LinkShoeToRunIntent(),
            phrases: [
                // First, because the tip in Settings shows this one and leaves placeholders unfilled.
                "Link a shoe to my run in \(.applicationName)",
                "Link \(\.$shoe) to my run in \(.applicationName)",
                "Link my \(\.$shoe) to my run in \(.applicationName)",
                "Link \(\.$shoe) to my last run in \(.applicationName)",
                "I ran in my \(\.$shoe) in \(.applicationName)",
                "Link my shoes in \(.applicationName)",
            ],
            shortTitle: "Link Shoe to Run",
            systemImageName: "shoe.2.fill"
        )
    }
}
