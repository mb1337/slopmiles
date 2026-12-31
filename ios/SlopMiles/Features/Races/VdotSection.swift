import SwiftUI

/// The athlete's current VDOT, the race times it predicts, and its change history (VdotCard.tsx).
/// The coach also sets it from chat, weekly reviews, and assessments.
struct VdotSection: View {
    let vdot: VdotRecord?
    let fitness: FitnessResponse?

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @Environment(\.units) private var units
    @Environment(\.isSplit) private var isSplit
    @State private var isEditing = false
    @State private var value = ""
    @State private var detail = ""
    @State private var effortDate = Date.now
    @State private var isBusy = false
    @State private var confirmingClear = false
    @State private var showHistory = false
    @State private var error: ErrorMessage?

    private static let range = 20.0...90.0
    /// `VDOT_STALE_DAYS` in shared/vdot.ts.
    private static let staleDays = 84

    private var parsedValue: Double? {
        let normalized = value.replacingOccurrences(of: ",", with: ".")
        guard let number = Double(normalized), Self.range.contains(number) else { return nil }
        return (number * 10).rounded() / 10
    }

    var body: some View {
        SettingsSection(
            String(localized: "VDOT & Predicted Times"),
            showsRule: false
        ) {
            if !isEditing, session.settings != nil {
                Button(vdot == nil ? "Set VDOT" : "Edit") { startEditing() }
                    .buttonStyle(GhostButtonStyle(color: theme.accent))
            }
        } content: {
            if isEditing {
                editor
            } else if let vdot {
                SplitRow(spacing: 40) {
                    summary(vdot)
                        .frame(width: isSplit ? 240 : nil, alignment: .leading)
                    if let predictions = fitness?.predictions, !predictions.isEmpty {
                        predictedTimes(predictions)
                            .padding(.top, isSplit ? 6 : 0)
                    }
                }
            } else if session.settings == nil {
                Text("Your VDOT will show here once it loads.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                Text(!session.hasCoach
                    ? "No VDOT yet. Add a recent race result below, or enter it now to see predicted race times."
                    : "No VDOT yet. Add a recent race result below, let your coach set one, or enter it now to see predicted race times.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            }
            if !isEditing, let history = fitness?.vdotHistory, !history.isEmpty { historyList(history) }
        }
        .errorAlert($error)
    }

    private func summary(_ vdot: VdotRecord) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(vdot.value.formatted(.number.precision(.fractionLength(1))))
                .monoFont(36)
                .accessibilityLabel("VDOT \(vdot.value.formatted(.number.precision(.fractionLength(1))))")
            Text("\(vdot.detail) · \(DateFormatting.monthDay(vdot.effortDate))")
                .bodyFont(14)
                .foregroundStyle(SlopTheme.body)
            Text(vdot.setBy == "coach"
                ? "Set by your coach. It anchors your training paces."
                : "Set by you. It anchors your training paces.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
            if let age = DateFormatting.daysBetween(vdot.effortDate, session.today), age > Self.staleDays {
                Label("Based on an effort over \(Self.staleDays / 7) weeks old.", systemImage: "exclamationmark.triangle")
                    .labelStyle(TightLabelStyle())
                    .bodyFont(12, weight: .bold)
                    .foregroundStyle(Hue.amber.strongText)
                    .padding(.top, 2)
            }
        }
    }

    private func predictedTimes(_ predictions: [RacePrediction]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), alignment: .leading), count: isSplit ? 4 : 2), alignment: .leading, spacing: 12) {
                ForEach(predictions) { prediction in
                    VStack(alignment: .leading, spacing: 1) {
                        Text(prediction.label)
                            .bodyFont(12, weight: .medium)
                            .foregroundStyle(SlopTheme.muted)
                        Text(UnitFormatter.duration(seconds: prediction.seconds))
                            .monoFont(18)
                        Text(units.pace(speedMps: prediction.distanceMeters / prediction.seconds))
                            .monoFont(12, weight: .regular)
                            .foregroundStyle(SlopTheme.muted)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            Text("What you could race now, if you've trained for the distance.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
        }
    }

    private func historyList(_ history: [VdotHistoryEntry]) -> some View {
        DisclosureGroup(isExpanded: $showHistory) {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(history.enumerated()), id: \.element.id) { index, entry in
                    if index > 0 { Hairline() }
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(DateFormatting.monthDay(ofTimestamp: entry.recordedAt, in: session.timeZone))
                            .monoFont(12, weight: .regular)
                            .foregroundStyle(SlopTheme.muted)
                        Text(entry.value.map { $0.formatted(.number.precision(.fractionLength(1))) } ?? String(localized: "Cleared"))
                            .monoFont(12)
                        Text(entry.detail ?? "")
                            .bodyFont(12)
                            .foregroundStyle(SlopTheme.body)
                        Spacer(minLength: 4)
                        Text(entry.setBy == "coach" ? "Coach" : "You")
                            .bodyFont(12)
                            .foregroundStyle(SlopTheme.muted)
                    }
                    .padding(.vertical, 8)
                    .accessibilityElement(children: .combine)
                }
            }
        } label: {
            Text("History (\(history.count))")
                .bodyFont(13, weight: .medium)
                .foregroundStyle(SlopTheme.ink)
        }
        .tint(SlopTheme.ink)
    }

    private var editor: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top, spacing: 12) {
                FieldLabel("VDOT") {
                    TextField("48.5", text: $value)
                        .keyboardType(.decimalPad)
                        .monoFont(16, weight: .regular)
                        .slopField()
                }
                .frame(maxWidth: 110)
                FieldLabel(String(localized: "Effort Date")) {
                    DatePicker("Effort Date", selection: $effortDate, in: ...Date.now, displayedComponents: .date)
                        .labelsHidden()
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .slopField()
                }
            }
            if !value.isEmpty, parsedValue == nil {
                Text("Enter a VDOT between 20 and 90.")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.rose.strongText)
            }
            FieldLabel(String(localized: "Based On")) {
                TextField("Turkey Trot 5K in 19:57", text: $detail)
                    .slopField()
            }
            FlowLayout(spacing: 8, lineSpacing: 8) {
                Button {
                    Task { await save() }
                } label: {
                    HStack(spacing: 6) {
                        if isBusy { ProgressView().tint(.white) }
                        Text("Save VDOT")
                    }
                }
                .buttonStyle(AccentButtonStyle(fullWidth: false))
                .disabled(isBusy || parsedValue == nil)
                Button("Cancel") { isEditing = false }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isBusy)
                if vdot != nil {
                    Button {
                        confirmingClear = true
                    } label: {
                        Text("Clear").foregroundStyle(Hue.rose.strongText)
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isBusy)
                    .confirmationDialog("Clear your VDOT?", isPresented: $confirmingClear, titleVisibility: .visible) {
                        Button("Clear VDOT", role: .destructive) { Task { await clear() } }
                    } message: {
                        Text(session.hasCoach ? "Your coach falls back to effort-based paces until a new VDOT is set."
                            : "Predicted race times go away until you set a new one.")
                    }
                }
            }
        }
        .readableWidth(560)
    }

    private func startEditing() {
        value = vdot.map { $0.value.formatted(.number.precision(.fractionLength(1)).grouping(.never)) } ?? ""
        detail = vdot?.detail ?? ""
        effortDate = vdot.flatMap { DateFormatting.parseDay($0.effortDate) } ?? .now
        isEditing = true
    }

    private func save() async {
        guard let parsedValue else { return }
        isBusy = true
        defer { isBusy = false }
        await $error.capture("Couldn't save VDOT") {
            try await session.saveVdot(VdotUpdate(
                value: parsedValue,
                detail: detail.nonEmpty,
                effortDate: DateFormatting.dayString(from: effortDate)
            ))
            isEditing = false
        }
    }

    private func clear() async {
        isBusy = true
        defer { isBusy = false }
        await $error.capture("Couldn't clear VDOT") {
            try await session.clearVdot()
            isEditing = false
        }
    }
}
