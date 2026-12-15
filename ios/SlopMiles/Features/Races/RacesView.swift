import SwiftUI

/// The Races tab, as on the web: a month calendar, an inline add/edit form, then the race lists.
struct RacesView: View {
    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    @State private var month = Calendar.current.dateInterval(of: .month, for: .now)?.start ?? .now
    @State private var draft = RaceDraft(date: DateFormatting.dayString(from: .now), distance: "")
    @State private var formDate = Date.now
    @State private var editingID: String?
    @State private var isSaving = false
    @State private var pendingDelete: RaceEvent?
    @State private var syncedInitialToday: String?
    @State private var error: ErrorMessage?
    @FocusState private var focusedField: Field?

    private enum Field: Hashable { case distance, name, goal, notes }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 28) {
                    if let loadError = session.racesLoadError { loadErrorBanner(loadError) }
                    calendar(proxy: proxy)
                    form
                        .id("form")
                        .padding(.top, 24)
                        .overlay(alignment: .top) { Hairline() }
                    raceList(title: String(localized: "Upcoming"), races: session.upcomingRaces, emptyText: upcomingEmptyText, proxy: proxy)
                    if !session.pastRaces.isEmpty {
                        raceList(title: String(localized: "Past"), races: session.pastRaces, emptyText: nil, proxy: proxy)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 20)
                .padding(.bottom, 32)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .slopScreenBackground()
        .onAppear { syncInitialDayIfUntouched() }
        .onChange(of: session.today) { _, _ in syncInitialDayIfUntouched() }
        .refreshable { await session.loadRaces() }
        .confirmationDialog(
            "Remove \(pendingDelete?.name ?? "race")?",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible,
            presenting: pendingDelete
        ) { race in
            Button("Remove Race", role: .destructive) {
                Task {
                    await $error.capture("Couldn't remove race") {
                        try await session.deleteRace(race)
                        if editingID == race.id { resetForm() }
                    }
                }
            }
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
        return String(localized: "No upcoming races. Add one above and your coach will plan around it.")
    }

    // MARK: Calendar

    private func calendar(proxy: ScrollViewProxy) -> some View {
        let racesByDate = Dictionary(grouping: session.races, by: \.date)
        let today = session.today
        let selectedDay = DateFormatting.dayString(from: formDate)
        return VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(month.formatted(.dateTime.month(.wide).year()))
                    .displayFont(22)
                Spacer()
                HStack(spacing: 6) {
                    monthButton("chevron.left", label: "Previous month") { shiftMonth(-1) }
                    Button("Today") { showMonth(of: todayDate) }
                        .bodyFont(12, weight: .bold)
                        .foregroundStyle(theme.accent)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 36)
                        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(SlopTheme.borderStrong))
                        .buttonStyle(.plain)
                    monthButton("chevron.right", label: "Next month") { shiftMonth(1) }
                }
            }

            VStack(spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(weekdaySymbols, id: \.self) { symbol in
                        Text(symbol.uppercased())
                            .bodyFont(11, weight: .bold)
                            .tracking(0.5)
                            .foregroundStyle(SlopTheme.muted)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                    }
                }
                .background(theme.panel.opacity(0.8))
                Hairline()
                Grid(horizontalSpacing: 1, verticalSpacing: 1) {
                    ForEach(Array(cells.chunked(into: 7).enumerated()), id: \.offset) { _, row in
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { _, day in
                                cell(day, racesByDate: racesByDate, today: today, selectedDay: selectedDay, proxy: proxy)
                            }
                        }
                    }
                }
                .background(Color(light: 0x000000, dark: 0xFFFFFF, lightAlpha: 0.06, darkAlpha: 0.08))
            }
            .slopOutlined()
        }
    }

    private var weekdaySymbols: [String] {
        let calendar = Calendar.current
        let symbols = calendar.shortWeekdaySymbols
        let first = calendar.firstWeekday - 1
        return Array(symbols[first...] + symbols[..<first])
    }

    /// Day strings for the month grid, `nil` for leading/trailing blanks. Always six weeks, so
    /// the form below doesn't jump when picking a date there changes the month.
    private var cells: [String?] {
        let calendar = Calendar.current
        guard let range = calendar.range(of: .day, in: .month, for: month) else { return [] }
        let weekday = calendar.component(.weekday, from: month)
        let leading = (weekday - calendar.firstWeekday + 7) % 7
        var cells: [String?] = Array(repeating: nil, count: leading)
        for day in range {
            if let date = calendar.date(byAdding: .day, value: day - 1, to: month) {
                cells.append(DateFormatting.dayString(from: date))
            }
        }
        while cells.count < 6 * 7 { cells.append(nil) }
        return cells
    }

    @ViewBuilder
    private func cell(_ day: String?, racesByDate: [String: [RaceEvent]], today: String, selectedDay: String, proxy: ScrollViewProxy) -> some View {
        if let day {
            let races = racesByDate[day] ?? []
            let isToday = day == today
            let isSelected = day == selectedDay
            Button {
                select(day, races: races)
                scrollToForm(proxy)
            } label: {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 2) {
                        Text(String(Int(day.suffix(2)) ?? 0))
                            .monoFont(isToday ? 10 : 11)
                            .foregroundStyle(isToday ? .white : SlopTheme.ink)
                            .padding(.horizontal, isToday ? 6 : 0)
                            .padding(.vertical, isToday ? 2 : 0)
                            .background(isToday ? theme.accentSolid : .clear, in: .rect(cornerRadius: 6))
                        Spacer(minLength: 0)
                        if races.count > 1 {
                            // The chip below names the first race.
                            Text(verbatim: "+\(races.count - 1)")
                                .bodyFont(10, weight: .bold)
                                .foregroundStyle(theme.accent)
                                .fixedSize()
                        } else if !races.isEmpty {
                            Image(systemName: "flag.fill")
                                .font(.system(size: 9))
                                .foregroundStyle(theme.accent)
                        }
                    }
                    Spacer(minLength: 0)
                    if let race = races.first {
                        Text(race.distance)
                            .bodyFont(10, weight: .bold)
                            .lineLimit(1)
                            .padding(.horizontal, 4)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(theme.highlight, in: .rect(cornerRadius: 4))
                    }
                }
                .padding(6)
                .frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
                .background(Rectangle().fill(isSelected ? theme.softTint.opacity(0.8) : !races.isEmpty ? Color(light: Hue.rose.c50, dark: Hue.rose.c500, lightAlpha: 0.6, darkAlpha: 0.12) : theme.ground))
                .overlay {
                    if isSelected { Rectangle().strokeBorder(theme.accent, lineWidth: 2) }
                }
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(races.isEmpty ? DateFormatting.monthDay(day) : "\(DateFormatting.monthDay(day)), \(races.map(\.name).joined(separator: ", "))")
            .accessibilityAddTraits(isSelected ? .isSelected : [])
        } else {
            Rectangle()
                .fill(theme.panel.opacity(0.45))
                .frame(maxWidth: .infinity, minHeight: 56)
                .accessibilityHidden(true)
        }
    }

    private func monthButton(_ symbol: String, label: LocalizedStringKey, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(SlopTheme.body)
                .frame(width: 36, height: 36)
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(SlopTheme.borderStrong))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }

    /// Tapping a day moves the form there: a day's only race opens for editing, and any other day
    /// starts a new race. A race being added keeps what's typed; one being edited doesn't.
    private func select(_ day: String, races: [RaceEvent]) {
        if races.count == 1 {
            // Tapping the race that's already open keeps its unsaved changes.
            if editingID != races[0].id { startEditing(races[0]) }
        } else if editingID != nil {
            resetForm(to: day)
        }
        formDate = DateFormatting.parseDay(day) ?? formDate
        focusedField = nil
    }

    private func scrollToForm(_ proxy: ScrollViewProxy) {
        withAnimation { proxy.scrollTo("form", anchor: .top) }
    }

    private func showMonth(of date: Date) {
        month = Calendar.current.dateInterval(of: .month, for: date)?.start ?? month
    }

    /// The server's today, at this phone's midnight.
    private var todayDate: Date { DateFormatting.parseDay(session.today) ?? .now }

    private func shiftMonth(_ delta: Int) {
        month = Calendar.current.date(byAdding: .month, value: delta, to: month) ?? month
    }

    // MARK: Form

    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text(editingID == nil ? "Add Race" : "Edit Race")
                    .displayFont(20)
                Spacer()
                if editingID != nil {
                    Button("Cancel") { resetForm() }
                        .buttonStyle(GhostButtonStyle())
                }
            }

            FieldLabel(String(localized: "Date")) {
                DatePicker("Date", selection: Binding(
                    get: { formDate },
                    set: { date in
                        formDate = date
                        showMonth(of: date)
                    }
                ), displayedComponents: .date)
                    .labelsHidden()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .slopField()
                otherRacesOnDay
            }

            FieldLabel(String(localized: "Distance")) {
                TextField("5K, Half Marathon…", text: $draft.distance)
                    .focused($focusedField, equals: .distance)
                    .slopField(focused: focusedField == .distance)
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(RaceDraft.commonDistances, id: \.self) { preset in
                        let selected = draft.distance == preset
                        Button(preset) { draft.distance = preset }
                            .bodyFont(12, weight: .semibold)
                            .foregroundStyle(selected ? theme.accent : SlopTheme.body)
                            .padding(.horizontal, 10)
                            .frame(minHeight: 32)
                            .background(selected ? theme.softTint : theme.panel, in: .rect(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(selected ? theme.accent.opacity(0.4) : SlopTheme.borderStrong))
                            .buttonStyle(.plain)
                    }
                }
                .padding(.top, 2)
            }

            FieldLabel(String(localized: "Name")) {
                TextField("Lakefront Half", text: $draft.name)
                    .focused($focusedField, equals: .name)
                    .slopField(focused: focusedField == .name)
            }

            FieldLabel(String(localized: "Goal Time")) {
                TextField("1:40:00", text: $draft.goalTime)
                    .keyboardType(.numbersAndPunctuation)
                    .focused($focusedField, equals: .goal)
                    .slopField(focused: focusedField == .goal)
                    .monoFont(16, weight: .regular)
            }

            FieldLabel(String(localized: "Notes")) {
                TextField("A-race, hilly back half…", text: $draft.notes, axis: .vertical)
                    .lineLimit(2...6)
                    .focused($focusedField, equals: .notes)
                    .slopField(focused: focusedField == .notes, minHeight: 72)
            }

            Button {
                Task { await save() }
            } label: {
                HStack(spacing: 6) {
                    if isSaving { ProgressView().tint(.white) } else { Image(systemName: editingID == nil ? "plus" : "checkmark") }
                    Text(editingID == nil ? "Add Race" : "Save Changes")
                }
            }
            .buttonStyle(AccentButtonStyle())
            .disabled(isSaving || draft.distance.nonEmpty == nil)
        }
    }

    /// The races already on the form's day, so a day with several can be edited from the calendar.
    @ViewBuilder
    private var otherRacesOnDay: some View {
        let day = DateFormatting.dayString(from: formDate)
        let races = session.races.filter { $0.date == day && $0.id != editingID }
        if !races.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(editingID == nil ? "Already on this day. Tap to edit:" : "Also on this day. Tap to edit:")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(races) { race in
                        Button { startEditing(race) } label: {
                            Label(race.name, systemImage: "pencil").labelStyle(TightLabelStyle())
                        }
                        .buttonStyle(OutlineButtonStyle(compact: true))
                        .accessibilityLabel("Edit \(race.name)")
                    }
                }
            }
            .padding(.top, 2)
        }
    }

    private func startEditing(_ race: RaceEvent) {
        editingID = race.id
        draft = RaceDraft(race)
        formDate = DateFormatting.parseDay(race.date) ?? formDate
        focusedField = nil
        showMonth(of: formDate)
    }

    /// Aligns the untouched initial form date and calendar month with the server's `today`.
    private func syncInitialDayIfUntouched() {
        let today = session.today
        guard syncedInitialToday != today else { return }
        syncedInitialToday = today
        guard editingID == nil,
              draft.distance.isEmpty,
              draft.name.isEmpty,
              draft.goalTime.isEmpty,
              draft.notes.isEmpty,
              DateFormatting.dayString(from: formDate) != today else { return }
        resetForm(to: today)
    }

    /// Back to a blank new race, today unless given a day.
    private func resetForm(to day: String? = nil) {
        let day = day ?? session.today
        editingID = nil
        draft = RaceDraft(date: day, distance: "")
        formDate = DateFormatting.parseDay(day) ?? .now
        focusedField = nil
        showMonth(of: formDate)
    }

    private func save() async {
        isSaving = true
        defer { isSaving = false }
        var body = draft
        body.date = DateFormatting.dayString(from: formDate)
        body.distance = draft.distance.trimmingCharacters(in: .whitespaces)
        if body.name.nonEmpty == nil { body.name = body.distance }
        await $error.capture("Couldn't save race") {
            try await session.saveRace(body, id: editingID)
            resetForm()
            // Keep the race that was just saved in view.
            if let saved = DateFormatting.parseDay(body.date) { showMonth(of: saved) }
        }
    }

    // MARK: Lists

    private func raceList(title: String, races: [RaceEvent], emptyText: String?, proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("\(title) (\(races.count))")
                .displayFont(18)
            if races.isEmpty, let emptyText {
                Text(emptyText)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.muted)
                    .padding(.top, 8)
            }
            ForEach(Array(races.enumerated()), id: \.element.id) { index, race in
                if index > 0 { Hairline() }
                RaceRow(race: race, today: session.today) {
                    startEditing(race)
                    scrollToForm(proxy)
                } onRemove: {
                    pendingDelete = race
                }
            }
        }
        .padding(.top, 28)
        .overlay(alignment: .top) { Hairline() }
    }
}

private struct RaceRow: View {
    let race: RaceEvent
    let today: String
    let onEdit: () -> Void
    let onRemove: () -> Void

    @Environment(\.slop) private var theme

    var body: some View {
        let days = DateFormatting.daysBetween(today, race.date) ?? 0
        VStack(alignment: .leading, spacing: 6) {
            FlowLayout(spacing: 10, lineSpacing: 4) {
                Text(race.name)
                    .displayFont(16)
                Text(race.distance)
                    .bodyFont(11, weight: .bold)
                    .foregroundStyle(theme.accent)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 2)
                    .background(theme.softTint, in: .rect(cornerRadius: 6))
                Text(Self.countdown(days))
                    .monoFont(12)
                    .foregroundStyle(days < 0 ? SlopTheme.muted : Hue.emerald.strongText)
            }
            HStack(spacing: 0) {
                Text(DateFormatting.parseDay(race.date)?.formatted(.dateTime.month(.abbreviated).day().year()) ?? race.date)
                    .monoFont(12, weight: .regular)
                if let goal = race.goalTime?.nonEmpty {
                    DotSeparator()
                    Text("Goal \(Text(goal).font(.system(size: 12, weight: .bold, design: .monospaced)).foregroundStyle(SlopTheme.ink))")
                }
            }
            .foregroundStyle(SlopTheme.muted)
            .bodyFont(12)
            if let notes = race.notes?.nonEmpty {
                Text(notes)
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.secondary)
                    .padding(.leading, 12)
                    .overlay(alignment: .leading) { Rectangle().fill(SlopTheme.borderStrong).frame(width: 2) }
                    .padding(.top, 2)
            }
            HStack(spacing: 4) {
                Button(action: onEdit) {
                    Label("Edit", systemImage: "pencil").labelStyle(TightLabelStyle())
                }
                Button(action: onRemove) {
                    Label("Remove", systemImage: "trash").labelStyle(TightLabelStyle())
                }
            }
            .buttonStyle(GhostButtonStyle())
            .padding(.leading, -10)
        }
        .padding(.vertical, 14)
    }

    /// `formatCountdown` in RacesView.tsx.
    static func countdown(_ days: Int) -> String {
        if days < 0 { return String(localized: "\(-days)d ago") }
        if days == 0 { return String(localized: "Race Day") }
        if days == 1 { return String(localized: "Tomorrow") }
        if days <= 14 { return String(localized: "in \(days)d") }
        let weeks = days / 7, rest = days % 7
        return rest == 0 ? String(localized: "in \(weeks)w") : String(localized: "in \(weeks)w \(rest)d")
    }
}
