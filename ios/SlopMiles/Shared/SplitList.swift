import SwiftUI

extension EnvironmentValues {
    /// The page has room to show a list's open item beside it rather than below its row.
    @Entry var isSplit = false
}

extension View {
    /// Keeps `isSplit` in step with this view's own width, so a page in a narrow iPad window lays
    /// out like a phone. Larger text needs more width.
    func measuresSplit(_ isSplit: Binding<Bool>) -> some View {
        modifier(SplitMeasure(isSplit: isSplit))
    }

    /// The margins of a full-width page, such as one that holds a `SplitList`.
    func splitPageMargins(isSplit: Bool) -> some View {
        padding(.horizontal, isSplit ? 32 : 16)
            .padding(.top, 20)
            .padding(.bottom, 32)
            .frame(maxWidth: 1180)
            .frame(maxWidth: .infinity)
    }

    /// Keeps running text and forms to a comfortable width in a wide window. `alignment` places
    /// the column in the space left over.
    func readableWidth(_ width: CGFloat = 720, alignment: Alignment = .leading) -> some View {
        frame(maxWidth: width, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: alignment)
    }
}

/// Views side by side where there is room (`isSplit`), and stacked otherwise. Both are one layout of
/// the same views, so a field keeps its focus and text through a change of width.
struct SplitRow<Content: View>: View {
    var spacing: CGFloat = 12
    var stackedSpacing: CGFloat = 16
    @ViewBuilder let content: Content

    @Environment(\.isSplit) private var isSplit
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = isSplit && !typeSize.isAccessibilitySize
            ? AnyLayout(HStackLayout(alignment: .top, spacing: spacing))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: stackedSpacing))
        layout { content }
    }
}

extension View {
    /// Starts a page without a navigation bar below an iPad window's close and resize controls,
    /// which float over its top corner once the window is too narrow for the tab bar up there.
    func clearsWindowControls() -> some View { modifier(WindowControlsInset()) }
}

private struct WindowControlsInset: ViewModifier {
    @State private var inset: CGFloat = 0

    func body(content: Content) -> some View {
        content
            .safeAreaPadding(.top, inset)
            .onGeometryChange(for: CGFloat.self) {
                // Pages start with at least this much space of their own.
                max(0, $0.containerCornerInsets.topLeading.height - $0.safeAreaInsets.top - 12)
            } action: { inset = $0 }
    }
}

private struct SplitMeasure: ViewModifier {
    @Binding var isSplit: Bool
    @ScaledMetric(relativeTo: .body) private var minWidth: CGFloat = 700

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: Bool.self) { [minWidth] in $0.size.width >= minWidth } action: { isSplit = $0 }
            .environment(\.isSplit, isSplit)
    }
}

/// A list with one item open (`SplitList.tsx`). With room (`isSplit`), the open item sits beside the
/// list, which stays in view while a long item scrolls. Otherwise the item opens below its row.
/// Both are one layout of the same views, so a note being written survives a change of width.
struct SplitList<Item: Identifiable, Row: View, Detail: View>: View where Item.ID == String {
    let items: [Item]
    /// The open item, or nil when every row is closed.
    let openID: String?
    let reveal: AccordionReveal
    @Binding var position: ScrollPosition
    /// Renders one button, styled with `SplitRowButtonStyle`.
    @ViewBuilder let row: (Item, Bool) -> Row
    @ViewBuilder let detail: (Item) -> Detail

    @Environment(\.isSplit) private var isSplit

    var body: some View {
        let isSplit = isSplit, count = items.count
        SplitListLayout(isSplit: isSplit) {
            ForEach(items) { item in
                let isOpen = item.id == openID
                row(item, isOpen)
                    .overlay(alignment: .top) {
                        if !isSplit, item.id != items.first?.id { Hairline() }
                    }
                    .visualEffect { content, proxy in
                        content.offset(y: isSplit ? splitListPinOffset(proxy, rows: count) : 0)
                    }
                    .accordionRow(item.id, reveal: reveal)
                    .id(item.id)
                    // Rows slide over an opening or closing item rather than under it.
                    .zIndex(1)

                if isOpen {
                    detail(item)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, isSplit ? 6 : 4)
                        .padding(.bottom, isSplit ? 0 : 24)
                        .accordionDetail(item.id, reveal: reveal, position: $position)
                        .layoutValue(key: SplitListRoleKey.self, value: .detail)
                        .transition(.asymmetric(
                            insertion: .opacity,
                            removal: .opacity.animation(.easeOut(duration: 0.12))
                        ))
                }
            }
            Hairline(vertical: true)
                .opacity(isSplit ? 1 : 0)
                .accessibilityHidden(true)
                .layoutValue(key: SplitListRoleKey.self, value: .divider)
        }
        .coordinateSpace(.named(splitListSpace))
    }
}

private nonisolated let splitListSpace = "split-list"

/// How far a row moves down to keep the list in view while the open item scrolls: never past the
/// item's end, and not at all when the list is taller than the screen. Every row has the same height.
private nonisolated func splitListPinOffset(_ proxy: GeometryProxy, rows: Int) -> CGFloat {
    let margin: CGFloat = 12
    guard let list = proxy.bounds(of: .named(splitListSpace)),
          let visible = proxy.bounds(of: .scrollView(axis: .vertical)) else { return 0 }
    let rowsHeight = proxy.size.height * CGFloat(rows)
    guard rowsHeight + margin * 2 <= visible.height else { return 0 }
    return min(max(0, visible.minY + margin - list.minY), max(0, list.height - rowsHeight))
}

private nonisolated enum SplitListRole {
    case row, detail, divider
}

private nonisolated struct SplitListRoleKey: LayoutValueKey {
    static let defaultValue = SplitListRole.row
}

private nonisolated struct SplitListLayout: Layout {
    let isSplit: Bool

    /// A selected row's fill reaches this far past the text it lines up with above the list.
    private static let bleed: CGFloat = 12
    private static let gapBeforeDivider: CGFloat = 20
    private static let gapAfterDivider: CGFloat = 32

    private func listWidth(in width: CGFloat) -> CGFloat {
        max(300, width * 0.4) - Self.gapBeforeDivider
    }

    private func detailWidth(in width: CGFloat) -> CGFloat {
        max(0, width - listWidth(in: width) - Self.gapBeforeDivider - Self.gapAfterDivider)
    }

    private func height(of view: LayoutSubview, width: CGFloat) -> CGFloat {
        view.sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    }

    private func views(_ role: SplitListRole, in subviews: Subviews) -> [LayoutSubview] {
        subviews.filter { $0[SplitListRoleKey.self] == role }
    }

    /// The tallest row, which every row matches beside the item.
    private func rowHeight(_ rows: [LayoutSubview], width: CGFloat) -> CGFloat {
        rows.map { height(of: $0, width: listWidth(in: width) + Self.bleed) }.max() ?? 0
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.replacingUnspecifiedDimensions(by: CGSize(width: 320, height: 0)).width
        guard width.isFinite else { return CGSize(width: 320, height: 0) }
        let rows = views(.row, in: subviews), details = views(.detail, in: subviews)
        guard isSplit else {
            return CGSize(width: width, height: (rows + details).reduce(0) { $0 + height(of: $1, width: width) })
        }
        let list = rowHeight(rows, width: width) * CGFloat(rows.count)
        let detail = details.map { height(of: $0, width: detailWidth(in: width)) }.max() ?? 0
        return CGSize(width: width, height: max(list, detail))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let width = bounds.width
        let list = listWidth(in: width)
        let rowHeight = isSplit ? rowHeight(views(.row, in: subviews), width: width) : 0
        var y = bounds.minY
        for view in subviews {
            switch (view[SplitListRoleKey.self], isSplit) {
            case (.divider, _):
                view.place(
                    at: CGPoint(x: bounds.minX + list + Self.gapBeforeDivider, y: bounds.minY),
                    proposal: ProposedViewSize(width: 1, height: isSplit ? bounds.height : 0)
                )
            case (.row, true):
                view.place(
                    at: CGPoint(x: bounds.minX - Self.bleed, y: y),
                    proposal: ProposedViewSize(width: list + Self.bleed, height: rowHeight)
                )
                y += rowHeight
            case (.detail, true):
                view.place(
                    at: CGPoint(x: bounds.maxX - detailWidth(in: width), y: bounds.minY),
                    proposal: ProposedViewSize(width: detailWidth(in: width), height: nil)
                )
            case (_, false):
                view.place(at: CGPoint(x: bounds.minX, y: y), proposal: ProposedViewSize(width: width, height: nil))
                y += height(of: view, width: width)
            }
        }
    }
}

/// The button that fills a row of a `SplitList`.
struct SplitRowButtonStyle: ButtonStyle {
    let isSelected: Bool
    @Environment(\.isSplit) private var isSplit
    @Environment(\.slop) private var theme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, isSplit ? 12 : 0)
            .padding(.vertical, isSplit ? 10 : 12)
            .frame(maxHeight: isSplit ? .infinity : nil)
            .background(fill(isPressed: configuration.isPressed), in: .rect(cornerRadius: isSplit ? 10 : 0))
            .pointerHighlight(cornerRadius: 10)
            .padding(.vertical, isSplit ? 2 : 0)
            .contentShape(.rect)
    }

    private func fill(isPressed: Bool) -> Color {
        if isSplit, isSelected { return theme.softTint }
        return isPressed ? theme.panel : theme.ground
    }
}

/// One line of a row: what it is, then its amount at the far edge. At accessibility text sizes the
/// amount moves below, where neither has to be cut short.
struct SplitRowLine<Leading: View, Trailing: View>: View {
    @ViewBuilder let leading: Leading
    @ViewBuilder let trailing: Trailing

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 12))
        layout {
            leading
                .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                .frame(maxWidth: .infinity, alignment: .leading)
            trailing
                .lineLimit(1)
        }
    }
}

/// Marks a row whose details open below it.
struct RowChevron: View {
    let isOpen: Bool
    @Environment(\.slop) private var theme

    var body: some View {
        Image(systemName: "chevron.down")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(isOpen ? theme.accent : SlopTheme.faint)
            .rotationEffect(.degrees(isOpen ? 180 : 0))
            .accessibilityHidden(true)
    }
}

/// Names the open item when it sits beside its list, with buttons to the one before and after.
/// Below a row, the row does that.
struct SplitDetailHeader: View {
    let caption: Text
    let title: String
    let previousLabel: LocalizedStringKey
    let nextLabel: LocalizedStringKey
    /// Nil at either end of the list.
    let onPrevious: (() -> Void)?
    let onNext: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                caption
                    .bodyFont(14, weight: .semibold)
                    .foregroundStyle(SlopTheme.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                StepButton(symbol: "chevron.left", label: previousLabel, action: onPrevious)
                StepButton(symbol: "chevron.right", label: nextLabel, action: onNext)
                    .padding(.trailing, -14)
            }
            Text(title)
                .displayFont(28)
                .foregroundStyle(SlopTheme.ink)
                .accessibilityAddTraits(.isHeader)
        }
    }
}
