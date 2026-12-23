import SwiftUI

/// Adds or edits a race and, once it has been run, its result (RaceFormDialog.tsx).
struct RaceEditorSheet: View {
    let race: RaceEvent? // nil => Add Race
    var suggestedResult: SuggestedRaceResult?
    /// Opens with the cursor in the finish time.
    var focusResult = false

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.dismiss) private var dismiss

    @State private var draft = RaceDraft(date: "", distance: "")
    @State private var date = Date.now
    @State private var isSaving = false
    @State private var duplicate: RaceEvent?
    @State private var error: ErrorMessage?
    @FocusState private var focusedField: Field?

    private enum Field: Hashable { case distance, name, goal, finish, notes }

    private var day: String { DateFormatting.dayString(from: date) }
    private var canHaveResult: Bool { day <= session.today }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    FieldLabel(String(localized: "Date")) {
                        DatePicker("Date", selection: $date, displayedComponents: .date)
                            .labelsHidden()
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .slopField()
                    }

                    FieldLabel(String(localized: "Distance")) {
                        TextField("5K, Half Marathon…", text: $draft.distance)
                            .focused($focusedField, equals: .distance)
                            .slopField(focused: focusedField == .distance)
                        distancePresets
                            .padding(.top, 2)
                    }

                    FieldLabel(String(localized: "Name")) {
                        TextField("Lakefront Half", text: $draft.name)
                            .textInputAutocapitalization(.words)
                            .focused($focusedField, equals: .name)
                            .slopField(focused: focusedField == .name)
                    }

                    HStack(alignment: .top, spacing: 12) {
                        timeField(String(localized: "Goal Time"), prompt: "1:40:00", text: $draft.goalTime, field: .goal)
                        if canHaveResult {
                            timeField(String(localized: "Finish Time"), prompt: "1:39:12", text: finishTime, field: .finish)
                        }
                    }
                    if canHaveResult, let suggestedResult, let race,
                       day == race.date,
                       draft.distance.trimmingCharacters(in: .whitespaces) == race.distance,
                       draft.finishTime != suggestedResult.finishTime {
                        Button("Use \(suggestedResult.finishTime) from your run") {
                            draft.finishTime = suggestedResult.finishTime
                            draft.finishRunId = suggestedResult.runId
                        }
                        .buttonStyle(OutlineButtonStyle(compact: true))
                        .padding(.top, -8)
                    }

                    FieldLabel(String(localized: "Notes")) {
                        TextField(
                            canHaveResult ? "Even splits, warm day…" : "A-race, hilly back half…",
                            text: $draft.notes, axis: .vertical
                        )
                        .lineLimit(2...6)
                        .focused($focusedField, equals: .notes)
                        .slopField(focused: focusedField == .notes, minHeight: 72)
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .slopScreenBackground()
            .navigationTitle(race == nil ? "Add Race" : "Edit Race")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                        .disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        Task { await save() }
                    } label: {
                        if isSaving {
                            ProgressView()
                        } else {
                            Text(race == nil ? "Add" : "Save").bold()
                        }
                    }
                    .disabled(isSaving || draft.distance.nonEmpty == nil)
                    .confirmationDialog(
                        "\(duplicate?.name ?? "") is already on \(DateFormatting.monthDay(day)).",
                        isPresented: Binding(get: { duplicate != nil }, set: { if !$0 { duplicate = nil } }),
                        titleVisibility: .visible
                    ) {
                        Button("Keep Both") { Task { await save(allowingDuplicate: true) } }
                    }
                }
            }
        }
        .interactiveDismissDisabled(isSaving)
        .onAppear { hydrate() }
        .errorAlert($error)
    }

    /// Typing a time detaches it from the run it came from.
    private var finishTime: Binding<String> {
        Binding(
            get: { draft.finishTime },
            set: { value in
                guard value != draft.finishTime else { return }
                draft.finishTime = value
                draft.finishRunId = nil
            }
        )
    }

    private func timeField(_ label: String, prompt: String, text: Binding<String>, field: Field) -> some View {
        FieldLabel(label) {
            TextField(prompt, text: text)
                .keyboardType(.numbersAndPunctuation)
                .autocorrectionDisabled()
                .focused($focusedField, equals: field)
                .slopField(focused: focusedField == field)
                .monoFont(16, weight: .regular)
        }
    }

    private var distancePresets: some View {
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
                    .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
    }

    private func hydrate() {
        guard draft.date.isEmpty else { return }
        if let race {
            draft = RaceDraft(race)
            if race.name == race.distance { draft.name = "" }
        } else {
            draft.date = session.today
        }
        date = DateFormatting.parseDay(draft.date) ?? .now
        if focusResult { focusedField = .finish }
    }

    private func save(allowingDuplicate: Bool = false) async {
        var body = draft
        body.date = day
        body.distance = draft.distance.trimmingCharacters(in: .whitespaces)
        body.name = draft.name.nonEmpty ?? body.distance
        if !canHaveResult { body.finishTime = "" }
        if body.finishTime.nonEmpty == nil { body.finishRunId = nil }

        if !allowingDuplicate, let match = session.races.first(where: { other in
            other.id != race?.id && other.date == body.date
                && other.distance.caseInsensitiveCompare(body.distance) == .orderedSame
                && other.name.caseInsensitiveCompare(body.name) == .orderedSame
        }) {
            duplicate = match
            return
        }

        isSaving = true
        defer { isSaving = false }
        await $error.capture("Couldn't save race") {
            try await session.saveRace(body, id: race?.id)
            dismiss()
        }
    }
}
