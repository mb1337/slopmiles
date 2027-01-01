import SwiftUI
import WatchKit

extension Color {
    /// The athlete's theme color, which the iPhone sends with the plans. Trail Mint until then.
    static var slop: Color { PhoneLink.shared.book?.accent.map(Color.init(hex:)) ?? Color("AccentColor") }

    init(hex: UInt32) {
        self.init(red: Double(hex >> 16 & 0xFF) / 255, green: Double(hex >> 8 & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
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

    /// For the one button a screen is about. Every theme's dark-mode accent is too light for white text.
    func mainButton() -> some View {
        foregroundStyle(.black).buttonStyle(.borderedProminent).tint(.slop)
    }

    /// A page's title in the theme color. watchOS draws a plain one in the app's own, always Trail Mint.
    func themedTitle(_ title: Text) -> some View {
        navigationTitle { title.foregroundStyle(Color.slop) }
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

extension Text {
    /// A running clock's time. Without tenths it keeps their place free, so the time neither moves nor
    /// changes size when the wrist comes up and they appear.
    init(time: String, tenths: Bool) {
        self = tenths ? Text(time) : Text("\(Text(time))\(Text(verbatim: ".0").foregroundStyle(.clear).accessibilityLabel(Text(verbatim: "")))")
    }
}

/// The number that matters most, as big as the watch allows.
struct BigNumber: View {
    var value: Text
    var unit: String?
    var size: CGFloat = 52
    var color: Color = .primary

    init(value: Text, unit: String? = nil, size: CGFloat = 52, color: Color = .primary) {
        (self.value, self.unit, self.size, self.color) = (value, unit, size, color)
    }

    init(value: String, unit: String? = nil, size: CGFloat = 52, color: Color = .primary) {
        self.init(value: Text(value), unit: unit, size: size, color: color)
    }

    var body: some View {
        let size = size * WatchSize.scale
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            value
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

/// A page that keeps up with the wrist down, when the screen only updates on a schedule. Changes show by
/// themselves with the wrist up. It's one timeline either way, so the page keeps its state and focus.
struct WristDownUpdates<Content: View>: View {
    @ViewBuilder var content: () -> Content
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        TimelineView(.periodic(from: .now, by: isDimmed ? 1 : 60)) { _ in content() }
    }
}

/// Updates ten times a second with the workout's time, for a clock with tenths. With the wrist down
/// the screen only updates every second, so tenths are left out: show the time with `Text(time:tenths:)`,
/// which keeps their place.
struct Ticking<Content: View>: View {
    @ViewBuilder var content: (_ seconds: Double, _ tenths: Bool) -> Content
    @Environment(RunSession.self) private var run
    @Environment(\.isLuminanceReduced) private var isDimmed

    var body: some View {
        if run.isPaused || run.hasStopped {
            content(run.seconds(at: .now), !isDimmed)
        } else {
            TimelineView(.periodic(from: .now, by: isDimmed ? 1 : 0.1)) { context in
                content(run.seconds(at: context.date), !isDimmed)
            }
        }
    }
}

/// A running clock, big. It's told the workout's time, and says what to show then.
struct ClockNumber: View {
    var size: CGFloat
    var color: Color = .yellow
    var clock: (_ seconds: Double) -> RunEngine.MainClock

    var body: some View {
        Ticking { seconds, tenths in
            let clock = clock(seconds)
            BigNumber(value: Text(time: RunFormat.clock(clock, tenths: tenths), tenths: tenths), size: size, color: clock.isOvertime ? .orange : color)
        }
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

    /// A plan with one hard part says what that is better than "Hard part" does, and so does a race day's warm-up.
    private var title: String {
        if let strength = run.strength { return StrengthFormat.title(of: strength.part) }
        let step = run.engine.step
        if let plan = run.engine.plan, step.kind == .work ? step.repCount == 1 : step.kind == .steady && plan.racePart != nil { return plan.title }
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
