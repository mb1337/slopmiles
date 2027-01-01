import SwiftUI

extension EnvironmentValues {
    /// Distance/pace formatting in the athlete's preferred units.
    @Entry var units = UnitFormatter(units: .mi)
}

// MARK: - Error alerts

/// A failed action, presented as an alert.
struct ErrorMessage: Identifiable {
    let id = UUID()
    let title: LocalizedStringResource
    let message: String

    init(_ title: LocalizedStringResource, _ error: any Error) {
        self.title = title
        self.message = error.localizedDescription
    }
}

extension View {
    func errorAlert(_ error: Binding<ErrorMessage?>) -> some View {
        alert(
            error.wrappedValue.map { Text($0.title) } ?? Text(verbatim: ""),
            isPresented: Binding(
                get: { error.wrappedValue != nil },
                set: { if !$0 { error.wrappedValue = nil } }
            ),
            presenting: error.wrappedValue
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { error in
            Text(error.message)
        }
    }
}

extension Binding<ErrorMessage?> {
    /// Runs `action`, presenting any non-cancellation error via `errorAlert`.
    func capture(_ title: LocalizedStringResource, _ action: () async throws -> Void) async {
        do {
            try await action()
        } catch where error.isCancellation {
        } catch {
            wrappedValue = ErrorMessage(title, error)
        }
    }
}

// MARK: - Surfaces

extension View {
    /// `.slop-surface`: panel fill with a hairline border.
    func slopSurface(cornerRadius: CGFloat = 16) -> some View {
        modifier(SurfaceModifier(cornerRadius: cornerRadius, filled: true))
    }

    /// `rounded-xl border` on the page ground: the web's list containers.
    func slopOutlined(cornerRadius: CGFloat = 12) -> some View {
        modifier(SurfaceModifier(cornerRadius: cornerRadius, filled: false))
    }

    /// The page background used by every screen.
    func slopScreenBackground() -> some View {
        modifier(ScreenBackground())
    }
}

private struct SurfaceModifier: ViewModifier {
    let cornerRadius: CGFloat
    let filled: Bool
    @Environment(\.slop) private var theme

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        content
            .background(filled ? theme.panel : theme.ground, in: shape)
            .clipShape(shape)
            .overlay(shape.strokeBorder(SlopTheme.borderStrong, lineWidth: 1))
    }
}

private struct ScreenBackground: ViewModifier {
    @Environment(\.slop) private var theme

    func body(content: Content) -> some View {
        content
            .foregroundStyle(SlopTheme.ink)
            .background(theme.ground.ignoresSafeArea())
            .scrollContentBackground(.hidden)
    }
}

extension View {
    /// For a toolbar button with the `.confirm` role. iOS fills those with the app's tint and writes
    /// in white, which is hard to read on the bright dark-mode `accent`. The tint only takes effect
    /// with the button style set.
    func confirmButtonStyle() -> some View {
        modifier(ConfirmButtonStyle())
    }
}

private struct ConfirmButtonStyle: ViewModifier {
    @Environment(\.slop) private var theme

    func body(content: Content) -> some View {
        content
            .buttonStyle(.glassProminent)
            .tint(theme.accentSolid)
    }
}

/// A 1pt rule in the web's `border-black/[0.07]` color.
struct Hairline: View {
    var vertical = false

    var body: some View {
        Rectangle()
            .fill(SlopTheme.border)
            .frame(width: vertical ? 1 : nil, height: vertical ? nil : 1)
    }
}

// MARK: - Text styles

/// `text-[11px] font-bold uppercase tracking-wider`.
struct EyebrowText: View {
    let text: String
    var color: Color = SlopTheme.muted

    init(_ text: String, color: Color = SlopTheme.muted) {
        self.text = text
        self.color = color
    }

    var body: some View {
        Text(text.uppercased())
            .bodyFont(11, weight: .bold)
            .tracking(0.6)
            .foregroundStyle(color)
    }
}

/// A `font-display` section title with an optional subtitle.
struct SectionHeading: View {
    let title: String
    var subtitle: String?
    var size: CGFloat = 18

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .displayFont(size)
                .foregroundStyle(SlopTheme.ink)
            if let subtitle {
                Text(subtitle)
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Pills & badges

/// `rounded-md px-1.5 py-0.5 text-[10px] font-bold` in a Tailwind hue.
struct Pill: View {
    let text: String
    var hue: Hue = .stone
    var systemImage: String?
    var strong = false

    var body: some View {
        HStack(spacing: 3) {
            if let systemImage {
                Image(systemName: systemImage).imageScale(.small)
            }
            if !text.isEmpty { Text(text) }
        }
        .bodyFont(10, weight: .bold)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .foregroundStyle(hue.text)
        .background(strong ? hue.pillBackground : hue.softBackground, in: .rect(cornerRadius: 6))
    }
}

// MARK: - Progress

/// `.slop-progress`: a rounded track with an accent fill.
struct SlopProgressBar: View {
    let fraction: Double
    var fill: Color?
    var height: CGFloat = 8
    @Environment(\.slop) private var theme

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(SlopTheme.track)
                Capsule()
                    .fill(fill ?? theme.accentSolid)
                    .frame(width: proxy.size.width * min(max(fraction, 0), 1))
            }
        }
        .frame(height: height)
        .accessibilityElement()
        .accessibilityValue(Text(fraction, format: .percent.precision(.fractionLength(0))))
    }
}

// MARK: - Stat strip

struct StatStripItem: Identifiable {
    let label: String
    let value: String
    var footnote: String?
    var id: String { label }
}

/// The 4-column `Distance / Avg Pace / Elevation / Avg HR` strip.
struct StatStrip: View {
    let items: [StatStripItem]

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            ForEach(items) { item in
                VStack(alignment: .leading, spacing: 2) {
                    Text(item.label)
                        .bodyFont(11, weight: .medium)
                        .foregroundStyle(SlopTheme.muted)
                    Text(item.value)
                        .monoFont(12)
                        .foregroundStyle(SlopTheme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    if let footnote = item.footnote {
                        Text(footnote)
                            .bodyFont(11)
                            .foregroundStyle(SlopTheme.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }
}

// MARK: - Buttons

extension View {
    /// Highlights a button under an iPad's pointer.
    func pointerHighlight(cornerRadius: CGFloat) -> some View {
        contentShape(.hoverEffect, .rect(cornerRadius: cornerRadius))
            .hoverEffect(.highlight)
    }
}

/// `.slop-btn rounded-xl border px-3 py-1.5 text-xs font-bold`.
struct OutlineButtonStyle: ButtonStyle {
    var compact = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.slop) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .bodyFont(compact ? 11 : 12, weight: .bold)
            .foregroundStyle(isEnabled ? SlopTheme.body : SlopTheme.muted)
            .padding(.horizontal, 12)
            .frame(minHeight: compact ? 32 : 44)
            .background(configuration.isPressed ? theme.panel : .clear, in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.borderStrong))
            .contentShape(.rect(cornerRadius: 12))
            .pointerHighlight(cornerRadius: 12)
            .opacity(isEnabled ? 1 : 0.55)
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// `bg-slop-accent text-white rounded-xl font-bold`: the filled primary button.
struct AccentButtonStyle: ButtonStyle {
    var fill: Color?
    var foreground = Color.white
    var fullWidth = true
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.slop) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .bodyFont(14, weight: .bold)
            .foregroundStyle(foreground)
            .padding(.horizontal, 16)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 44)
            .background(fill ?? theme.accentSolid, in: .rect(cornerRadius: 12))
            .contentShape(.rect(cornerRadius: 12))
            .pointerHighlight(cornerRadius: 12)
            .opacity(isEnabled ? (configuration.isPressed ? 0.85 : 1) : 0.5)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// A borderless text button (`text-[11px] font-bold text-stone-600 hover:bg-slop-panel`).
struct GhostButtonStyle: ButtonStyle {
    var color: Color = SlopTheme.secondary
    var minHeight: CGFloat = 36
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.slop) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .bodyFont(12, weight: .bold)
            .foregroundStyle(color)
            .padding(.horizontal, 10)
            .frame(minHeight: minHeight)
            .background(configuration.isPressed ? theme.panel : .clear, in: .rect(cornerRadius: 8))
            .contentShape(.rect)
            .pointerHighlight(cornerRadius: 8)
            .opacity(isEnabled ? 1 : 0.5)
    }
}

// MARK: - Inputs

/// `.slop-input`: panel fill, 1pt input border, accent ring when focused.
struct SlopFieldModifier: ViewModifier {
    var focused = false
    var minHeight: CGFloat = 44
    @Environment(\.slop) private var theme

    func body(content: Content) -> some View {
        content
            .bodyFont(16)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(minHeight: minHeight, alignment: .leading)
            .background(focused ? theme.ground : theme.panel, in: .rect(cornerRadius: 12))
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .strokeBorder(focused ? theme.accent : SlopTheme.inputBorder, lineWidth: 1)
            )
    }
}

extension View {
    func slopField(focused: Bool = false, minHeight: CGFloat = 44) -> some View {
        modifier(SlopFieldModifier(focused: focused, minHeight: minHeight))
    }
}

/// A labelled form field: `text-xs font-bold` label above the input.
struct FieldLabel<Content: View>: View {
    let label: String
    @ViewBuilder var content: Content

    init(_ label: String, @ViewBuilder content: () -> Content) {
        self.label = label
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label)
                .bodyFont(13, weight: .bold)
                .foregroundStyle(SlopTheme.ink)
            content
        }
    }
}

// MARK: - States

/// The web's empty states: the mascot on a highlight tile, a display title and a line of help.
struct MascotEmptyState<Actions: View>: View {
    let title: String
    var message: String?
    @ViewBuilder var actions: Actions

    init(_ title: String, message: String? = nil, @ViewBuilder actions: () -> Actions = { EmptyView() }) {
        self.title = title
        self.message = message
        self.actions = actions()
    }

    var body: some View {
        VStack(spacing: 12) {
            MascotTile(size: 80)
                .padding(.bottom, 8)
            Text(title)
                .displayFont(20)
                .multilineTextAlignment(.center)
            if let message {
                Text(message)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.muted)
                    .multilineTextAlignment(.center)
            }
            actions
                .padding(.top, 6)
        }
        .frame(maxWidth: 420)
        .padding(.horizontal, 24)
        .padding(.vertical, 48)
        .frame(maxWidth: .infinity)
    }
}

/// The theme's mascot on its highlight-colored rounded tile.
struct MascotTile: View {
    var size: CGFloat = 36
    @Environment(\.slop) private var theme

    var body: some View {
        Image(theme.mascot)
            .resizable()
            .scaledToFit()
            .frame(width: size, height: size)
            .background(theme.highlight)
            .clipShape(.rect(cornerRadius: size * 0.24, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// A full-screen "busy" state for first loads.
struct LoadingView: View {
    let title: LocalizedStringKey
    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 8) {
            ProgressView().tint(theme.accent)
            Text(title)
                .bodyFont(14, weight: .semibold)
                .foregroundStyle(SlopTheme.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Shown while the server's AI coach is generating or amending a plan.
struct GenerationBanner: View {
    let job: ActiveGenerationJob
    @Environment(\.slop) private var theme

    private var text: LocalizedStringKey {
        switch job.kind {
        case "weekly_review": "Your coach is writing this week's review…"
        case "amendment", "auto_amendment": "Your coach is updating your plan…"
        default: "Your coach is assessing your training…"
        }
    }

    var body: some View {
        HStack(spacing: 10) {
            ProgressView().tint(theme.accent)
            Text(text)
                .bodyFont(13, weight: .semibold)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(theme.highlightSoft, in: .rect(cornerRadius: 12))
        .overlay(alignment: .leading) {
            UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 12)
                .fill(theme.accent)
                .frame(width: 3)
        }
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Hue.amber.solid.opacity(0.35)))
    }
}

/// Why the coach couldn't update the plan, until dismissed or a later update works.
struct AmendmentErrorBanner: View {
    let message: String
    let onDismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(Hue.rose.strongText)
                .accessibilityHidden(true)
            Text("Your coach couldn't update your plan: \(message)")
                .bodyFont(13, weight: .semibold)
                .foregroundStyle(Hue.rose.strongText)
            Spacer(minLength: 0)
            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(SlopTheme.muted)
                    .frame(width: 32, height: 32)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .padding(-8)
            .accessibilityLabel("Dismiss")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Hue.rose.solid.opacity(0.35)))
    }
}

/// Starts the coach on the server: the Initial Assessment and first plan when there's no plan yet,
/// otherwise the weekly review and next week's plan. Shows progress while it runs and the reason
/// when it fails.
struct RunReviewButton: View {
    var title: LocalizedStringKey = "Run Initial Assessment & First Plan"
    var systemImage = "sparkles"
    var fullWidth = true
    @Environment(AppSession.self) private var session

    var body: some View {
        let isRunning = session.isGenerating
        VStack(alignment: fullWidth ? .leading : .center, spacing: 8) {
            Button {
                Task { await session.runReview() }
            } label: {
                HStack(spacing: 8) {
                    if isRunning {
                        ProgressView().tint(.white)
                    } else {
                        Image(systemName: systemImage)
                    }
                    Text(isRunning ? "Generating…" : title)
                }
            }
            .buttonStyle(AccentButtonStyle(fullWidth: fullWidth))
            .disabled(isRunning)

            if let message = session.reviewError, !isRunning {
                Label(message, systemImage: "exclamationmark.triangle.fill")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.rose.strongText)
                    .multilineTextAlignment(fullWidth ? .leading : .center)
            }
        }
    }
}

/// A left-ruled callout (`border-l-2 pl-3.5`), used for notes, strength and corrections.
struct RuledCallout<Content: View>: View {
    let color: Color
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            Rectangle().fill(color).frame(width: 2)
            VStack(alignment: .leading, spacing: 6) { content }
                .padding(.leading, 14)
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
