import SwiftUI

/// The workout while it goes on: controls to the left, the step in the middle, the reps or exercises to
/// the right.
struct RunView: View {
    enum Page { case controls, step, reps }

    @Environment(RunSession.self) private var run
    @State private var page = Page.step

    var body: some View {
        TabView(selection: $page) {
            ControlsView { page = .step }.tag(Page.controls)
            if let strength = run.strength {
                StrengthStepView()
                    // Once the plan is done, a double tap is for End and Save.
                    .marksByDoubleTap(run, isEnabled: page == .step && !run.hasStopped && !strength.isPlanDone)
                    .tag(Page.step)
                if strength.setCount > 0 { ExercisesView().tag(Page.reps) }
            } else {
                StepView().marksByDoubleTap(run, isEnabled: page == .step && !run.hasStopped).tag(Page.step)
                if run.engine.hasReps { RepsView().tag(Page.reps) }
            }
        }
        // The dots are the only sign that there are controls to swipe to.
        .tabViewStyle(.page(indexDisplayMode: .always))
        #if DEBUG
        // `-page controls` or `-page reps`, for screenshots.
        .onAppear {
            switch UserDefaults.standard.string(forKey: "page") {
            case "controls": page = .controls
            case "reps": page = .reps
            default: break
            }
        }
        #endif
        // Not from the controls, where a button could change under a finger.
        .onChange(of: run.strength?.index ?? run.engine.index) { if page == .reps { page = .step } }
        .alert("Recording Stopped", isPresented: Bindable(run).asksToSave) {
            Button("End and Save") { Task { await run.end() } }
            Button("Not Now", role: .cancel) {}
        } message: { Text("Another app may have started a workout. Save what you have so far.") }
    }
}

struct StepView: View {
    @Environment(RunSession.self) private var run
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        let engine = run.engine
        NavigationStack {
            Group {
                if isDimmed, !run.isPaused, !run.hasStopped {
                    // The wrist-down screen only updates on a schedule.
                    TimelineView(.periodic(from: .now, by: 1)) { _ in
                        stepBody(for: run.engine)
                    }
                } else {
                    stepBody(for: engine)
                }
            }
            .runPage()
            .toolbar { StepTitle(run: run) }
        }
    }

    @ViewBuilder
    private func stepBody(for engine: RunEngine) -> some View {
        if engine.isTreadmill {
            if let next = engine.beltChange { BeltChangeView(next: next) }
            else if engine.hasBeltTarget { TreadmillView() }
            else if engine.step.kind == .warmup { WarmupView() } else { EasyView() }
        } else {
            switch engine.step.kind {
            case .recovery: RestView()
            case .work:
                if engine.metersLeft != nil { RepView() } else { TimedRepView() }
            case .warmup: WarmupView()
            case .steady, .cooldown, .extra: EasyView()
            }
        }
    }
}

/// Only time, distance and heart rate.
struct EasyView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        RunColumn {
            ClockNumber(size: 62) { .run($0) }
            BigNumber(value: distance.value, unit: distance.unit, size: 52)
            HeartRate(value: engine.heartRate, size: 46)
            footer(engine)
        }
    }

    @ViewBuilder
    private func footer(_ engine: RunEngine) -> some View {
        if engine.step.kind != .steady, let left = engine.secondsLeft {
            Ticking { seconds, tenths in
                Text("\(Text(time: RunFormat.left(engine.secondsLeft(at: seconds) ?? left, tenths: tenths), tenths: tenths)) left")
            }
            .font(.footnote).monospacedDigit().foregroundStyle(.secondary)
        } else if engine.step.kind != .steady, let left = engine.metersLeft {
            Text(RunFormat.left(left, of: engine, long: left > 1000)).font(.footnote).foregroundStyle(.secondary)
        } else if engine.step.kind == .steady, let minutes = engine.plan?.minutes, minutes > 0 {
            Text("of \(RunFormat.minutes(minutes))").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

/// Counts the warm-up down, and then up until the athlete starts the first rep.
struct WarmupView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        RunColumn {
            if case .distance(let goal) = engine.step.goal {
                let left = goal - engine.stepMeters
                let shown = RunFormat.distance(abs(left), units: engine.units, long: true)
                BigNumber(value: (left < 0 ? "+" : "") + shown.value, unit: shown.unit, size: 60, color: left < 0 ? .orange : .yellow)
                ClockNumber(size: 48, color: .primary) { .step(engine.stepSeconds(at: $0)) }
            } else {
                ClockNumber(size: 60) { engine.stepClock(at: $0) }
                BigNumber(value: distance.value, unit: distance.unit, size: 48)
            }
            HeartRate(value: engine.heartRate, size: 42)
            NextStepView(engine: engine)
        }
    }
}

/// What's next, and how to start it when it waits for the athlete.
struct NextStepView: View {
    var engine: RunEngine

    /// On the treadmill only what to set the belt to, or it wouldn't fit on a line.
    private var next: RunStep? {
        guard var next = engine.nextStep else { return nil }
        if engine.isTreadmill, next.targetSpeed != nil {
            next.target.minHeartrate = nil
            next.target.maxHeartrate = nil
        }
        return next
    }

    var body: some View {
        if let next {
            VStack(alignment: .leading, spacing: 0) {
                if engine.endsByButton { Text(StepButton.current.toStart).foregroundStyle(.green) }
                Text("Next: \(RunFormat.summary(of: next, units: engine.units, isTreadmill: engine.isTreadmill))")
                    .foregroundStyle(.secondary)
            }
            .font(.footnote)
            .lineLimit(1).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A rep by distance: its time and when it should be at the next split, then how it stood at the
/// last one and how long that took. What's left is only a detail: the athlete can see the line.
struct RepView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let left = engine.metersLeft ?? 0
        let isLong = (engine.step.splitEnds.first ?? 0) > 1000
        RunColumn {
            ClockNumber(size: 84) { .step(engine.stepSeconds(at: $0)) }
            if let next = engine.nextSplit {
                let mark = RunFormat.splitMark(next.meters, of: engine.step, units: engine.units)
                ResultRow(
                    label: engine.step.splitEnds.count > 1 ? String(localized: "Target \(mark)") : String(localized: "Target"),
                    value: RunFormat.range(next.target)
                )
            } else if let pace = UnitFormatter(units: engine.units).target(of: engine.step.target) {
                ResultRow(label: String(localized: "Target"), value: pace)
            }
            if engine.step.splitEnds.count > 1 {
                if let total = engine.splitTotal {
                    SplitRow(label: String(localized: "At \(RunFormat.splitMark(total.meters, of: engine.step, units: engine.units))"), split: total)
                }
                if let last = engine.splits.last {
                    SplitRow(label: String(localized: "Last \(RunFormat.splitName(last.meters, units: engine.units))"), split: last)
                }
            } else if let last = engine.lastRep {
                RepTime(label: String(localized: "Last rep"), result: last)
            }
            HStack(alignment: .firstTextBaseline) {
                HeartRate(value: engine.heartRate, size: engine.step.splitEnds.count > 1 ? 28 : 36)
                Spacer(minLength: 4)
                Text(RunFormat.left(left, of: engine, long: isLong))
                    .font(.system(.body, design: .rounded, weight: .medium)).monospacedDigit()
                    .foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
        }
    }
}

/// A split's time and how far off its target it was.
private struct SplitRow: View {
    @Environment(RunSession.self) private var run
    var label: String
    var split: RepSplit

    var body: some View {
        let verdict = RunFormat.verdict((split.seconds, split.target))
        ResultRow(
            label: label,
            value: RunFormat.split(split, of: run.engine.step),
            note: verdict?.text,
            noteColor: verdict?.verdict.color ?? .secondary
        )
    }
}

/// A hard part by time: run by feel, with pace only as a guide.
struct TimedRepView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        RunColumn {
            ClockNumber(size: 72) { engine.stepClock(at: $0) }
            HeartRate(value: engine.heartRate, size: 46)
            VStack(alignment: .leading, spacing: 2) {
                if let cue = engine.cue {
                    Text(cue).font(.system(.body, design: .rounded, weight: .semibold))
                        .lineLimit(2).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
                }
                if let guide = UnitFormatter(units: engine.units).target(of: engine.step.target) {
                    Text("About \(guide)").font(.footnote).foregroundStyle(.secondary)
                }
                if engine.endsByButton {
                    Text(StepButton.current.whenDone).font(.footnote).foregroundStyle(.secondary)
                        .lineLimit(1).minimumScaleFactor(0.7)
                }
            }
        }
    }
}

/// The last rep stays up for the whole rest, with as many earlier ones as there's room for. The
/// rest of them are on the page to the right.
struct RestView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let offer = engine.offer.flatMap { engine.isOfferOpen || $0.isAdded ? $0 : nil }
        let reps = engine.reps
        VStack(alignment: .leading, spacing: 5 * WatchSize.scale) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                ClockNumber(size: 56) { engine.stepClock(at: $0) }
                Spacer(minLength: 0)
                HeartRate(value: engine.heartRate, size: 26)
            }
            ViewThatFits(in: .vertical) {
                details(engine: engine, offer: offer, reps: reps, earlier: 3)
                details(engine: engine, offer: offer, reps: reps, earlier: 2)
                details(engine: engine, offer: offer, reps: reps, earlier: 1)
                details(engine: engine, offer: offer, reps: reps, earlier: 0)
                details(engine: engine, offer: offer, reps: reps, earlier: 0, isShort: true)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func details(
        engine: RunEngine, offer: RunEngine.Offer?, reps: [RunStepResult], earlier: Int, isShort: Bool = false
    ) -> some View {
        RunColumn {
            if let left = engine.metersLeft {
                Text(RunFormat.left(left, of: engine, long: false)).font(.footnote).monospacedDigit().foregroundStyle(.secondary)
            } else if engine.endsByButton {
                Text(StepButton.current.forNext).font(.footnote).foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
            if let offer { OfferView(offer: offer) }
            if let last = reps.last {
                if isShort { RepTime(result: last) } else { RepResultView(result: last) }
            }
            ForEach(Array(reps.dropLast().reversed().prefix(earlier).enumerated()), id: \.offset) { _, result in
                RepTime(result: result)
            }
            if let next = engine.nextStep, !isShort {
                Text("Next: \(RunFormat.summary(of: next, units: engine.units, isTreadmill: engine.isTreadmill))")
                    .font(.footnote).foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The coach's optional rep. Doing nothing leaves it out; the Action button, a double tap or Controls adds it.
struct OfferView: View {
    var offer: RunEngine.Offer

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(offer.isAdded ? "Extra rep added" : "Add a rep if \(offer.condition)")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(offer.isAdded ? .green : .primary)
                .lineLimit(3)
            Text(StepButton.current.forOffer(isAdded: offer.isAdded))
                .font(.footnote)
                .foregroundStyle(offer.isAdded ? Color.secondary : .green)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
    }
}

/// How a rep went: its time against the target.
struct RepTime: View {
    var label: String?
    var result: RunStepResult

    var body: some View {
        let total: ClosedRange<Double>? = if case .distance(let goal) = result.step.goal, !result.isCutShort {
            result.step.targetSeconds(for: goal)
        } else { nil }
        let verdict = RunFormat.verdict((result.seconds, total))
        ResultRow(
            label: label ?? RunFormat.name(of: result.step),
            value: RunFormat.result(result.seconds, of: result.step),
            note: result.isCutShort ? String(localized: "Cut short") : verdict?.text,
            noteColor: verdict?.verdict.color ?? .secondary
        )
    }
}

/// A rep's time with its heart rate.
struct RepResultView: View {
    var result: RunStepResult

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            RepTime(result: result)
            if let average = result.averageHeartRate {
                let average = Int(average.rounded())
                Text(result.maxHeartRate.map { "\(average) avg, \(Int($0.rounded())) max bpm" } ?? "\(average) bpm")
                    .font(.footnote).foregroundStyle(.secondary)
                    .lineLimit(1).minimumScaleFactor(0.7).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// Every rep so far with its splits.
struct RepsView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let reps = Array(run.engine.reps.reversed().enumerated())
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(reps, id: \.offset) { index, result in
                        if index > 0 { Divider() }
                        RepResultView(result: result)
                        if result.splits.count > 1 {
                            Text(result.splits.map { RunFormat.split($0, of: result.step) }.joined(separator: "  "))
                                .font(.footnote).monospacedDigit()
                        }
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
                    Text("Reps").font(.system(.footnote, design: .rounded, weight: .bold)).foregroundStyle(Color.slop)
                        .frame(minWidth: 60, alignment: .leading)
                }
            }
        }
    }
}
