import SwiftUI

/// The Races tab, as on the web: VDOT with predicted times, races and their results (side by side
/// where there is room), then training trends.
struct RacesView: View {
    @Environment(AppSession.self) private var session

    @State private var editor: Editor?
    @State private var busyRaceID: String?
    @State private var error: ErrorMessage?
    @State private var loadedFitnessInputs: FitnessInputs?
    @State private var isSplit = false

    private struct Editor: Identifiable {
        var race: RaceEvent?
        var focusResult = false
        var id: String { race?.id ?? "new" }
    }

    /// What the fitness data is worked out from; it reloads when any of these change.
    private struct FitnessInputs: Hashable {
        var races: [RaceEvent]
        var vdotUpdatedAt: String?
        var lastRunSync: String?
        var today: String
    }

    var body: some View {
        let insights = Dictionary(
            (session.fitness?.races ?? []).map { ($0.raceId, $0) }, uniquingKeysWith: { first, _ in first }
        )
        let fitnessInputs = FitnessInputs(
            races: session.races,
            vdotUpdatedAt: session.settings?.currentVdot?.updatedAt,
            lastRunSync: session.lastRunSync,
            today: session.today
        )
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                if let loadError = session.racesLoadError { loadErrorBanner(loadError) }
                VdotSection(vdot: session.settings?.currentVdot, fitness: session.fitness)
                SplitRow(spacing: 40, stackedSpacing: 28) {
                    SettingsSection(String(localized: "Upcoming Races"), headingHeight: isSplit ? 48 : 0) {
                        Button { editor = Editor() } label: {
                            Label("Add Race", systemImage: "plus").labelStyle(TightLabelStyle(iconColor: .white))
                        }
                        .buttonStyle(AccentButtonStyle(fullWidth: false))
                    } content: {
                        if session.upcomingRaces.isEmpty {
                            Text(upcomingEmptyText)
                                .bodyFont(14)
                                .foregroundStyle(SlopTheme.muted)
                        } else {
                            rows(session.upcomingRaces, insights: insights)
                        }
                    }
                    if !session.pastRaces.isEmpty {
                        SettingsSection(String(localized: "Results"), headingHeight: isSplit ? 48 : 0) {
                            rows(session.pastRaces, insights: insights)
                        }
                    }
                }
                SettingsSection(String(localized: "Fitness Trends")) { trends }
            }
            .splitPageMargins(isSplit: isSplit)
        }
        .swipeableRows()
        .measuresSplit($isSplit)
        .slopScreenBackground()
        .task(id: fitnessInputs) {
            guard session.fitness == nil || loadedFitnessInputs != fitnessInputs else { return }
            await session.loadFitness()
            guard !Task.isCancelled, let fitness = session.fitness else { return }
            loadedFitnessInputs = FitnessInputs(
                races: fitnessInputs.races,
                vdotUpdatedAt: fitness.currentVdot?.updatedAt,
                lastRunSync: fitnessInputs.lastRunSync,
                today: fitnessInputs.today
            )
        }
        .refreshable {
            async let races: Void = session.loadRaces()
            async let fitness: Void = session.loadFitness()
            _ = await (races, fitness)
        }
        .sheet(item: $editor) { editor in
            RaceEditorSheet(
                race: editor.race,
                suggestedResult: editor.race.flatMap { insights[$0.id]?.suggestedResult },
                focusResult: editor.focusResult
            )
        }
        .errorAlert($error)
    }

    // MARK: Loading

    private func loadErrorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(Hue.rose.strongText)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(session.races.isEmpty ? "Couldn't load your races" : "Couldn't refresh your races")
                    .bodyFont(13, weight: .bold)
                Text(message)
                    .bodyFont(13)
            }
            .foregroundStyle(Hue.rose.strongText)
            Spacer(minLength: 0)
            Button("Try Again") { Task { await session.refreshAll() } }
                .buttonStyle(OutlineButtonStyle(compact: true))
                .disabled(session.isRefreshing)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Hue.rose.solid.opacity(0.35)))
    }

    /// Only says there are no races once the server has said so.
    private var upcomingEmptyText: String {
        if !session.hasLoadedRaces { return String(localized: "Loading your races…") }
        if session.racesLoadError != nil, session.races.isEmpty {
            return String(localized: "Your races will show here once they load.")
        }
        return String(localized: "No upcoming races. Add one and your coach will plan around it.")
    }

    @ViewBuilder
    private var trends: some View {
        if let fitness = session.fitness {
            FitnessCharts(fitness: fitness)
        } else if let message = session.fitnessLoadError {
            VStack(alignment: .leading, spacing: 10) {
                Text("Couldn't load your fitness data. \(message)")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
                Button("Try Again") { Task { await session.loadFitness() } }
                    .buttonStyle(OutlineButtonStyle(compact: true))
            }
        } else {
            Text("Loading your fitness data…")
                .bodyFont(13)
                .foregroundStyle(SlopTheme.muted)
        }
    }

    // MARK: Races

    private func rows(_ races: [RaceEvent], insights: [String: RaceInsight]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(races.enumerated()), id: \.element.id) { index, race in
                if index > 0 { Hairline() }
                RaceRow(
                    race: race,
                    insight: insights[race.id],
                    today: session.today,
                    hasVdot: session.settings?.currentVdot != nil,
                    onEdit: { editor = Editor(race: race) },
                    onAddResult: { editor = Editor(race: race, focusResult: true) },
                    onRemove: {
                        perform(race, failure: "Couldn't remove race") { try await session.deleteRace(race) }
                    },
                    onUseResult: { result in
                        perform(race, failure: "Couldn't save the result") {
                            var draft = RaceDraft(race)
                            draft.finishTime = result.finishTime
                            draft.finishRunId = result.runId
                            try await session.saveRace(draft, id: race.id)
                        }
                    },
                    onUpdateVdot: { update in
                        perform(race, failure: "Couldn't update VDOT") { try await session.saveVdot(update) }
                    }
                )
                .disabled(busyRaceID == race.id)
            }
        }
        // A swiped row slides to the screen's edge, but not over the list beside it.
        .clipShape(Rectangle().inset(by: isSplit ? 0 : -16))
        .padding(.top, -10)
    }

    private func perform(_ race: RaceEvent, failure: LocalizedStringResource, _ action: @escaping () async throws -> Void) {
        Task {
            busyRaceID = race.id
            defer { busyRaceID = nil }
            await $error.capture(failure) { try await action() }
        }
    }
}

private struct RaceRow: View {
    let race: RaceEvent
    let insight: RaceInsight?
    let today: String
    let hasVdot: Bool
    let onEdit: () -> Void
    let onAddResult: () -> Void
    let onRemove: () -> Void
    let onUseResult: (SuggestedRaceResult) -> Void
    let onUpdateVdot: (VdotUpdate) -> Void

    @Environment(\.slop) private var theme
    @State private var confirmingRemoval = false

    var body: some View {
        let days = DateFormatting.daysBetween(today, race.date) ?? 0
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    FlowLayout(spacing: 8, lineSpacing: 4) {
                        Text(race.name)
                            .displayFont(16)
                        if race.distance != race.name {
                            Text(race.distance)
                                .bodyFont(11, weight: .bold)
                                .foregroundStyle(theme.accent)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 2)
                                .background(theme.softTint, in: .rect(cornerRadius: 6))
                        }
                    }
                    FlowLayout(spacing: 12, lineSpacing: 2) {
                        Text(DateFormatting.parseDay(race.date)?.formatted(.dateTime.month(.abbreviated).day().year()) ?? race.date)
                        if race.finishTime == nil, days >= 0 {
                            Text(Self.countdown(days))
                                .fontWeight(.bold)
                                .foregroundStyle(Hue.emerald.strongText)
                        }
                        if let goal = race.goalTime?.nonEmpty { Text("Goal \(goal)") }
                        if let vdot = insight?.resultVdot {
                            Text("VDOT \(vdot.formatted(.number.precision(.fractionLength(1))))")
                        }
                    }
                    .monoFont(12, weight: .regular)
                    .foregroundStyle(SlopTheme.muted)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                headlineTime
            }
            if let notes = race.notes?.nonEmpty {
                Text(notes)
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.secondary)
                    .padding(.leading, 12)
                    .overlay(alignment: .leading) { Rectangle().fill(SlopTheme.borderStrong).frame(width: 2) }
            }
            if hasSuggestions(days) {
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    if let result = insight?.suggestedResult {
                        Button("Use \(result.finishTime) from your run") { onUseResult(result) }
                    }
                    if race.finishTime == nil, days <= 0 {
                        Button(insight?.suggestedResult == nil ? "Add Result" : "Enter Another Time", action: onAddResult)
                    }
                    if let update = insight?.vdotSuggestion {
                        let value = update.value.formatted(.number.precision(.fractionLength(1)))
                        Button(hasVdot ? "Update VDOT to \(value)" : "Set VDOT to \(value)") { onUpdateVdot(update) }
                    }
                }
                .buttonStyle(OutlineButtonStyle(compact: true))
            }
            if #unavailable(iOS 27) {
                HStack(spacing: 4) {
                    Button("Edit", systemImage: "pencil", action: onEdit)
                        .accessibilityLabel("Edit \(race.name)")
                    Button("Remove", systemImage: "trash") { confirmingRemoval = true }
                        .accessibilityLabel("Remove \(race.name)")
                }
                .labelStyle(TightLabelStyle())
                .buttonStyle(GhostButtonStyle())
                .padding(.leading, -10)
            }
        }
        .padding(.vertical, 12)
        .modifier(RaceRowActions(onEdit: onEdit, onRemove: { confirmingRemoval = true }))
        .confirmationDialog("Remove \(race.name)?", isPresented: $confirmingRemoval, titleVisibility: .visible) {
            Button("Remove Race", role: .destructive, action: onRemove)
        } message: {
            if race.finishTime != nil { Text("Its result will be deleted too.") }
        }
    }

    private func hasSuggestions(_ days: Int) -> Bool {
        insight?.suggestedResult != nil || insight?.vdotSuggestion != nil || (race.finishTime == nil && days <= 0)
    }

    /// The result, or what fitness predicts before the race, against the goal.
    @ViewBuilder
    private var headlineTime: some View {
        let seconds = insight?.finishSeconds ?? insight?.predictedSeconds
        if let time = race.finishTime ?? insight?.predictedSeconds.map({ UnitFormatter.duration(seconds: $0) }) {
            VStack(alignment: .trailing, spacing: 1) {
                Text(race.finishTime == nil ? "Predicted" : "Finished")
                    .bodyFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
                Text(time)
                    .monoFont(18)
                if let seconds, let goal = insight?.goalSeconds {
                    Text(Self.goalGap(seconds, goal))
                        .monoFont(12)
                        .foregroundStyle(seconds <= goal ? Hue.emerald.strongText : SlopTheme.muted)
                }
            }
            .fixedSize()
            .accessibilityElement(children: .combine)
        }
    }

    /// `describeGoalGap` in RacesView.tsx.
    static func goalGap(_ seconds: Double, _ goal: Double) -> String {
        let gap = UnitFormatter.duration(seconds: abs(seconds - goal))
        if seconds == goal { return String(localized: "right on goal") }
        return seconds < goal ? String(localized: "\(gap) under goal") : String(localized: "\(gap) over goal")
    }

    /// `formatCountdown` in RacesView.tsx.
    static func countdown(_ days: Int) -> String {
        if days == 0 { return String(localized: "Race Day") }
        if days == 1 { return String(localized: "Tomorrow") }
        if days <= 14 { return String(localized: "in \(days)d") }
        let weeks = days / 7, rest = days % 7
        return rest == 0 ? String(localized: "in \(weeks)w") : String(localized: "in \(weeks)w \(rest)d")
    }
}

/// Edit and Remove as swipe actions, and on a long press. Before iOS 27 only a `List` has swipe
/// actions, so the row shows buttons there instead.
private struct RaceRowActions: ViewModifier {
    let onEdit: () -> Void
    let onRemove: () -> Void

    func body(content: Content) -> some View {
        if #available(iOS 27, *) {
            content
                .contentShape(.rect)
                .swipeActions {
                    // Not `role: .destructive`, which removes the row before the removal is confirmed.
                    swipeButton("Remove", systemImage: "trash", action: onRemove).tint(.red)
                    swipeButton("Edit", systemImage: "pencil", action: onEdit).tint(.indigo)
                }
                .contextMenu {
                    Button("Edit", systemImage: "pencil", action: onEdit)
                    Button("Remove", systemImage: "trash", role: .destructive, action: onRemove)
                }
        } else {
            content
        }
    }

    /// A white icon with its title below in the text color. Outside a `List`, both would otherwise
    /// take the page's text color.
    private func swipeButton(
        _ title: LocalizedStringKey, systemImage: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Label { Text(title).foregroundStyle(SlopTheme.ink) } icon: { Image(systemName: systemImage) }
        }
        .foregroundStyle(.white)
    }
}

private extension View {
    /// Lets rows in this scroll view have swipe actions, where the system supports it.
    @ViewBuilder
    func swipeableRows() -> some View {
        if #available(iOS 27, *) {
            swipeActionsContainer()
        } else {
            self
        }
    }
}
