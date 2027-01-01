import SwiftUI

/// One number over its label.
struct Figure: Identifiable {
    let label: String
    let value: Text
    /// Grid columns it takes on a phone.
    let span: Int

    var id: String { label }

    /// `quiet` is a softer ending to the value, such as " / 333 min" after "103".
    init(_ label: String, _ value: String, quiet: String = "", span: Int = 1) {
        self.label = label
        self.value = Text("\(Text(value))\(Text(quiet).fontWeight(.semibold).foregroundStyle(SlopTheme.muted))")
        self.span = span
    }
}

/// A row of numbers, each over its label, set straight on the page (`Figures.tsx`): in columns on a
/// phone, and in one line that wraps where there is room.
struct Figures: View {
    let items: [Figure]
    var columns = 2

    @Environment(\.isSplit) private var isSplit
    @Environment(\.dynamicTypeSize) private var typeSize

    private struct GridLine: Identifiable {
        var items: [Figure]
        var used: Int { items.reduce(0) { $0 + $1.span } }
        var id: String { items.first?.id ?? "" }
    }

    /// The items in the order given, starting a new line when the next one doesn't fit.
    private var lines: [GridLine] {
        items.reduce(into: []) { lines, item in
            if let last = lines.last, last.used + item.span <= columns {
                lines[lines.count - 1].items.append(item)
            } else {
                lines.append(GridLine(items: [item]))
            }
        }
    }

    var body: some View {
        if isSplit || typeSize.isAccessibilitySize {
            FlowLayout(spacing: 28, lineSpacing: 12) {
                ForEach(items) { cell($0, size: 16) }
            }
        } else {
            Grid(alignment: .topLeading, horizontalSpacing: 12, verticalSpacing: 12) {
                ForEach(lines) { line in
                    GridRow {
                        ForEach(line.items) { item in
                            cell(item, size: columns > 2 ? 14 : 15)
                                .lineLimit(columns > 2 ? 1 : nil)
                                .minimumScaleFactor(0.75)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .gridCellColumns(item.span)
                        }
                        // Keeps the columns the same width when a line isn't full.
                        ForEach(line.used..<max(columns, line.used), id: \.self) { _ in
                            Color.clear.frame(maxWidth: .infinity, maxHeight: 0)
                        }
                    }
                }
            }
        }
    }

    private func cell(_ item: Figure, size: CGFloat) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            item.value
                .monoFont(size)
                .foregroundStyle(SlopTheme.ink)
            Text(item.label)
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Pale for what was planned, solid for what was done. Bars in one list share `scale`.
struct PlanBar: View {
    let planned: Double
    let done: Double
    /// The amount a full-width bar stands for.
    let scale: Double
    let color: Color

    var body: some View {
        if planned > 0 || done > 0 {
            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Capsule().fill(color.opacity(0.35)).frame(width: width(planned, in: proxy.size.width))
                    Capsule().fill(color).frame(width: width(done, in: proxy.size.width))
                }
            }
            .frame(height: 6)
            .accessibilityHidden(true)
        }
    }

    private func width(_ amount: Double, in total: CGFloat) -> CGFloat {
        total * min(1, max(0, amount / max(scale, 1)))
    }
}

/// The dates a page shows, as its title: `‹ › Dec 21 – Dec 27 ⌄  Current`. The dates open a menu.
struct PeriodSelector<MenuContent: View>: View {
    let title: String
    var titleLines = 1
    let menuLabel: LocalizedStringKey
    let previousLabel: LocalizedStringKey
    let nextLabel: LocalizedStringKey
    /// Nil at either end.
    let onPrevious: (() -> Void)?
    let onNext: (() -> Void)?
    /// Nil when the current period is already shown.
    let onCurrent: (() -> Void)?
    /// Names something unread in one of the periods, and shows a dot for it.
    var unreadLabel: LocalizedStringKey?
    @ViewBuilder let menu: MenuContent

    @Environment(\.slop) private var theme

    var body: some View {
        HStack(spacing: 0) {
            StepButton(symbol: "chevron.left", label: previousLabel, action: onPrevious)
                .padding(.leading, -14)
            StepButton(symbol: "chevron.right", label: nextLabel, action: onNext)
            Menu {
                menu
            } label: {
                HStack(spacing: 6) {
                    Text(title)
                        .displayFont(20)
                        .foregroundStyle(SlopTheme.ink)
                        .lineLimit(titleLines)
                        .multilineTextAlignment(.leading)
                        .minimumScaleFactor(0.7)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(SlopTheme.muted)
                    if unreadLabel != nil { UnreadDot() }
                }
                .padding(.leading, 6)
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .accessibilityLabel(menuLabel)
            .accessibilityValue(unreadLabel ?? "", isEnabled: unreadLabel != nil)
            if let onCurrent {
                Button("Current", action: onCurrent)
                    .buttonStyle(GhostButtonStyle(color: theme.accent))
                    .padding(.leading, 4)
            }
        }
    }
}

/// A borderless chevron, dimmed when there is nothing further that way.
struct StepButton: View {
    let symbol: String
    let label: LocalizedStringKey
    let action: (() -> Void)?

    var body: some View {
        Button { action?() } label: {
            Image(systemName: symbol)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(SlopTheme.body)
                .frame(width: 44, height: 44)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(action == nil)
        .opacity(action == nil ? 0.3 : 1)
        .accessibilityLabel(label)
    }
}
