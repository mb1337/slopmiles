import SwiftUI

/// `WorkoutEffortLine` in WorkoutEffortLine.tsx: how hard the workout's runs were compared with its plan.
/// Shows nothing when the server has scoring off, is too old to have it, or can't be reached.
struct WorkoutEffortLine: View {
    let reportID: String
    let workout: PlannedWorkout
    /// The workout's runs that are loaded.
    let runs: [SyncedRun]

    @Environment(AppSession.self) private var session
    @State private var effort: WorkoutEffort?
    @State private var failed = false

    /// Asks again when the workout or its runs change.
    private struct Request: Equatable {
        let reportID: String
        let workout: PlannedWorkout
        let runs: [SyncedRun]
    }

    var body: some View {
        // The stack stays in place while empty, so the task has something to run on.
        VStack(alignment: .leading, spacing: 0) {
            if let effort {
                line(effort)
            } else if failed {
                Text("\(label) couldn't be checked")
                    .padding(.top, 8)
            }
        }
        .bodyFont(12)
        .foregroundStyle(SlopTheme.muted)
        .task(id: Request(reportID: reportID, workout: workout, runs: runs)) { await load() }
    }

    private func line(_ effort: WorkoutEffort) -> some View {
        let verdict = Text(effort.verdict?.title ?? String(localized: "Hard to tell"))
            .bold()
            .foregroundStyle(effort.verdict?.color ?? SlopTheme.muted)
        let percent = Int((effort.confidence * 100).rounded())
        return Group {
            if effort.verdict == nil {
                Text("\(label) \(verdict)")
            } else {
                Text("\(label) \(verdict) · \(percent)% confident")
            }
        }
        .padding(.top, 8)
    }

    private var label: Text { Text("Effort:").fontWeight(.medium) }

    private func load() async {
        do {
            let latest = try await session.call { try await $0.workoutEffort(reportID: reportID, workoutID: workout.id) }
            guard !Task.isCancelled else { return }
            effort = latest
            failed = false
        } catch {
            guard !error.isCancellation, !Task.isCancelled else { return }
            effort = nil
            if case .server(status: 502, _)? = error as? APIError { failed = true } else { failed = false }
        }
    }
}

private extension WorkoutEffort.Verdict {
    var title: String {
        switch self {
        case .muchEasier: String(localized: "Much easier than planned")
        case .littleEasier: String(localized: "A little easier than planned")
        case .asPlanned: String(localized: "As planned")
        case .littleHarder: String(localized: "A little harder than planned")
        case .muchHarder: String(localized: "Much harder than planned")
        }
    }

    var color: Color { self == .asPlanned ? Hue.emerald.strongText : Hue.amber.strongText }
}
