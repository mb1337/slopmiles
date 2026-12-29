import SwiftUI

/// What to set the belt to, in the biggest numbers. The crown changes the speed when the belt
/// isn't at the planned one, so distance still adds up.
struct TreadmillView: View {
    @Environment(RunSession.self) private var run
    @State private var speed = 0.0
    @FocusState private var isFocused: Bool

    var body: some View {
        let engine = run.engine
        let step = engine.step
        let formatter = UnitFormatter(units: engine.units)
        let distance = RunFormat.distance(engine.now.meters, units: engine.units, long: true)
        RunColumn {
            BeltSettings(step: step, speed: engine.beltSpeed, units: engine.units)
            if step.targetSpeed == nil, step.target.inclinePercent == nil, let cue = step.target.cue ?? engine.plan?.paceCue {
                Text(cue).font(.system(.title3, design: .rounded, weight: .semibold)).lineLimit(2).minimumScaleFactor(0.6)
            }
            if engine.goesByBelt, let planned = step.targetSpeed, let belt = engine.beltSpeed, abs(belt - planned) > 0.02 {
                Text("Plan \(RunFormat.speed(planned, units: engine.units))").font(.footnote).foregroundStyle(.orange)
            }
            HStack(alignment: .firstTextBaseline) {
                if let left = engine.secondsLeft {
                    BigNumber(value: RunFormat.left(left), size: 44, color: .yellow)
                } else {
                    let elapsed = engine.step.goal == .open && engine.nextStep != nil ? engine.stepSeconds : engine.now.seconds
                    BigNumber(value: RunFormat.elapsed(elapsed), size: 44, color: .yellow)
                }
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
            if engine.step.goal == .open, engine.nextStep != nil {
                Text("Action or side buttons for next").font(.footnote).foregroundStyle(.secondary)
            } else if let next = engine.nextStep {
                Text("Next: \(RunFormat.summary(of: next, units: engine.units, isTreadmill: true))")
                    .font(.footnote).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
            }
        }
        .focusable(engine.goesByBelt)
        .focused($isFocused)
        .digitalCrownRotation(
            $speed,
            from: 0.5,
            through: engine.units == .mi ? 20 : 32,
            by: 0.1,
            sensitivity: .low,
            isContinuous: false,
            isHapticFeedbackEnabled: true
        )
        .onAppear {
            showBelt()
            isFocused = true
        }
        .onChange(of: step) { showBelt() }
        .onChange(of: speed) { _, shown in
            guard let belt = engine.beltSpeed, abs(shown - belt / formatter.speedUnitMps) > 0.05 else { return }
            run.setBeltSpeed((shown * 10).rounded() / 10 * formatter.speedUnitMps)
        }
    }

    private func showBelt() {
        guard let belt = run.engine.beltSpeed else { return }
        speed = belt / UnitFormatter(units: run.engine.units).speedUnitMps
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
                BigNumber(value: RunFormat.speed(speed, units: units), unit: units == .mi ? "mph" : "km/h", size: 54)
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

/// Ten seconds' notice to set the belt for the next step.
struct BeltChangeView: View {
    var next: RunStep
    @Environment(RunSession.self) private var run

    var body: some View {
        let engine = run.engine
        RunColumn {
            Text("Change belt in \(RunFormat.left(engine.secondsLeft ?? 0)) s")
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
