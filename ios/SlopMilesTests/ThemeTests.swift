import SwiftUI
import Testing
import UIKit
@testable import SlopMiles

@Suite("Theme")
struct ThemeTests {
    /// SwiftUI resolves dynamic colors on its async render thread. The light/dark provider
    /// must not be main-actor isolated, or Swift's runtime isolation check traps there.
    @Test func dynamicColorsResolveOffTheMainThread() async {
        let color = UIColor(Color(light: 0x112233, dark: 0xAABBCC))
        let components: [CGFloat] = await Task.detached {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            color.resolvedColor(with: UITraitCollection(userInterfaceStyle: .dark)).getRed(&r, green: &g, blue: &b, alpha: &a)
            return [r, g, b]
        }.value
        #expect(components.map { Int(($0 * 255).rounded()) } == [0xAA, 0xBB, 0xCC])
    }
}
