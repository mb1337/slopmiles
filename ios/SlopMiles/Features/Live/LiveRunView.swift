import SwiftUI

// The live screens look like the watch app rather than the rest of this one: always dark, on black, with
// yellow clocks, the theme's accent and the system's colors. `WatchComponents.swift` has the watch's side of it.

extension PaceVerdict {
    var tint: Color {
        switch self {
        case .onTarget: .green
        case .tooFast: .cyan
        case .tooSlow: .orange
        }
    }
}

/// The step being run, in numbers to read at arm's length: what the belt is set to and the time
/// left on a treadmill, or the rep and its splits outside.
struct LiveRunView: View {
    var engine: RunEngine
    var workout: LiveWorkout
    var isLost: Bool

    @Environment(\.slop) private var slop
    @Environment(\.verticalSizeClass) private var height
    private var live: LiveWorkoutStore { .shared }
    /// The belt's speed while the athlete is still tapping, before the watch knows.
    @State private var draftSpeed: Double?
    @State private var beltTask: Task<Void, Never>?

    private var beltSpeed: Double? { draftSpeed ?? engine.beltSpeed }
    private var hasControls: Bool { workout.state == .active && !isLost }

    var body: some View {
        Group {
            if height == .compact {
                HStack(spacing: 24) {
                    VStack(alignment: .leading, spacing: 0) { main }.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                    VStack(alignment: .leading, spacing: 16) { details }.frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else {
                VStack(alignment: .leading, spacing: 20) {
                    Spacer(minLength: 0)
                    main
                    Spacer(minLength: 0)
                    details
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 16)
        .onChange(of: engine.index) {
            beltTask?.cancel()
            draftSpeed = nil
        }
    }

    // MARK: The step

    @ViewBuilder
    private var main: some View {
        if engine.isTreadmill, let belt = beltParts, !belt.isEmpty {
            HStack(alignment: .firstTextBaseline, spacing: 24) {
                ForEach(belt, id: \.unit) { LiveNumber(value: $0.value, unit: $0.unit, size: 84) }
            }
            if engine.goesByBelt, hasControls { beltButtons }
            if engine.goesByBelt, let planned = engine.step.targetSpeed, let speed = beltSpeed, abs(speed - planned) > 0.02 {
                Text("Plan \(RunFormat.speed(planned, units: engine.units))").bodyFont(17, weight: .medium).foregroundStyle(.orange)
            }
        } else if let cue = engine.isTreadmill || engine.step.kind == .work ? engine.cue : nil {
            Text(cue).displayFont(28, weight: .semibold).lineLimit(3).minimumScaleFactor(0.6)
        }
        LiveClock(workout: workout, size: height == .compact ? 104 : 132) { engine.mainClock(at: $0) }
            .opacity(workout.isCounting ? 1 : 0.5)
        if !engine.isTreadmill { rep }
    }

    private var beltParts: [(value: String, unit: String)]? {
        [
            beltSpeed.map { (RunFormat.speed($0, units: engine.units), engine.units == .mi ? "mph" : "km/h") },
            engine.step.target.inclinePercent.map { (RunFormat.incline($0), "%") },
        ].compactMap(\.self)
    }

    /// The rep's target and splits, or the last rep during a rest.
    @ViewBuilder
    private var rep: some View {
        VStack(alignment: .leading, spacing: 6) {
            if engine.step.kind == .work, let left = engine.metersLeft {
                row(RunFormat.left(left, of: engine, long: left > 1000), nil, note: engine.nextSplit.map { next in
                    let target = RunFormat.range(next.target)
                    return engine.step.splitEnds.count > 1
                        ? String(localized: "Aim for \(target) at \(RunFormat.splitMark(next.meters, of: engine.step, units: engine.units))")
                        : String(localized: "Aim for \(target)")
                }, tint: .primary)
                if let total = engine.splitTotal {
                    result(String(localized: "At \(RunFormat.splitMark(total.meters, of: engine.step, units: engine.units))"), RunFormat.split(total, of: engine.step), (total.seconds, total.target))
                }
                if let last = engine.splits.last {
                    result(String(localized: "Last \(RunFormat.splitName(last.meters, units: engine.units))"), RunFormat.split(last, of: engine.step), (last.seconds, last.target))
                }
            } else if engine.step.kind == .recovery, let last = engine.lastRep {
                result(RunFormat.name(of: last.step), RunFormat.result(last.seconds, of: last.step), last.versusTarget)
            }
        }
    }

    private func result(_ label: String, _ value: String, _ split: (seconds: Double, target: ClosedRange<Double>?)) -> some View {
        let verdict = RunFormat.verdict(split)
        return row(label, value, note: verdict?.text, tint: verdict?.verdict.tint)
    }

    private func row(_ label: String, _ value: String?, note: String? = nil, tint: Color? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(label).bodyFont(17).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            if let value { Text(value).displayFont(24, weight: .semibold) }
            if let note { Text(note).displayFont(18, weight: .medium).foregroundStyle(tint ?? .secondary) }
        }
        .lineLimit(1).minimumScaleFactor(0.6)
    }

    // MARK: Around it

    /// Open-ended runs already show total elapsed time as the main clock.
    private var showsTotalTimeTile: Bool {
        if case .run = engine.mainClock { return (engine.plan?.minutes ?? 0) > 0 }
        return true
    }

    @ViewBuilder
    private var details: some View {
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        HStack(alignment: .top, spacing: 12) {
            LiveTile(label: "Heart rate", note: heartTarget) {
                LiveHeartRate(value: isLost ? nil : engine.heartRate, size: 36, color: heartColor)
            }
            LiveTile(label: "Distance") { LiveNumber(value: distance.value, unit: distance.unit, size: 36) }
            if showsTotalTimeTile {
                LiveTile(label: "Time", note: engine.plan.flatMap { $0.minutes > 0 ? String(localized: "of \(RunFormat.minutes($0.minutes))") : nil }) {
                    LiveClock(workout: workout, size: 36, color: .primary) { .run($0) }
                }
            }
        }
        if let offer = engine.offer {
            HStack(spacing: 12) {
                Text(offer.isAdded ? String(localized: "Extra rep added") : String(localized: "Add a rep if \(offer.condition)"))
                    .bodyFont(16, weight: .semibold).foregroundStyle(offer.isAdded ? .green : .primary)
                    .lineLimit(3).minimumScaleFactor(0.8)
                Spacer(minLength: 0)
                if hasControls {
                    Button(offer.isAdded ? "Leave Out" : "Add Rep") {
                        let step = engine.index
                        Task { await live.send(.setOptionalRep(!offer.isAdded), step: step) }
                    }
                        .buttonStyle(LivePillStyle(color: offer.isAdded ? .primary : .green)).fixedSize()
                }
            }
        }
        next
        if live.hasFailed, !isLost {
            Text("Your watch didn't answer. Try again.").bodyFont(15, weight: .medium).foregroundStyle(.orange)
        }
        if hasControls { controls }
    }

    // MARK: Controls

    /// The same as on the watch, except for ending the run and marking splits.
    private var controls: some View {
        let isPaused = workout.clock.isPaused
        return HStack(spacing: 10) {
            control(isPaused ? "Resume" : "Pause", image: isPaused ? "play.fill" : "pause.fill", color: .yellow, isPaused ? .resume : .pause)
            if engine.endsByButton, !isPaused {
                control("Start", image: "forward.fill", color: slop.accent, .startNext)
            }
            if engine.canUndoSkip {
                control("Undo Skip", image: "arrow.uturn.backward", color: slop.accent, .undoSkip)
            } else if engine.nextStep != nil, !engine.endsByButton || isPaused {
                control("Skip Step", image: "forward.end.fill", color: slop.accent, .skipStep)
            }
            if engine.step.kind == .recovery, engine.secondsLeft != nil {
                control("Rest +30", image: "plus", color: .green, .addRest)
            }
        }
    }

    private func control(_ title: LocalizedStringKey, image: String, color: Color, _ action: LiveCommand.Action) -> some View {
        LiveControl(title: title, image: image, color: color, action: action, step: engine.index)
    }

    /// For when the belt isn't at the planned speed, so distance still adds up. Holding one repeats it.
    private var beltButtons: some View {
        HStack(spacing: 10) {
            beltButton("Slower", image: "minus", by: -0.1)
            beltButton("Faster", image: "plus", by: 0.1)
        }
        .padding(.vertical, 6)
    }

    private func beltButton(_ title: LocalizedStringKey, image: String, by change: Double) -> some View {
        Button { changeBelt(by: change) } label: {
            Label(title, systemImage: image).labelStyle(.iconOnly).font(.title3.weight(.bold)).frame(width: 72, height: 48)
        }
        .buttonStyle(LiveControlStyle())
        .buttonRepeatBehavior(.enabled)
    }

    /// Sent once the tapping stops.
    private func changeBelt(by change: Double) {
        let unit = UnitFormatter(units: engine.units).speedUnitMps
        guard let speed = beltSpeed else { return }
        // The same range as the watch's crown.
        let range = engine.units == .mi ? 1.0...20 : 1.5...32
        let shown = min(max(((speed / unit + change) * 10).rounded() / 10, range.lowerBound), range.upperBound)
        draftSpeed = shown * unit
        let step = engine.index
        beltTask?.cancel()
        beltTask = Task {
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            await live.send(.setBeltSpeed(shown * unit), step: step)
            if !Task.isCancelled { draftSpeed = nil }
        }
    }

    private var heartTarget: String? {
        guard let low = engine.step.target.minHeartrate, let high = engine.step.target.maxHeartrate else { return nil }
        return "\(Int(low))–\(Int(high))"
    }

    private var heartColor: Color {
        guard !isLost, let heartRate = engine.heartRate, let low = engine.step.target.minHeartrate, let high = engine.step.target.maxHeartrate
        else { return .primary }
        return heartRate.rounded() > high ? .orange : heartRate.rounded() < low ? .cyan : .green
    }

    @ViewBuilder
    private var next: some View {
        if let next = LiveRunText.next(after: engine) {
            let change = engine.beltChange != nil
            VStack(alignment: .leading, spacing: 4) {
                Group {
                    if change {
                        LiveTicking(workout: workout) { seconds in
                            Text("Change belt in \(RunFormat.left(engine.secondsLeft(at: seconds) ?? 0, tenths: true)) s").monospacedDigit()
                        }
                    }
                    else if engine.endsByButton { Text("Start when you're ready") }
                    else { Text("Next") }
                }
                .bodyFont(15, weight: .semibold)
                .foregroundStyle(change ? .yellow : engine.endsByButton ? .green : .secondary)
                if let belt = next.belt {
                    HStack(alignment: .firstTextBaseline) {
                        Text(belt).displayFont(change ? 44 : 28, weight: .semibold)
                        Spacer(minLength: 8)
                        Text(next.step).bodyFont(16, weight: .medium)
                    }
                } else {
                    Text(next.step).displayFont(22, weight: .semibold)
                }
            }
            .lineLimit(1).minimumScaleFactor(0.6)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

extension RunStepResult {
    /// A whole rep against its total time. Without a target when it was cut short.
    var versusTarget: (seconds: Double, target: ClosedRange<Double>?) {
        guard case .distance(let goal) = step.goal, !isCutShort else { return (seconds, nil) }
        return (seconds, step.targetSeconds(for: goal))
    }
}

/// How the run went, until it's back from Health with everything else.
struct LiveRunSummary: View {
    var engine: RunEngine

    var body: some View {
        let duration = RunFormat.summaryDuration(engine.now.seconds)
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .firstTextBaseline, spacing: 24) {
                    LiveNumber(value: duration.value, unit: duration.unit, size: 60, color: .yellow)
                    LiveNumber(value: distance.value, unit: distance.unit, size: 60)
                }
                if let average = engine.averageHeartRate {
                    Text("\(Int(average.rounded())) bpm average").bodyFont(17).foregroundStyle(.secondary)
                }
                Text("Your watch saves it to Health.").bodyFont(15).foregroundStyle(.secondary)
                LiveRepRows(engine: engine)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
    }
}

/// Every rep so far, like the watch's page of them.
struct LiveRepsView: View {
    var engine: RunEngine

    var body: some View {
        LiveOverview(title: "Reps") { LiveRepRows(engine: engine) }
    }
}

private struct LiveRepRows: View {
    var engine: RunEngine

    var body: some View {
        VStack(spacing: 12) {
            ForEach(Array(engine.reps.enumerated()), id: \.offset) { _, rep in
                let verdict = engine.isTreadmill ? nil : RunFormat.verdict(rep.versusTarget)
                Divider()
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(RunFormat.name(of: rep.step)).bodyFont(17).foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(RunFormat.result(rep.seconds, of: rep.step)).displayFont(22, weight: .semibold)
                    if let verdict { Text(verdict.text).displayFont(17, weight: .medium).foregroundStyle(verdict.verdict.tint) }
                }
            }
        }
    }
}

/// A button for the watch to act on, showing when it's waiting for the answer.
struct LiveControl: View {
    var title: LocalizedStringKey
    var image: String
    var color: Color
    var action: LiveCommand.Action
    /// The step it's pressed in.
    var step: Int
    private var live: LiveWorkoutStore { .shared }

    init(title: LocalizedStringKey, image: String, color: Color, action: LiveCommand.Action, step: Int) {
        (self.title, self.image, self.color, self.action, self.step) = (title, image, color, action, step)
    }

    var body: some View {
        let isPending = live.pending.contains(action)
        Button { Task { await live.send(action, step: step) } } label: {
            VStack(spacing: 4) {
                Group {
                    if isPending { ProgressView().tint(color) } else { Image(systemName: image).font(.title2.weight(.semibold)).foregroundStyle(color) }
                }
                .frame(height: 26)
                Text(title).bodyFont(14).lineLimit(1).minimumScaleFactor(0.7)
            }
            .frame(maxWidth: .infinity, minHeight: 68)
        }
        .buttonStyle(LiveControlStyle())
        .disabled(isPending)
    }
}

/// A small number with what it is above it.
struct LiveTile<Value: View>: View {
    var label: LocalizedStringKey
    var note: String?
    @ViewBuilder var value: Value

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).bodyFont(14).foregroundStyle(.secondary)
            // Keeps the numbers and notes on one line across, even when one has to shrink.
            value.frame(height: 42, alignment: .bottomLeading)
            Text(note ?? " ").bodyFont(14, weight: .medium).foregroundStyle(.secondary)
        }
        .lineLimit(1).minimumScaleFactor(0.6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// A number as big as there's room for.
struct LiveNumber: View {
    var value: String
    var unit: String?
    var size: CGFloat
    var color: Color = .primary

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(value).font(.system(size: size, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(color)
            if let unit {
                Text(unit).font(.system(size: max(15, size * 0.4), weight: .semibold, design: .rounded)).foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.4)
    }
}

/// Beside a red heart, as on the watch.
struct LiveHeartRate: View {
    var value: Double?
    var size: CGFloat
    var color: Color = .primary

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: size * 0.12) {
            Image(systemName: "heart.fill").font(.system(size: size * 0.6)).foregroundStyle(.red)
                // Halfway up the digits.
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + size * 0.35 }
                .accessibilityHidden(true)
            LiveNumber(value: value.map { "\(Int($0.rounded()))" } ?? "--", size: size, color: color)
        }
    }
}

/// Updates ten times a second with the workout's time, for a clock with tenths. The rest of the
/// screen only updates every second.
struct LiveTicking<Content: View>: View {
    var workout: LiveWorkout
    @ViewBuilder var content: (_ seconds: Double) -> Content

    var body: some View {
        if workout.isCounting {
            TimelineView(.periodic(from: .now, by: 0.1)) { context in content(workout.clock.seconds(at: context.date)) }
        } else {
            content(workout.clock.seconds(at: .now))
        }
    }
}

/// A running clock. It's told the workout's time, and says what to show then.
struct LiveClock: View {
    var workout: LiveWorkout
    var size: CGFloat
    var color: Color = .yellow
    var clock: (_ seconds: Double) -> RunEngine.MainClock

    var body: some View {
        LiveTicking(workout: workout) { seconds in
            let clock = clock(seconds)
            LiveNumber(
                value: RunFormat.clock(clock, tenths: true), size: size,
                color: clock.isOvertime ? .orange : color
            )
        }
    }
}

/// Big enough to hit while running, and gray like the watch's controls: only their icons have a color.
struct LiveControlStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(.primary)
            .background(.quaternary.opacity(configuration.isPressed ? 1.6 : 1), in: .rect(cornerRadius: 20))
            .contentShape(.rect)
    }
}

/// The one button a screen is about, like Start. Every theme's dark-mode accent is too light for white text.
struct LiveMainButtonStyle: ButtonStyle {
    @Environment(\.slop) private var slop

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(.black)
            .background(slop.accent, in: .capsule)
            .contentShape(.capsule)
            .opacity(configuration.isPressed ? 0.7 : 1)
    }
}

/// A small button beside something else. Round when it's only an icon.
struct LivePillStyle: ButtonStyle {
    var color: Color = .primary
    var isRound = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .bodyFont(15, weight: .semibold)
            .foregroundStyle(color)
            .padding(.horizontal, isRound ? 0 : 16)
            .frame(minWidth: 44, minHeight: 44)
            .background(.quaternary.opacity(configuration.isPressed ? 1.6 : 1), in: .capsule)
            .contentShape(.capsule)
    }
}
