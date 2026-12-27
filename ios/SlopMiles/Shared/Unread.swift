import SwiftUI

/// Marks something the coach wrote that hasn't been seen.
struct UnreadDot: View {
    var label: LocalizedStringKey = "New"

    @Environment(\.slop) private var theme

    var body: some View {
        Circle()
            .fill(theme.accent)
            .frame(width: 9, height: 9)
            .accessibilityLabel(label)
    }
}

extension View {
    /// Calls `markRead` once this is properly on screen in its scroll view while unread. Give the
    /// view an `id` for what it shows, so having seen one review doesn't carry over to the next.
    func marksRead(isUnread: Bool, markRead: @escaping () -> Void) -> some View {
        modifier(MarksRead(isUnread: isUnread, markRead: markRead))
    }
}

private struct MarksRead: ViewModifier {
    let isUnread: Bool
    let markRead: () -> Void

    @Environment(\.scenePhase) private var scenePhase
    @State private var isInView = false
    /// False while another tab is selected.
    @State private var hasAppeared = false

    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: Bool.self) { proxy in
                guard let visible = proxy.bounds(of: .scrollView) else { return false }
                // More than a sliver above the bottom edge, which the tab bar covers.
                return visible.maxY > 160 && visible.minY < proxy.size.height
            } action: { isInView = $0 }
            .onAppear { hasAppeared = true }
            .onDisappear { hasAppeared = false }
            .onChange(of: isUnread && isInView && hasAppeared && scenePhase == .active, initial: true) { _, seen in
                if seen { markRead() }
            }
    }
}
