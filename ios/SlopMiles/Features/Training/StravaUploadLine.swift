import SwiftUI

/// Where a workout from the SlopMiles watch app is on its way to Strava, or a button to send it there. Nothing for
/// other workouts, or while Strava isn't connected.
struct StravaUploadLine: View {
    /// Apple Health's ID of the workout. Runs from other sources have IDs of their own kind.
    let workoutID: String

    @State private var canUpload = false

    private struct Request: Equatable {
        var workoutID: String
        var isConnected: Bool
    }

    private var strava: StravaUploader { .shared }

    var body: some View {
        // The stack stays in the view tree when there's nothing to show, so `.task` always has a view to run on.
        HStack(spacing: 0) {
            if let id = UUID(uuidString: workoutID), strava.isConnected, canUpload { line(id) }
        }
        .task(id: Request(workoutID: workoutID, isConnected: strava.isConnected)) {
            guard let id = UUID(uuidString: workoutID) else { return canUpload = false }
            let isOurs = await strava.canUpload(id)
            if !Task.isCancelled { canUpload = isOurs }
        }
    }

    @ViewBuilder
    private func line(_ id: UUID) -> some View {
        let upload = strava.uploads[id]
        switch upload?.stage {
        case nil:
            button("Upload to Strava", id)
        case .waiting:
            status(upload?.isIncomplete == true && upload?.isForced != true
                ? Text("Goes to Strava once its route and heart rate have arrived from your watch")
                : Text("Waiting to go to Strava"))
            if upload?.isForced != true { button("Upload Now", id) }
        case .processing:
            status(Text("Strava is processing this workout"))
        case .uploaded:
            if let url = upload?.activityURL {
                Link(destination: url) { Text("View on Strava").underline() }
                    .bodyFont(12, weight: .bold)
                    .foregroundStyle(SlopTheme.secondary)
                    .frame(minHeight: 36)
            } else {
                status(Text("Uploaded to Strava"))
            }
        case .failed:
            status(Text("Not on Strava: \(upload?.error ?? "")"), color: Hue.rose.strongText)
            button("Try Again", id)
        }
    }

    private func status(_ text: Text, color: Color = SlopTheme.muted) -> some View {
        text.bodyFont(12).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
    }

    private func button(_ title: LocalizedStringKey, _ id: UUID) -> some View {
        Button { Task { await strava.upload(id) } } label: {
            Label(title, systemImage: "arrow.up.circle").labelStyle(TightLabelStyle())
        }
        .buttonStyle(GhostButtonStyle())
        .padding(.leading, strava.uploads[id] == nil ? -10 : 0)
    }
}
