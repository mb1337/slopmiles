import SwiftUI
import WidgetKit

// MARK: - Colors

extension Color {
    init(light: UInt32, dark: UInt32, lightAlpha: Double = 1, darkAlpha: Double = 1) {
        self.init(uiColor: UIColor { @Sendable traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark, alpha: darkAlpha)
                : UIColor(hex: light, alpha: lightAlpha)
        })
    }
}

extension UIColor {
    nonisolated convenience init(hex: UInt32, alpha: Double = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

/// The app's theme-independent tokens (`SlopTheme` in the app's Shared/Theme.swift).
enum WidgetTokens {
    static let ink = Color(light: 0x1F1D1A, dark: 0xF4F1EA)
    static let muted = Color(light: 0x78716C, dark: 0xA8A29E)
    static let track = Color(light: 0xE6E1D6, dark: 0x2D2924)
    static let fallbackAccent = Color(light: 0x047857, dark: 0x34D399)
}

extension WidgetThemed {
    var accent: Color { Color(light: accentLight, dark: accentDark) }
    var background: Color { Color(light: backgroundLight, dark: backgroundDark) }
}

// MARK: - Pieces

extension WidgetFamily {
    var isAccessory: Bool {
        switch self {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: true
        default: false
        }
    }
}

struct Eyebrow: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text.uppercased())
            .font(.system(size: 10, weight: .bold))
            .tracking(0.8)
            .foregroundStyle(WidgetTokens.muted)
            .lineLimit(1)
    }
}

struct SignedOutView: View {
    let family: WidgetFamily
    let prompt: LocalizedStringKey

    var body: some View {
        switch family {
        case .accessoryInline:
            Text("Open SlopMiles")
        case .accessoryCircular:
            Image(systemName: "figure.run")
                .font(.title2)
        default:
            VStack(alignment: .leading, spacing: 4) {
                Image(systemName: "figure.run")
                    .font(.title3)
                    .foregroundStyle(.tint)
                Spacer(minLength: 0)
                Text(prompt)
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(family.isAccessory ? Color.primary : WidgetTokens.ink)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}
