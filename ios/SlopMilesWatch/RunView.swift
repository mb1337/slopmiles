import SwiftUI

/// The run while it goes on: controls to the left, the step in the middle, the reps to the right.
struct RunView: View {
    enum Page { case controls, step, reps }

    @Environment(RunSession.self) private var run
    @State private var page = Page.step

    var body: some View {
        TabView(selection: $page) {
            ControlsView { page = .step }.tag(Page.controls)
            StepView().tag(Page.step)
            if !run.engine.reps.isEmpty { RepsView().tag(Page.reps) }
        }
        // The dots are the only sign that there are controls to swipe to.
        .tabViewStyle(.page(indexDisplayMode: .always))
        // Not from the controls, where a button could change under a finger.
        .onChange(of: run.engine.index) { if page == .reps { page = .step } }
        .alert("Recording Stopped", isPresented: Bindable(run).asksToSave) {
            Button("End and Save") { Task { await run.end() } }
            Button("Not Now", role: .cancel) {}
        } message: { Text("Another app may have started a workout. Save what you have so far.") }
    }
}

struct StepView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        NavigationStack {
        // The wrist-down screen only updates on a schedule.
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            Group {
                if engine.isTreadmill {
                    if let next = engine.beltChange { BeltChangeView(next: next) }
                    else if engine.hasBeltTarget { TreadmillView() } else { EasyView() }
                } else {
                    switch engine.step.kind {
                    case .recovery: RestView()
                    case .work:
                        if engine.metersLeft != nil { RepView() } else { TimedRepView() }
                    case .steady, .warmup, .cooldown, .extra: EasyView()
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .padding(.horizontal, 6)
        }
        .toolbar { StepTitle(run: run) }
        }
    }
}

/// Only time, distance and heart rate.
struct EasyView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        VStack(alignment: .leading, spacing: 2) {
            BigNumber(value: RunFormat.elapsed(engine.now.seconds), size: 56, color: .yellow)
            BigNumber(value: distance.value, unit: distance.unit, size: 46)
            HeartRate(value: engine.heartRate, size: 42)
            Spacer(minLength: 0)
            footer(engine)
        }
    }

    @ViewBuilder
    private func footer(_ engine: RunEngine) -> some View {
        if engine.step.goal == .open, engine.nextStep != nil {
            Text("Action or side buttons for next").font(.footnote).foregroundStyle(.secondary)
        } else if engine.step.kind != .steady, let left = engine.secondsLeft {
            Text("\(RunFormat.left(left)) left").font(.footnote).foregroundStyle(.secondary)
        } else if engine.step.kind != .steady, let left = engine.metersLeft {
            let left = RunFormat.distance(left, units: engine.units, long: left > 1000)
            Text("\(left.value) \(left.unit) left").font(.footnote).foregroundStyle(.secondary)
        } else if engine.step.kind == .steady, let minutes = engine.plan?.minutes, minutes > 0 {
            Text("of \(RunFormat.minutes(minutes))").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// A rep by distance: the time of the rep and of the split being run, each with its target, and
/// the last split. What's left is only a detail: the athlete can see the line.
struct RepView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let left = engine.metersLeft ?? 0
        let isLong = (engine.step.splitEnds.first ?? 0) > 1000
        let shown = RunFormat.distance(left, units: engine.units, long: isLong)
        VStack(alignment: .leading, spacing: 2) {
            RepClock(
                label: isLong ? String(localized: "So far") : String(localized: "Rep"),
                seconds: engine.stepSeconds, target: engine.step.target.targetTotal, color: .yellow,
                size: engine.step.splitEnds.count > 1 ? 50 : 72
            )
            if engine.step.splitEnds.count > 1 {
                if let meters = engine.splitMeters {
                    RepClock(
                        label: String(localized: "This \(RunFormat.splitName(meters, units: engine.units))"),
                        seconds: engine.splitSeconds, target: engine.splitTarget
                    )
                }
                if let last = engine.splits.last {
                    let verdict = RunFormat.verdict((last.seconds, last.target))
                    ResultRow(
                        label: String(localized: "Last \(RunFormat.splitName(last.meters, units: engine.units))"),
                        value: RunFormat.split(last, of: engine.step),
                        note: verdict?.text,
                        noteColor: verdict?.verdict.color ?? .secondary
                    )
                }
            }
            Spacer(minLength: 0)
            HStack(alignment: .firstTextBaseline) {
                HeartRate(value: engine.heartRate, size: 28)
                Spacer(minLength: 4)
                Text("\(shown.value) \(shown.unit) left")
                    .font(.system(.body, design: .rounded, weight: .medium)).monospacedDigit()
                    .foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
        }
    }
}

/// A running time, big, with what it is and its target beside it.
private struct RepClock: View {
    var label: String
    var seconds: Double
    var target: ClosedRange<Double>?
    var color: Color = .primary
    var size: CGFloat = 50
    @ScaledMetric(relativeTo: .footnote) private var labelSize = 14
    @ScaledMetric(relativeTo: .body) private var targetSize = 18

    var body: some View {
        HStack(alignment: .lastTextBaseline, spacing: 4) {
            BigNumber(value: RunFormat.elapsed(seconds), size: size, color: color)
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 0) {
                Text(label).font(.system(size: labelSize * WatchSize.scale)).foregroundStyle(.secondary)
                if let target {
                    Text(RunFormat.range(target))
                        .font(.system(size: targetSize * WatchSize.scale, weight: .medium, design: .rounded))
                        .monospacedDigit()
                }
            }
            .lineLimit(1)
            // The time shrinks before the target does.
            .fixedSize()
        }
        .accessibilityElement(children: .combine)
    }
}

/// A hard part by time: run by feel, with pace only as a guide.
struct TimedRepView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        VStack(alignment: .leading, spacing: 3) {
            if let left = engine.secondsLeft {
                BigNumber(value: RunFormat.left(left), size: 60, color: .yellow)
            } else {
                BigNumber(value: RunFormat.elapsed(engine.stepSeconds), size: 60, color: .yellow)
            }
            HeartRate(value: engine.heartRate, size: 40)
            if let cue = engine.step.target.cue ?? engine.plan?.paceCue {
                Text(cue).font(.system(.body, design: .rounded, weight: .semibold))
                    .lineLimit(2).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
            }
            if let guide = UnitFormatter(units: engine.units).target(of: engine.step.target) {
                Text("About \(guide)").font(.footnote).foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
            if engine.step.goal == .open, engine.nextStep != nil {
                Text("Action or side buttons when done").font(.footnote).lineLimit(1).minimumScaleFactor(0.7).foregroundStyle(.secondary)
            }
        }
    }
}

/// The last rep stays up for the whole rest. Earlier ones are below it.
struct RestView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let offer = engine.offer.flatMap { engine.isOfferOpen || $0.isAdded ? $0 : nil }
        // The offer has to fit below without scrolling.
        let restSize: CGFloat = offer == nil ? 54 : 44
        ScrollView {
            VStack(alignment: .leading, spacing: 4) {
                if let left = engine.secondsLeft {
                    BigNumber(value: RunFormat.left(left), size: restSize, color: .yellow)
                } else if let left = engine.metersLeft {
                    BigNumber(value: "\(Int(left.rounded()))", unit: String(localized: "m left"), size: restSize, color: .yellow)
                    ResultRow(
                        label: String(localized: "Rest"),
                        value: RunFormat.elapsed(engine.stepSeconds),
                        note: engine.step.target.targetTotal.map(RunFormat.range)
                    )
                } else {
                    BigNumber(value: RunFormat.elapsed(engine.stepSeconds), size: restSize, color: .yellow)
                    if engine.nextStep != nil {
                        Text("Action or side buttons for next").font(.footnote).foregroundStyle(.secondary)
                    }
                }
                if let offer { OfferView(offer: offer) }
                if let last = engine.lastRep { RepResultView(result: last, units: engine.units) }
                if let next = engine.nextStep {
                    Text("Next: \(RunFormat.summary(of: next, units: engine.units, isTreadmill: engine.isTreadmill))")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                ForEach(Array(engine.reps.dropLast().reversed().enumerated()), id: \.offset) { _, result in
                    Divider()
                    RepResultView(result: result, units: engine.units)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// The coach's optional rep. Doing nothing leaves it out; hardware buttons or Controls add it.
struct OfferView: View {
    var offer: RunEngine.Offer

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(offer.isAdded ? "Extra rep added" : "Add a rep if \(offer.condition)")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(offer.isAdded ? .green : .primary)
                .lineLimit(3)
            Text(offer.isAdded ? "Press again to leave it out" : "Press Action or side buttons")
                .font(.footnote)
                .foregroundStyle(offer.isAdded ? Color.secondary : .green)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
    }
}

/// How a rep went: its time against the target, pace and heart rate.
struct RepResultView: View {
    var result: RunStepResult
    var units: UnitPreference
    var isTreadmill = false

    var body: some View {
        let formatter = UnitFormatter(units: units)
        let total: ClosedRange<Double>? = if case .distance(let goal) = result.step.goal, !result.isCutShort {
            result.step.targetSeconds(for: goal)
        } else { nil }
        let verdict = RunFormat.verdict((result.seconds, total))
        VStack(alignment: .leading, spacing: 0) {
            ResultRow(
                label: RunFormat.name(of: result.step),
                value: RunFormat.result(result.seconds, of: result.step),
                note: result.isCutShort ? String(localized: "Cut short") : verdict?.text,
                noteColor: verdict?.verdict.color ?? .secondary
            )
            Text([
                isTreadmill ? nil : formatter.pace(speedMps: result.speed),
                result.averageHeartRate.map { average in
                    let average = Int(average.rounded())
                    guard let highest = result.maxHeartRate else { return String(localized: "\(average) bpm") }
                    return String(localized: "\(average) avg, \(Int(highest.rounded())) max")
                },
            ].compactMap(\.self).joined(separator: " · "))
                .font(.footnote).foregroundStyle(.secondary)
                .lineLimit(1).minimumScaleFactor(0.7)
        }
    }
}

/// Every rep so far with its splits.
struct RepsView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(engine.reps.reversed().enumerated()), id: \.offset) { _, result in
                    RepResultView(result: result, units: engine.units, isTreadmill: engine.isTreadmill)
                    if result.splits.count > 1 {
                        Text(result.splits.map { RunFormat.split($0, of: result.step) }.joined(separator: "  "))
                            .font(.footnote).monospacedDigit()
                    }
                    Divider()
                }
            }
            .padding(.horizontal, 6)
        }
    }
}
