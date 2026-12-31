import SwiftUI

/// Shown between pairing with a server and activating server sync when this device already has
/// local training data in SQLite.
struct MoveTrainingView: View {
    let move: AppModel.PendingMove

    @Environment(AppModel.self) private var model
    @Environment(\.slop) private var theme
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Sync your training with \(move.host)?")
                    .displayFont(20)
                Text("Your training stays stored locally on this \(UIDevice.current.model) for offline access and syncs with the server for the AI coach, web app, and your other devices. iCloud sync pauses while connected to a server.")
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.secondary)
            }

            VStack(alignment: .leading, spacing: 10) {
                ForEach(items, id: \.self) { item in
                    Label(item, systemImage: "checkmark")
                        .labelStyle(TightLabelStyle(iconColor: theme.accent))
                        .bodyFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                }
                Text("Apple Health runs upload automatically if Health sync is enabled.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(theme.panel, in: .rect(cornerRadius: 12))
            .slopOutlined()

            ForEach(notices, id: \.self) { notice in
                Label(notice, systemImage: "exclamationmark.triangle.fill")
                    .labelStyle(TightLabelStyle(iconColor: Hue.amber.strongText))
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.ink)
            }
            if let error {
                Text(error)
                    .bodyFont(13, weight: .semibold)
                    .foregroundStyle(Hue.rose.strongText)
            }

            VStack(spacing: 8) {
                Button {
                    error = nil
                    Task {
                        do { try await model.confirmMove() } catch { self.error = error.localizedDescription }
                    }
                } label: {
                    HStack(spacing: 6) {
                        if model.isMoving { ProgressView().tint(.white) }
                        Text(model.isMoving ? "Syncing…" : "Sync and Connect")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(AccentButtonStyle())
                Button("Don't Connect") { model.cancelMove() }
                    .buttonStyle(GhostButtonStyle(color: SlopTheme.muted))
                    .frame(maxWidth: .infinity)
            }
            .disabled(model.isMoving)
        }
    }

    private var items: [String] {
        [
            move.plannedWorkouts == 0 ? nil : move.plannedWorkouts == 1
                ? String(localized: "1 planned workout")
                : String(localized: "\(move.plannedWorkouts) planned workouts"),
            move.savedWorkouts == 0 ? nil : move.savedWorkouts == 1
                ? String(localized: "1 saved workout")
                : String(localized: "\(move.savedWorkouts) saved workouts"),
            move.races == 0 ? nil : move.races == 1
                ? String(localized: "1 race")
                : String(localized: "\(move.races) races"),
            move.shoes == 0 ? nil : move.shoes == 1
                ? String(localized: "1 pair of shoes")
                : String(localized: "\(move.shoes) pairs of shoes"),
            move.courses == 0 ? nil : move.courses == 1
                ? String(localized: "1 track or course")
                : String(localized: "\(move.courses) tracks and courses"),
            move.notesAndCorrections == 0 ? nil : move.notesAndCorrections == 1
                ? String(localized: "1 run note or correction")
                : String(localized: "\(move.notesAndCorrections) run notes and corrections"),
            !move.hasVdot ? nil : String(localized: "Your VDOT"),
        ].compactMap(\.self)
    }

    private var notices: [String] {
        func dates(_ resolution: String) -> [String] {
            Set(move.conflicts.filter { $0.entityType == .plannedWorkout && $0.resolution == resolution }.compactMap(\.date))
                .sorted().map(DateFormatting.monthDay)
        }
        let (kept, replaced) = (dates("server_kept"), dates("client_applied"))
        return [
            kept.isEmpty ? nil : kept.count == 1
                ? String(localized: "The server already has a workout on \(kept[0]), which will be kept instead of yours.")
                : String(localized: "The server already has workouts on \(kept.formatted(.list(type: .and))), which will be kept instead of yours."),
            replaced.isEmpty ? nil : replaced.count == 1
                ? String(localized: "Your workout on \(replaced[0]) is newer than the server's, and will replace it.")
                : String(localized: "Your workouts on \(replaced.formatted(.list(type: .and))) are newer than the server's, and will replace them."),
        ].compactMap(\.self)
    }
}
