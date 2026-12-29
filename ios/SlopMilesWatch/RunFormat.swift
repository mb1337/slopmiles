import SwiftUI
import WatchKit

extension Color {
    static let slop = Color("AccentColor")
}

extension PaceVerdict {
    var color: Color {
        switch self {
        case .onTarget: .green
        case .tooFast: .cyan
        case .tooSlow: .orange
        }
    }
}

enum RunFormat {
    /// Like a stopwatch at the track: "46", "99", then "1:40", and "102:05" instead of hours.
    static func clock(_ seconds: Double) -> String {
        let total = Int(seconds.rounded())
        return total < 100 ? "\(total)" : String(format: "%d:%02d", total / 60, total % 60)
    }
    /// How long a run is planned to be: "95 min", to go with its clock.
    static func minutes(_ minutes: Double) -> String { String(localized: "\(Int(minutes.rounded())) min") }
    /// "38.4", "99.6" or "1:40.2", for track splits and short reps.
    static func tenths(_ seconds: Double) -> String {
        let total = Int((seconds * 10).rounded())
        return "\(clock(Double(total / 10))).\(total % 10)"
    }
    /// How long a step took: to the tenth when it's a short rep.
    static func result(_ seconds: Double, of step: RunStep) -> String {
        step.isShortRep ? tenths(seconds) : clock(seconds)
    }
    /// How long a split took: to the tenth on the track, but not every mile or km.
    static func split(_ split: RepSplit, of step: RunStep) -> String {
        step.isRepByDistance ? tenths(split.seconds) : clock(split.seconds)
    }
    /// A running clock counts whole seconds that have passed.
    static func elapsed(_ seconds: Double) -> String { clock(seconds.rounded(.down)) }
    /// A countdown reaches 0:00 when it's over, not a second before.
    static func left(_ seconds: Double) -> String { clock(seconds.rounded(.up)) }
    /// A rest or warm-up counts down to zero, then up: "35", "0", "+12".
    static func countdown(_ seconds: Double) -> String { seconds > -1 ? left(max(0, seconds)) : "+\(elapsed(-seconds))" }

    static func range(_ range: ClosedRange<Double>) -> String {
        let (from, to) = (clock(range.lowerBound), clock(range.upperBound))
        return from == to ? from : "\(from)–\(to)"
    }

    /// "On target", "2s fast", "3s slow": how far outside the range.
    static func verdict(_ split: (seconds: Double, target: ClosedRange<Double>?)) -> (text: String, verdict: PaceVerdict)? {
        guard let target = split.target else { return nil }
        let verdict = PaceVerdict(seconds: split.seconds, target: target)
        let off = PaceVerdict.secondsOff(split.seconds, target: target)
        switch verdict {
        case .onTarget: return (String(localized: "On target"), verdict)
        case .tooFast: return (String(localized: "\(-off)s fast"), verdict)
        case .tooSlow: return (String(localized: "\(off)s slow"), verdict)
        }
    }

    /// "640" and "m" for a rep, "2.35" and "mi" for longer.
    static func distance(_ meters: Double, units: UnitPreference, long: Bool) -> (value: String, unit: String) {
        guard long else { return ("\(Int(meters.rounded()))", "m") }
        let formatter = UnitFormatter(units: units)
        return (String(format: "%.2f", formatter.distanceValue(meters: meters)), formatter.unitLabel)
    }

    /// "Last 400", "Last mile"
    static func splitName(_ meters: Double, units: UnitPreference) -> String {
        if meters >= 1000 {
            let whole = abs(meters - UnitFormatter(units: units).metersPerUnit) < 10
            if whole { return units == .mi ? String(localized: "mile") : String(localized: "km") }
            return String(format: "%.2f %@", meters / UnitFormatter(units: units).metersPerUnit, units.rawValue)
        }
        return "\(Int(meters.rounded()))"
    }

    /// Belt speed on its own: "9.2".
    static func speed(_ metersPerSecond: Double, units: UnitPreference) -> String {
        String(format: "%.1f", metersPerSecond / UnitFormatter(units: units).speedUnitMps)
    }

    static func incline(_ percent: Double) -> String {
        percent.formatted(.number.precision(.fractionLength(0...1)))
    }

    /// One line on what a step asks for: "800 m in 3:12–3:17", "200 m in 38–40 s", "2 min easy".
    static func summary(of step: RunStep, units: UnitPreference, isTreadmill: Bool) -> String {
        let formatter = UnitFormatter(units: units)
        let goal = formatter.goal(of: step.target)
        // On its own in a sentence, "38–40" needs its unit.
        let total = isTreadmill ? nil : step.target.targetTotal.map { $0.upperBound < 99.5 ? "\(range($0)) s" : range($0) }
        let target = total ?? formatter.target(of: step.target, treadmill: isTreadmill) ?? step.target.cue
        switch step.kind {
        case .warmup: return [String(localized: "Warm up"), goal, target].compactMap(\.self).joined(separator: " · ")
        case .cooldown:
            // What's left of the day is rarely a round number.
            let goal = step.target.durationSeconds.flatMap { $0 >= 120 ? minutes($0 / 60) : nil } ?? goal
            return [String(localized: "Cool down"), goal, target].compactMap(\.self).joined(separator: " · ")
        case .recovery: return [goal ?? String(localized: "Rest"), target ?? String(localized: "easy")].joined(separator: " · ")
        case .work, .steady, .extra:
            guard let goal else { return target ?? String(localized: "Run") }
            guard let target else { return goal }
            return !isTreadmill && step.target.targetTotal != nil ? String(localized: "\(goal) in \(target)") : "\(goal) · \(target)"
        }
    }

    static func name(of step: RunStep) -> String {
        switch step.kind {
        case .steady: String(localized: "Run")
        case .warmup: String(localized: "Warm up")
        case .cooldown: String(localized: "Cool down")
        case .recovery: String(localized: "Rest")
        case .extra: String(localized: "Plan done")
        case .work:
            if step.isOptional { String(localized: "Extra rep") }
            else if let rep = step.rep, let count = step.repCount, count > 1 { String(localized: "Rep \(rep) of \(count)") }
            else { String(localized: "Hard part") }
        }
    }
}

/// Sizes are given for Apple Watch Ultra, and get smaller with the screen.
enum WatchSize {
    static let scale: CGFloat = {
        let screen = WKInterfaceDevice.current().screenBounds
        return min(1, screen.width / 211, screen.height / 257)
    }()
    /// Where a page starts, below its title.
    static let top = 55 * scale
    /// Kept free at the bottom of a page, for the dots.
    static let bottom = 26 * scale
    /// Kept free on each side, so the screen's corners don't cut into the last row.
    static let side = 10 * scale
}

extension View {
    /// Fills the screen between the title and the page dots. Measured from the whole screen, since
    /// the top edge a page is given moves with its content.
    func runPage(top: CGFloat = WatchSize.top, bottom: CGFloat = WatchSize.bottom, side: CGFloat = WatchSize.side) -> some View {
        GeometryReader { screen in
            self
                .padding(EdgeInsets(top: top, leading: side, bottom: bottom, trailing: side))
                .frame(width: screen.size.width, height: screen.size.height)
        }
        .ignoresSafeArea(edges: .vertical)
    }

    /// Scrolling content fades out above the page dots and the corners.
    func fadesAtBottom() -> some View {
        mask {
            VStack(spacing: 0) {
                Color.black
                LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom).frame(height: 14 * WatchSize.scale)
                Color.clear.frame(height: 14 * WatchSize.scale)
            }
        }
        .ignoresSafeArea(edges: .bottom)
    }
}

/// The rows of a run page, spread evenly from the title down to the page dots.
struct RunColumn<Content: View>: View {
    @ViewBuilder var content: Content

    var body: some View {
        Group(subviews: content) { rows in
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { Spacer(minLength: 5 * WatchSize.scale) }
                    row
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private extension View {
    /// Takes off most of the empty space a font keeps above and below its digits, so rows are
    /// spaced by what's seen.
    func trimmed(_ size: CGFloat) -> some View { padding(.vertical, -0.2 * size) }
}

/// The number that matters most, as big as the watch allows.
struct BigNumber: View {
    var value: String
    var unit: String?
    var size: CGFloat = 52
    var color: Color = .primary

    var body: some View {
        let size = size * WatchSize.scale
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text(value)
                .font(.system(size: size, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(color)
            if let unit {
                Text(unit)
                    .font(.system(size: size * 0.4, weight: .semibold, design: .rounded))
                    .foregroundStyle(.secondary)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.5)
        // Shrinks to fit the width only. Otherwise it gives up height that nothing else needs.
        .fixedSize(horizontal: false, vertical: true)
        .trimmed(size)
    }
}

struct HeartRate: View {
    var value: Double?
    var size: CGFloat = 26

    var body: some View {
        let size = size * WatchSize.scale
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Image(systemName: "heart.fill").font(.system(size: size * 0.6)).foregroundStyle(.red)
                // Halfway up the digits, which share a baseline with whatever is beside them.
                .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + size * 0.35 }
            Text(value.map { "\(Int($0.rounded()))" } ?? "--")
                .font(.system(size: size, weight: .semibold, design: .rounded))
                .monospacedDigit()
        }
        .lineLimit(1)
        .fixedSize()
        .trimmed(size)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(value.map { Text("Heart rate \(Int($0.rounded()))") } ?? Text("No heart rate yet"))
    }
}

/// The name of the step, up beside the clock.
struct StepTitle: ToolbarContent {
    var run: RunSession

    /// A plan with one hard part says what that is better than "Hard part" does.
    private var title: String {
        let step = run.engine.step
        if step.kind == .work, step.repCount == 1, let title = run.engine.plan?.title { return title }
        return RunFormat.name(of: step)
    }

    var body: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Text(run.hasStopped ? String(localized: "Not recording") : run.isPaused ? String(localized: "Paused") : title)
                .font(.system(.footnote, design: .rounded, weight: .bold))
                .foregroundStyle(run.hasStopped ? .red : run.isPaused ? .yellow : .slop)
                .lineLimit(1)
                // A short title would be centered in the smallest width a toolbar gives.
                .frame(minWidth: 60, alignment: .leading)
        }
    }
}

/// "Last 400   1:36   On target", or with the target to run: "This 400   0:46   1:36–1:38"
struct ResultRow: View {
    var label: String
    var value: String
    var note: String?
    var noteColor: Color = .primary
    @ScaledMetric(relativeTo: .footnote) private var labelSize = 14
    @ScaledMetric(relativeTo: .title3) private var valueSize = 22
    @ScaledMetric(relativeTo: .body) private var noteSize = 17

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(label).font(.system(size: labelSize * WatchSize.scale)).foregroundStyle(.secondary)
            Spacer(minLength: 2)
            Text(value).font(.system(size: valueSize * WatchSize.scale, weight: .semibold, design: .rounded)).monospacedDigit()
            if let note {
                Text(note).font(.system(size: noteSize * WatchSize.scale, weight: .medium, design: .rounded))
                    .monospacedDigit().foregroundStyle(noteColor)
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.6)
        .fixedSize(horizontal: false, vertical: true)
    }
}
