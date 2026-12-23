import SwiftUI

// Swipe actions on rows in a plain `ScrollView`. Before iOS 27 only a `List` has them, so rows show
// buttons there instead.

/// A swipe action with a white icon and its title below in the text color. Outside a `List`, both
/// would otherwise take the page's text color.
struct SwipeActionButton: View {
    let title: LocalizedStringKey
    let systemImage: String
    let action: () -> Void

    init(_ title: LocalizedStringKey, systemImage: String, action: @escaping () -> Void) {
        self.title = title
        self.systemImage = systemImage
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Label { Text(title).foregroundStyle(SlopTheme.ink) } icon: { Image(systemName: systemImage) }
        }
        .foregroundStyle(.white)
    }
}

extension View {
    /// Lets rows in this scroll view have swipe actions, where the system supports it.
    @ViewBuilder
    func swipeableRows() -> some View {
        if #available(iOS 27, *) {
            swipeActionsContainer()
        } else {
            self
        }
    }
}
