import SwiftUI

/// Between signing in to a server and using it: what moves there from this phone.
struct MoveTrainingView: View {
    let move: AppModel.PendingMove

    @Environment(AppModel.self) private var model
    @Environment(\.slop) private var theme
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Move your training to \(move.host)?")
                    .displayFont(20)
                Text("The server keeps it from now on, for this \(UIDevice.current.model) and the web app. It's removed from this \(UIDevice.current.model) once the server has all of it. When you disconnect, you can take a copy back.")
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
                Text("Runs come from Apple Health again, if it's on.")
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
                        Text(model.isMoving ? "Moving…" : "Move and Connect")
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
        func count(_ kind: String) -> Int { move.result.counts[kind] ?? 0 }
        let weeks = max(0, count("weeks") - move.result.keptWeeks.count), races = count("races"), shoes = count("shoes"), courses = count("courses")
        let notes = count("runNotes") + count("runCorrections"), saved = move.savedWorkouts
        return [
            weeks == 0 ? nil : weeks == 1 ? String(localized: "1 planned week") : String(localized: "\(weeks) planned weeks"),
            saved == 0 ? nil : saved == 1 ? String(localized: "1 saved workout") : String(localized: "\(saved) saved workouts"),
            races == 0 ? nil : races == 1 ? String(localized: "1 race") : String(localized: "\(races) races"),
            shoes == 0 ? nil : shoes == 1 ? String(localized: "1 pair of shoes") : String(localized: "\(shoes) pairs of shoes"),
            courses == 0 ? nil : courses == 1 ? String(localized: "1 track or course") : String(localized: "\(courses) tracks and courses"),
            notes == 0 ? nil : notes == 1 ? String(localized: "1 run note or correction") : String(localized: "\(notes) run notes and corrections"),
            count("vdot") == 0 ? nil : String(localized: "Your VDOT"),
        ].compactMap(\.self)
    }

    private var notices: [String] {
        let weeks = move.result.keptWeeks
        let others = move.result.kept.values.reduce(0, +)
        let days = weeks.map(DateFormatting.monthDay).formatted(.list(type: .and))
        return [
            weeks.isEmpty ? nil : weeks.count == 1
                ? String(localized: "The server already has another plan for the week of \(days). It keeps that one, and the one on this \(UIDevice.current.model) is removed.")
                : String(localized: "The server already has other plans for the weeks of \(days). It keeps those, and the ones on this \(UIDevice.current.model) are removed."),
            others == 0 ? nil : others == 1
                ? String(localized: "One other item is different on the server, which keeps its own version.")
                : String(localized: "\(others) other items are different on the server, which keeps its own versions."),
        ].compactMap(\.self)
    }
}
