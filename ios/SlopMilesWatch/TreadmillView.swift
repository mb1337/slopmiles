import SwiftUI

/// What to set the belt to, in the biggest numbers. The crown changes the speed when the belt
/// isn't at the planned one or none is planned, so distance still adds up.
struct TreadmillView: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        let step = engine.step
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        RunColumn {
            BeltSettings(step: step, speed: engine.beltSpeed, units: engine.units)
            if step.targetSpeed == nil, step.target.inclinePercent == nil, let cue = engine.cue {
                Text(cue).font(.system(.title3, design: .rounded, weight: .semibold)).lineLimit(2).minimumScaleFactor(0.6)
            }
            if engine.goesByBelt, let planned = step.targetSpeed, let belt = engine.beltSpeed, abs(belt - planned) > 0.02 {
                Text("Plan \(RunFormat.speed(planned, units: engine.units))").font(.footnote).foregroundStyle(.orange)
            }
            HStack(alignment: .firstTextBaseline) {
                ClockNumber(size: 44) { engine.mainClock(at: $0) }
                Spacer(minLength: 4)
                HeartRate(value: engine.heartRate, size: 36)
            }
            HStack(alignment: .firstTextBaseline) {
                BigNumber(value: distance.value, unit: distance.unit, size: 24)
                Spacer(minLength: 4)
                if let low = step.target.minHeartrate, let high = step.target.maxHeartrate {
                    Text("\(Int(low))–\(Int(high)) bpm")
                        .font(.system(.body, design: .rounded, weight: .medium))
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .accessibilityLabel("Aim for \(Int(low)) to \(Int(high)) beats per minute")
                }
            }
            if let offer = engine.offer { OfferView(offer: offer) }
            if engine.nextStep != nil { NextStepView(engine: engine) }
        }
        .beltCrown(engine.beltSpeed, units: engine.units)
    }
}

extension View {
    /// Lets the crown change the belt's speed, in meters per second. Not without one.
    func beltCrown(_ speed: Double?, units: UnitPreference) -> some View { modifier(BeltCrown(speed: speed, units: units)) }
}

private struct BeltCrown: ViewModifier {
    var speed: Double?
    var units: UnitPreference
    @Environment(RunSession.self) private var run
    /// In mph or km/h.
    @State private var shown = 0.0
    @FocusState private var isFocused: Bool

    private var unit: Double { UnitFormatter(units: units).speedUnitMps }

    func body(content: Content) -> some View {
        content
            .focusable(speed != nil)
            .focused($isFocused)
            .digitalCrownRotation(
                $shown,
                from: units == .mi ? 1.0 : 1.5,
                through: units == .mi ? 20 : 32,
                by: 0.1,
                sensitivity: .low,
                isContinuous: false,
                isHapticFeedbackEnabled: true
            )
            .onAppear {
                if let speed { shown = speed / unit }
                isFocused = true
            }
            // By the next step, or on the iPhone. The crown has to go on from there, but isn't corrected while it turns.
            .onChange(of: speed) { _, speed in
                if let speed, abs(shown - speed / unit) > 0.06 { shown = speed / unit }
            }
            .onChange(of: shown) { _, shown in
                guard let speed, abs(shown - speed / unit) > 0.05 else { return }
                run.setBeltSpeed((shown * 10).rounded() / 10 * unit)
            }
    }
}

/// "9.2 mph" and "1 %". An incline the plan doesn't give isn't shown, so it can't be read as flat.
private struct BeltSettings: View {
    var step: RunStep
    var speed: Double?
    var units: UnitPreference

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            if let speed {
                BeltSpeed(speed: speed, units: units, size: 54)
                // Both shrink only once neither has room, so they stay the same size.
                .layoutPriority(1)
            }
            if let incline = step.target.inclinePercent {
                BigNumber(value: RunFormat.incline(incline), unit: "%", size: 54)
                    .accessibilityLabel("Incline \(RunFormat.incline(incline)) percent")
            }
        }
    }
}

struct BeltSpeed: View {
    /// In meters per second.
    var speed: Double
    var units: UnitPreference
    var size: CGFloat

    var body: some View {
        BigNumber(value: RunFormat.speed(speed, units: units), unit: units == .mi ? "mph" : "km/h", size: size)
    }
}

/// Asks what to set the belt to for a step that doesn't say, before the run can start.
struct BeltStep: View {
    var belt: BeltChoice
    @Environment(RunSession.self) private var run

    var body: some View {
        let units = run.upcoming?.units ?? .mi
        NavigationStack {
            RunColumn {
                Text(belt.name).font(.system(.headline, design: .rounded)).foregroundStyle(Color.slop).lineLimit(2).minimumScaleFactor(0.7)
                BeltSpeed(speed: belt.speed, units: units, size: 54)
                Text("Turn the crown to set the belt").font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
                Button { run.confirmBelt() } label: {
                    Label("Set", systemImage: "checkmark").frame(maxWidth: .infinity)
                }
                .mainButton()
                .handGestureShortcut(.primaryAction)
            }
            .runPage(top: 62 * WatchSize.scale, bottom: 12 * WatchSize.scale)
            .beltCrown(belt.speed, units: units)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { run.cancel() }
                }
            }
        }
    }
}

/// What the belt was just set to, from the slowest to the fastest, which goes back to change it.
struct BeltLink: View {
    @Environment(RunSession.self) private var run

    var body: some View {
        let units = run.upcoming?.units ?? .mi
        let all = run.belts.map(\.speed)
        let ends = [all.min(), all.max()].compactMap(\.self).map { RunFormat.speed($0, units: units) }
        let speeds = ends.first == ends.last ? ends.first ?? "" : ends.joined(separator: "–")
        Button { run.changeBelts() } label: {
            Text("\(speeds) \(units == .mi ? "mph" : "km/h")").lineLimit(1).minimumScaleFactor(0.6).frame(maxWidth: .infinity)
            .font(.footnote.weight(.medium))
            .padding(.horizontal, 10 * WatchSize.scale)
            .frame(height: 36 * WatchSize.scale)
            .background(.quaternary)
            .clipShape(.capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Belt speed: \(speeds)")
        .accessibilityHint("Changes the speed")
    }
}

/// Ten seconds' notice to set the belt for the next step.
struct BeltChangeView: View {
    var next: RunStep
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        RunColumn {
            Ticking { seconds, tenths in
                Text("Change belt in \(Text(time: RunFormat.left(engine.secondsLeft(at: seconds) ?? 0, tenths: tenths), tenths: tenths)) s")
            }
                .font(.system(.headline, design: .rounded)).monospacedDigit().foregroundStyle(.yellow)
            BeltSettings(step: next, speed: engine.beltSpeed(for: next), units: engine.units)
            VStack(alignment: .leading, spacing: 0) {
                Text(RunFormat.name(of: next)).font(.system(.body, design: .rounded, weight: .semibold))
                if let goal = UnitFormatter(units: engine.units).goal(of: next.target) {
                    Text("for \(goal)").font(.footnote).foregroundStyle(.secondary)
                }
            }
            HeartRate(value: engine.heartRate, size: 30)
        }
    }
}
