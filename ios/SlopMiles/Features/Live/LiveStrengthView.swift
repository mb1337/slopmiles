import SwiftUI

/// The set, hold or rest going on on the watch, to read from the floor.
struct LiveStrengthView: View {
    var engine: StrengthEngine
    var workout: LiveWorkout
    var isLost: Bool

    @Environment(\.slop) private var slop
    @Environment(\.verticalSizeClass) private var height
    private var live: LiveWorkoutStore { .shared }
    private var part: StrengthPart { engine.part }

    var body: some View {
        Group {
            if height == .compact {
                HStack(spacing: 24) {
                    VStack(alignment: .leading, spacing: 8) { main }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                    VStack(alignment: .leading, spacing: 16) { details }.frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else {
                VStack(alignment: .leading, spacing: 20) {
                    Spacer(minLength: 0)
                    VStack(alignment: .leading, spacing: 8) { main }
                    Spacer(minLength: 0)
                    details
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 16)
    }

    /// A set by reps: how many matters more than how long it takes.
    private var reps: String? { part.kind == .work && part.seconds == nil ? part.target.reps?.nonEmpty : nil }

    @ViewBuilder
    private var main: some View {
        if part.target.name?.nonEmpty != nil {
            Text(StrengthFormat.name(of: part)).displayFont(34).lineLimit(3).minimumScaleFactor(0.6).foregroundStyle(SlopTheme.ink)
        }
        LiveNumber(
            value: reps ?? RunFormat.clock(engine.mainClock), size: height == .compact ? 96 : 120,
            color: (engine.timeLeft ?? 0) <= -1 ? Hue.orange.strongText : slop.accent
        )
        .opacity(workout.isCounting ? 1 : 0.5)
    }

    @ViewBuilder
    private var details: some View {
        HStack(alignment: .top, spacing: 12) {
            LiveTile(label: "Heart rate") {
                LiveNumber(value: isLost ? "--" : engine.heartRate.map { "\(Int($0.rounded()))" } ?? "--", size: 36)
            }
            LiveTile(label: "Sets", note: String(localized: "of \(engine.setCount)")) { LiveNumber(value: "\(engine.setsDone)", size: 36) }
            LiveTile(label: "Time", note: engine.plan?.minutes.map { String(localized: "of \(RunFormat.minutes($0))") }) {
                LiveNumber(value: RunFormat.elapsed(engine.seconds), size: 36)
            }
        }
        if let next = engine.nextExercise {
            VStack(alignment: .leading, spacing: 4) {
                Text("Next").bodyFont(15, weight: .semibold).foregroundStyle(SlopTheme.muted)
                Text(StrengthFormat.summary(of: next)).displayFont(22)
                if next.set != nil { Text(StrengthFormat.title(of: next)).bodyFont(15).foregroundStyle(SlopTheme.muted) }
            }
            .foregroundStyle(SlopTheme.ink)
            .lineLimit(1).minimumScaleFactor(0.6)
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(slop.panel, in: .rect(cornerRadius: 16))
        }
        if live.hasFailed, !isLost {
            Text("Your watch didn't answer. Try again.").bodyFont(15, weight: .medium).foregroundStyle(Hue.orange.strongText)
        }
        if workout.state == .active, !isLost { controls }
    }

    /// The same as on the watch, except for ending the workout.
    private var controls: some View {
        let isPaused = workout.clock.isPaused
        return HStack(spacing: 10) {
            LiveControl(
                title: isPaused ? "Resume" : "Pause", image: isPaused ? "play.fill" : "pause.fill", isMain: isPaused,
                action: isPaused ? .resume : .pause, step: engine.index
            )
            if engine.waitsForAthlete, !isPaused {
                LiveControl(
                    title: "\(StrengthFormat.button(after: engine))", image: part.kind == .work ? "checkmark" : "forward.fill",
                    isMain: true, action: .startNext, step: engine.index
                )
            }
            if engine.canGoBack { LiveControl(title: "Go Back", image: "arrow.uturn.backward", action: .undoSkip, step: engine.index) }
            if engine.nextPart != nil { LiveControl(title: "Skip Step", image: "forward.end.fill", action: .skipStep, step: engine.index) }
            if engine.canAddRest { LiveControl(title: "Rest +30", image: "plus", action: .addRest, step: engine.index) }
        }
    }
}

/// How the workout went, until it's back from Health.
struct LiveStrengthSummary: View {
    var engine: StrengthEngine

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                LiveNumber(value: RunFormat.clock(engine.seconds), size: 60)
                if let average = engine.averageHeartRate {
                    Text("\(Int(average.rounded())) bpm average").bodyFont(17).foregroundStyle(SlopTheme.muted)
                }
                Text("Your watch saves it to Health.").bodyFont(15).foregroundStyle(SlopTheme.muted)
                VStack(spacing: 12) {
                    ForEach(engine.exercises, id: \.part.row) { exercise in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(StrengthFormat.summary(of: exercise.part)).bodyFont(17)
                            Spacer(minLength: 8)
                            Text("\(exercise.done)/\(exercise.count)").displayFont(20)
                                .foregroundStyle(exercise.done == exercise.count ? Hue.emerald.strongText : SlopTheme.muted)
                                .accessibilityLabel("\(exercise.done) of \(exercise.count) sets done")
                        }
                    }
                }
            }
            .foregroundStyle(SlopTheme.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
    }
}
