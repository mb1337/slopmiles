import SwiftUI

/// The brand at the top of the iPad sidebar, like the web's rail.
struct SidebarBrand: View {
    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 10) {
            MascotTile(size: 36)
            Text("\(Text("Slop").foregroundStyle(SlopTheme.ink))\(Text("Miles").foregroundStyle(theme.accent))")
                .displayFont(20)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
        .accessibilityElement()
        .accessibilityLabel("SlopMiles")
    }
}

/// The settings pages, shown under Settings in the iPad sidebar while it's selected.
struct SidebarSettingsPages: View {
    @Binding var page: SettingsView.Page

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    var body: some View {
        VStack(spacing: 2) {
            ForEach(SettingsView.Page.allCases) { item in
                let active = page == item
                Button {
                    page = item
                } label: {
                    Text(item.title(isLocal: session.isLocal))
                        .bodyFont(15, weight: active ? .semibold : .regular)
                        .foregroundStyle(active ? theme.accent : SlopTheme.body)
                        // Lines up with the tab titles above.
                        .padding(.leading, 35)
                        .padding(.trailing, 12)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(.rect)
                        .pointerHighlight(cornerRadius: 12)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Settings pages")
    }
}

/// The foot of the iPad sidebar, like the web's rail: the next race, and when runs last synced.
struct SidebarStatus: View {
    let onOpenRaces: () -> Void

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var error: ErrorMessage?

    var body: some View {
        // The sidebar measures this when it appears and not again as races and runs load, and centers what
        // outgrows that, past the bottom edge. So it always takes the height of both rows.
        ZStack(alignment: .bottom) {
            rows(race: (name: " ", detail: " ", countdown: " "), showsSync: true)
                .hidden()
            rows(race: session.upcomingRaces.first.map(raceText), showsSync: !session.isLocal || session.health.isEnabled)
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 20)
        .errorAlert($error)
    }

    private typealias RaceText = (name: String, detail: String, countdown: String)

    private func raceText(_ race: RaceEvent) -> RaceText {
        let days = DateFormatting.daysBetween(session.today, race.date) ?? 0
        return (
            name: race.name,
            detail: "\(DateFormatting.monthDay(race.date)) · \(race.goalTime?.nonEmpty ?? race.distance)",
            countdown: days == 0 ? String(localized: "Today") : String(localized: "\(days)d")
        )
    }

    private func rows(race: RaceText?, showsSync: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let race {
                nextRace(race)
                if showsSync { Hairline().padding(.horizontal, 12) }
            }
            if showsSync { sync }
        }
    }

    private func nextRace(_ race: RaceText) -> some View {
        Button(action: onOpenRaces) {
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    EyebrowText(String(localized: "Next Race"), color: theme.accent)
                    Spacer(minLength: 8)
                    Text(race.countdown)
                        .monoFont(11)
                        .foregroundStyle(theme.accent)
                }
                Text(race.name)
                    .displayFont(15)
                    .foregroundStyle(SlopTheme.ink)
                Text(race.detail)
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.secondary)
            }
            .lineLimit(1)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .contentShape(.rect)
            .pointerHighlight(cornerRadius: 12)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens Races")
    }

    private var sync: some View {
        let isSyncing = session.isSyncing
        return Button {
            Task { await $error.capture("Couldn't sync with \(session.dataSourceLabel)") { try await session.syncRuns() } }
        } label: {
            HStack(spacing: 8) {
                Circle()
                    .fill(isSyncing ? theme.accent : session.hasSyncProblem ? Hue.rose.solid : Hue.emerald.solid)
                    .frame(width: 8, height: 8)
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    Text(status(now: context.date))
                        .bodyFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.body)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "arrow.trianglehead.2.clockwise")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(theme.accent)
                    .symbolEffect(.rotate, options: .repeat(.continuous), isActive: isSyncing)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .contentShape(.rect)
            .pointerHighlight(cornerRadius: 12)
        }
        .buttonStyle(.plain)
        .disabled(isSyncing)
        .accessibilityLabel("Sync \(session.dataSourceLabel)")
        .accessibilityValue(status(now: .now))
    }

    private func status(now: Date) -> String {
        if session.isSyncing { return String(localized: "Syncing…") }
        if session.hasSyncProblem { return String(localized: "Sync failed") }
        guard let date = session.lastSyncDate else { return session.dataSourceLabel }
        return "\(session.dataSourceLabel) · \(DateFormatting.ago(date, now: now))"
    }
}

// MARK: - Menu bar

extension FocusedValues {
    /// The section the frontmost window shows, for the menu bar's Go menu.
    @Entry var section: Binding<MainTabView.Section>?
}

/// The iPad menu bar's Go menu, whose shortcuts also work from a hardware keyboard.
struct AppCommands: Commands {
    @FocusedBinding(\.section) private var section
    @FocusedValue(AppSession.self) private var session

    var body: some Commands {
        CommandMenu("Go") {
            ForEach(Array(MainTabView.Section.shown(hasCoach: session?.hasCoach ?? true).enumerated()), id: \.element) { index, item in
                Button(item.title) { section = item }
                    .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")))
                    .disabled(section == nil)
            }
            Divider()
            Button("Sync Runs") {
                // A failure shows on Training and in the sidebar.
                Task { [session] in try? await session?.syncRuns() }
            }
            .keyboardShortcut("r")
            .disabled(session == nil || session?.isSyncing == true)
        }
    }
}
