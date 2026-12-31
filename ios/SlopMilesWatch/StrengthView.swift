import SwiftUI

/// The set, hold or rest going on. Like a run it has no buttons on the screen while there's something
/// to do: the Action button or a double tap ends a set, and everything else moves on by itself.
struct StrengthStepView: View {
    @Environment(RunSession.self) private var run
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        NavigationStack {
            Group {
                if isDimmed, !run.isPaused, !run.hasStopped {
                    // The wrist-down screen only updates on a schedule.
                    TimelineView(.periodic(from: .now, by: 1)) { _ in
                        if let engine = run.strength { StrengthColumn(engine: engine) }
                    }
                } else if let engine = run.strength {
                    StrengthColumn(engine: engine)
                }
            }
            .runPage()
            .toolbar { StepTitle(run: run) }
        }
    }
}

private struct StrengthColumn: View {
    var engine: StrengthEngine
    @Environment(RunSession.self) private var run

    private var part: StrengthPart { engine.part }
    /// A set by reps: how many matters more than how long it takes.
    private var reps: String? { part.kind == .work && part.seconds == nil ? part.target.reps?.nonEmpty : nil }

    var body: some View {
        if engine.isBetweenSets {
            VStack(alignment: .leading, spacing: 5 * WatchSize.scale) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    clock(size: 58)
                    Spacer(minLength: 0)
                    HeartRate(value: engine.heartRate, size: 26)
                }
                ViewThatFits(in: .vertical) {
                    betweenSetsDetails(isShort: false)
                    betweenSetsDetails(isShort: true)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else {
            ViewThatFits(in: .vertical) {
                activeColumn()
                activeColumn(isShort: true)
            }
        }
    }

    private func betweenSetsDetails(isShort: Bool) -> some View {
        RunColumn {
            if let next = engine.nextExercise { upNext(next, isShort: isShort) }
            if engine.waitsForAthlete {
                footnote(StepButton.current.toStart, color: .green)
            }
            if engine.isPlanDone { EndButton { Task { await run.end() } } }
        }
    }

    private func activeColumn(isShort: Bool = false) -> some View {
        RunColumn {
            if part.target.name?.nonEmpty != nil { name(of: part, isShort: isShort) }
            if let reps { amount(reps, size: 54) } else { clock(size: 68) }
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                HeartRate(value: engine.heartRate, size: 36)
                Spacer(minLength: 0)
                if reps != nil {
                    Ticking { seconds, tenths in
                        Text(time: RunFormat.elapsed(engine.stepSeconds(at: seconds), tenths: tenths), tenths: tenths)
                    }
                        .font(.system(.body, design: .rounded, weight: .medium)).monospacedDigit().foregroundStyle(.secondary)
                } else if engine.isPlanDone {
                    Text("\(engine.setsDone) of \(engine.setCount) sets").font(.footnote).foregroundStyle(.secondary)
                }
            }
            // Without room for both, how to go on matters more than what to.
            if let next = engine.nextExercise, !isShort || !engine.waitsForAthlete {
                footnote("Next: \(StrengthFormat.summary(of: next))")
            }
            if engine.waitsForAthlete {
                footnote(StepButton.current.whenDone, color: .green)
            }
            if engine.isPlanDone { EndButton { Task { await run.end() } } }
        }
    }

    private func clock(size: CGFloat) -> some View {
        ClockNumber(size: size) { engine.mainClock(at: $0) }
    }

    private func name(of part: StrengthPart, isShort: Bool) -> some View {
        Text(StrengthFormat.name(of: part))
            .font(.system(size: 22 * WatchSize.scale, weight: .semibold, design: .rounded))
            .lineLimit(isShort ? 1 : 2).minimumScaleFactor(0.6).fixedSize(horizontal: false, vertical: true)
    }

    /// "8-10 per side, slow" has to fit too.
    private func amount(_ text: String, size: CGFloat, color: Color = .yellow) -> some View {
        BigNumber(value: text, size: text.count > 9 ? min(34, size) : size, color: color)
    }

    /// Big enough to get into position from: the set starts as soon as the rest is over.
    @ViewBuilder
    private func upNext(_ next: StrengthPart, isShort: Bool) -> some View {
        let amount = StrengthFormat.amount(of: next)
        let label = isShort ? amount : next.set.map { _ in StrengthFormat.title(of: next) }
        VStack(alignment: .leading, spacing: 2) {
            footnote(label.map { "Next · \($0)" } ?? "Next")
            name(of: next, isShort: isShort)
        }
        if let amount, !isShort { self.amount(amount, size: 34, color: .primary) }
    }

    private func footnote(_ text: LocalizedStringKey, color: Color = .secondary) -> some View {
        Text(text).font(.footnote).foregroundStyle(color)
            .lineLimit(1).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
    }
}

/// Once the whole plan is done. Also pressed with a double tap of the fingers.
private struct EndButton: View {
    var action: () -> Void

    var body: some View {
        Button("End and Save", action: action)
            .mainButton()
            .handGestureShortcut(.primaryAction)
    }
}

/// Every exercise of the plan, with how many of its sets are done.
struct ExercisesView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if let engine = run.strength {
                        ForEach(engine.exercises, id: \.part.row) { ExerciseRow(exercise: $0, isCurrent: $0.part.row == engine.part.row) }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, WatchSize.side)
                .padding(.bottom, WatchSize.bottom)
            }
            .contentMargins(.top, 0, for: .scrollContent)
            .fadesAtBottom()
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Text("Exercises").font(.system(.footnote, design: .rounded, weight: .bold)).foregroundStyle(Color.slop)
                        .frame(minWidth: 60, alignment: .leading)
                }
            }
        }
    }
}

struct ExerciseRow: View {
    var exercise: StrengthEngine.Exercise
    var isCurrent = false

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            VStack(alignment: .leading, spacing: 0) {
                Text(StrengthFormat.name(of: exercise.part)).font(.system(.body, design: .rounded, weight: .medium))
                    .foregroundStyle(isCurrent ? Color.slop : .primary)
                if let amount = StrengthFormat.amount(of: exercise.part) {
                    Text(amount).font(.footnote).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 4)
            Text("\(exercise.done)/\(exercise.count)").font(.system(.body, design: .rounded, weight: .semibold)).monospacedDigit()
                .foregroundStyle(exercise.done == exercise.count ? .green : .secondary)
                .accessibilityLabel("\(exercise.done) of \(exercise.count) sets done")
        }
        .accessibilityElement(children: .combine)
    }
}
