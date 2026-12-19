import SwiftUI

/// Shared behaviour for the expandable rows on the Training and Roadmap screens: one animation,
/// and a scroll that brings a row the user just opened into view once its new height is laid out.
///
/// A plain class kept in `@State`, not `@Observable`: the scroll geometry changes on every frame
/// of a scroll and must not re-render the screen.
@MainActor
final class AccordionReveal {
    static let animation = Animation.snappy(duration: 0.3)
    /// The coordinate space of the scroll view's content, where rows report their frames.
    nonisolated static let space = "accordion-scroll-content"
    /// Room left between an opened row and the tab bar when scrolling down to it.
    private static let bottomMargin: CGFloat = 16

    /// The row the user just opened, until its expanded frame is known.
    private var pending: String?
    private var geometry: ScrollGeometry?

    /// Opens or closes a row with the accordion animation, and asks for the opened row to be
    /// scrolled into view.
    func toggle(_ id: String, in expanded: Binding<String?>) {
        let opening = expanded.wrappedValue != id
        pending = opening ? id : nil
        withAnimation(Self.animation) { expanded.wrappedValue = opening ? id : nil }
    }

    /// Called with a row's frame each time its layout changes. Scrolls only for the pending row,
    /// and only as far as needed: up to its top when that is hidden or the row is taller than the
    /// screen, otherwise down until its bottom clears the tab bar.
    ///
    /// Scrolls by offset rather than `ScrollViewProxy.scrollTo(_:anchor:)`, whose anchors line
    /// up with the scroll view's edges, which sit behind the status bar and the floating tab bar.
    fileprivate func rowDidLayout(_ frame: CGRect, id: String, position: Binding<ScrollPosition>) {
        guard pending == id else { return }
        pending = nil
        guard let geometry else { return }
        // The offset is already inset-adjusted and the container excludes the bars' insets, so
        // this is the part of the content not hidden under the status bar or tab bar.
        let top = geometry.contentOffset.y
        let height = geometry.containerSize.height
        let target: CGFloat
        if frame.minY < top || frame.height + Self.bottomMargin > height {
            target = frame.minY
        } else if frame.maxY + Self.bottomMargin > top + height {
            target = frame.maxY + Self.bottomMargin - height
        } else {
            return
        }
        // A scroll requested while the layout pass is still running is dropped, so wait a turn.
        Task { @MainActor in
            withAnimation(Self.animation) { position.wrappedValue.scrollTo(y: max(0, target)) }
        }
    }

    fileprivate func update(_ geometry: ScrollGeometry) {
        self.geometry = geometry
    }
}

extension View {
    /// Tags an accordion row so it can be scrolled into view once `reveal` asks for it.
    func accordionRow(_ id: String, reveal: AccordionReveal, position: Binding<ScrollPosition>) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .named(AccordionReveal.space)) } action: { frame in
            reveal.rowDidLayout(frame, id: id, position: position)
        }
    }

    /// Marks the scroll view's content (apply after its padding) as the space rows measure in.
    func accordionContent() -> some View {
        coordinateSpace(.named(AccordionReveal.space))
    }

    /// Lets `reveal` follow and move the scroll view.
    func accordionScrollView(_ reveal: AccordionReveal, position: Binding<ScrollPosition>) -> some View {
        scrollPosition(position)
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { _, geometry in
                reveal.update(geometry)
            }
    }
}
