import SwiftUI

// MARK: - Dynamic colors

// `nonisolated`: with MainActor default isolation, the trait closure below would be main-actor
// isolated, but SwiftUI resolves dynamic colors on its async render thread, where Swift's runtime
// isolation check traps. Nothing here touches main-actor state.
nonisolated extension Color {
    /// A color that adapts to light/dark mode from two hex values (with optional alpha).
    init(light: UInt32, dark: UInt32, lightAlpha: Double = 1, darkAlpha: Double = 1) {
        self.init(uiColor: UIColor { @Sendable traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark, alpha: darkAlpha)
                : UIColor(hex: light, alpha: lightAlpha)
        })
    }

    init(hex: UInt32, alpha: Double = 1) {
        self.init(uiColor: UIColor(hex: hex, alpha: alpha))
    }
}

nonisolated extension UIColor {
    /// `#rrggbb` in sRGB; wider colors are clamped to it.
    var rgbHexString: String {
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0
        getRed(&red, green: &green, blue: &blue, alpha: nil)
        let bytes = [red, green, blue].map { Int((min(1, max(0, $0)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", bytes[0], bytes[1], bytes[2])
    }

    convenience init(hex: UInt32, alpha: Double = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

// MARK: - Theme tokens

/// The web app's design tokens (src/lib/themes.ts + src/index.css), resolved for one theme color.
/// Every color adapts to light/dark mode on its own.
struct SlopTheme: Equatable {
    let id: ThemeColorID

    let accent: Color
    let accentSolid: Color
    let accentSoft: Color
    let softTint: Color
    let highlight: Color
    let highlightSoft: Color
    let canvas: Color
    let surface: Color
    let surfaceSubtle: Color

    /// Page background: surface in light mode, canvas in dark mode.
    let ground: Color
    /// Panel background (`.slop-surface`, inputs): surfaceSubtle in light, surface in dark.
    let panel: Color

    // Shared, theme-independent tokens.
    static let ink = Color(light: 0x1F1D1A, dark: 0xF4F1EA)
    static let border = Color(light: 0x1F1D1A, dark: 0xFFFFFF, lightAlpha: 0.09, darkAlpha: 0.09)
    static let borderStrong = Color(light: 0x1F1D1A, dark: 0xFFFFFF, lightAlpha: 0.14, darkAlpha: 0.15)
    static let inputBorder = Color(light: 0x1F1D1A, dark: 0xF4F1EA, lightAlpha: 0.24, darkAlpha: 0.24)
    static let track = Color(light: 0xE6E1D6, dark: 0x2D2924)
    static let navStroke = Color(light: 0x57534E, dark: 0xA8A29E)
    static let navFill = Color(light: 0xF1EDE4, dark: 0x2B2723)
    static let navDot = Color(light: 0x78716C, dark: 0xA8A29E)

    /// Tailwind `text-stone-500 dark:text-stone-400`: labels and metadata.
    static let muted = Color(light: 0x78716C, dark: 0xA8A29E)
    /// `text-stone-600 dark:text-stone-400`: secondary controls.
    static let secondary = Color(light: 0x57534E, dark: 0xA8A29E)
    /// `text-stone-700 dark:text-stone-300`: body copy.
    static let body = Color(light: 0x44403C, dark: 0xD6D3D1)
    /// `text-stone-400 dark:text-stone-500`: chevrons, placeholders, separators.
    static let faint = Color(light: 0xA8A29E, dark: 0x78716C)
    /// `text-stone-300 dark:text-stone-600`: dot separators.
    static let separatorDot = Color(light: 0xD6D3D1, dark: 0x57534E)

    init(_ id: ThemeColorID) {
        self.id = id
        let p = Self.palette(id)
        accent = Color(light: p.light.accent, dark: p.dark.accent)
        accentSolid = Color(light: p.light.accentSolid, dark: p.dark.accentSolid)
        accentSoft = Color(light: p.light.accentSoft, dark: p.dark.accentSoft)
        softTint = Color(light: p.light.softTint, dark: p.dark.softTint)
        highlight = Color(light: p.light.highlight, dark: p.dark.highlight)
        highlightSoft = Color(light: p.light.highlightSoft, dark: p.dark.highlightSoft)
        canvas = Color(light: p.light.canvas, dark: p.dark.canvas)
        surface = Color(light: p.light.surface, dark: p.dark.surface)
        surfaceSubtle = Color(light: p.light.surfaceSubtle, dark: p.dark.surfaceSubtle)
        ground = Color(light: p.light.surface, dark: p.dark.canvas)
        panel = Color(light: p.light.surfaceSubtle, dark: p.dark.surface)
    }

    static func == (lhs: SlopTheme, rhs: SlopTheme) -> Bool { lhs.id == rhs.id }

    var mascot: ImageResource { id.mascot }

    /// Raw accent and surface hex values, for the widget snapshot and the watch app.
    static func widgetColors(_ id: ThemeColorID) -> (accentLight: UInt32, accentDark: UInt32, surfaceLight: UInt32, surfaceDark: UInt32) {
        let p = palette(id)
        return (p.light.accent, p.dark.accent, p.light.surface, p.dark.surface)
    }

    private struct Tokens {
        var accent, accentSolid, accentSoft, softTint, highlight, highlightSoft, canvas, surface, surfaceSubtle: UInt32
    }

    private static func palette(_ id: ThemeColorID) -> (light: Tokens, dark: Tokens) {
        switch id {
        case .tangerine:
            (Tokens(accent: 0xC93B04, accentSolid: 0xC93B04, accentSoft: 0xFFE8DC, softTint: 0xFFF1E8, highlight: 0xFFE082,
                    highlightSoft: 0xFFF6D6, canvas: 0xF5F2EB, surface: 0xFFFFFF, surfaceSubtle: 0xFAF7F0),
             Tokens(accent: 0xFF7842, accentSolid: 0xC93B04, accentSoft: 0x3B2117, softTint: 0x2B1B14, highlight: 0x4A3A16,
                    highlightSoft: 0x2B2313, canvas: 0x141210, surface: 0x1D1B18, surfaceSubtle: 0x26231F))
        case .cobalt:
            (Tokens(accent: 0x2563EB, accentSolid: 0x2563EB, accentSoft: 0xDBEAFE, softTint: 0xEBF2FF, highlight: 0xBFDBFE,
                    highlightSoft: 0xEFF6FF, canvas: 0xF1F5FA, surface: 0xFFFFFF, surfaceSubtle: 0xF6F9FD),
             Tokens(accent: 0x60A5FA, accentSolid: 0x2563EB, accentSoft: 0x1B2D4D, softTint: 0x17243D, highlight: 0x1E3A5F,
                    highlightSoft: 0x15243A, canvas: 0x10141B, surface: 0x171D27, surfaceSubtle: 0x1F2735))
        case .matcha:
            (Tokens(accent: 0x047857, accentSolid: 0x047857, accentSoft: 0xD1FAE5, softTint: 0xE7F9F0, highlight: 0xA7F3D0,
                    highlightSoft: 0xECFDF5, canvas: 0xF1F7F3, surface: 0xFFFFFF, surfaceSubtle: 0xF5FAF7),
             Tokens(accent: 0x34D399, accentSolid: 0x047857, accentSoft: 0x14362A, softTint: 0x132B22, highlight: 0x194434,
                    highlightSoft: 0x132E24, canvas: 0x101613, surface: 0x171F1B, surfaceSubtle: 0x1F2A25))
        case .berry:
            (Tokens(accent: 0xBE123C, accentSolid: 0xBE123C, accentSoft: 0xFCE7F3, softTint: 0xFFF0F5, highlight: 0xFBCFE8,
                    highlightSoft: 0xFDF2F8, canvas: 0xF9F2F5, surface: 0xFFFFFF, surfaceSubtle: 0xFCF6F8),
             Tokens(accent: 0xFB7185, accentSolid: 0xBE123C, accentSoft: 0x421925, softTint: 0x321720, highlight: 0x4F1F30,
                    highlightSoft: 0x311621, canvas: 0x171114, surface: 0x21191D, surfaceSubtle: 0x2B2026))
        case .grape:
            (Tokens(accent: 0x6D28D9, accentSolid: 0x6D28D9, accentSoft: 0xEDE9FE, softTint: 0xF2EEFF, highlight: 0xDDD6FE,
                    highlightSoft: 0xF5F3FF, canvas: 0xF5F3FA, surface: 0xFFFFFF, surfaceSubtle: 0xF8F6FC),
             Tokens(accent: 0xA78BFA, accentSolid: 0x6D28D9, accentSoft: 0x2E214F, softTint: 0x241B3D, highlight: 0x392A61,
                    highlightSoft: 0x241B3E, canvas: 0x13111A, surface: 0x1B1825, surfaceSubtle: 0x242032))
        case .slate:
            (Tokens(accent: 0x1E293B, accentSolid: 0x1E293B, accentSoft: 0xE2E8F0, softTint: 0xE8EDF3, highlight: 0xCBD5E1,
                    highlightSoft: 0xF1F5F9, canvas: 0xF2F4F7, surface: 0xFFFFFF, surfaceSubtle: 0xF7F9FB),
             Tokens(accent: 0x94A3B8, accentSolid: 0x334155, accentSoft: 0x252D38, softTint: 0x1F2630, highlight: 0x2D3644,
                    highlightSoft: 0x1F252F, canvas: 0x111317, surface: 0x191C22, surfaceSubtle: 0x22262E))
        }
    }
}

extension EnvironmentValues {
    /// The signed-in server's theme color, resolved into design tokens.
    @Entry var slop = SlopTheme(.standard)
}

@MainActor
extension ThemeColorID {
    var displayName: String {
        switch self {
        case .tangerine: "Tangerine"
        case .cobalt: "Track Blue"
        case .matcha: "Trail Mint"
        case .berry: "Berry Pop"
        case .grape: "Ultraviolet"
        case .slate: "Carbon"
        }
    }

    var accent: Color { SlopTheme(self).accent }

    var mascot: ImageResource {
        switch self {
        case .tangerine: .mascotTangerine
        case .cobalt: .mascotCobalt
        case .matcha: .mascotMatcha
        case .berry: .mascotBerry
        case .grape: .mascotGrape
        case .slate: .mascotSlate
        }
    }

    /// The app icon set for this color. Nil is the main one, `AppIcon`, which is in the standard color.
    var appIconName: String? { self == .standard ? nil : "AppIcon-\(rawValue)" }

    /// Puts this color's icon on the Home Screen. iOS tells the user when it changes. If it can't
    /// change now, the next time the app comes to the front tries again.
    func useAppIcon() async {
        // Alternate-icon XPC deadlocks LaunchServices on headless simulator test hosts.
        guard ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil else { return }
        let app = UIApplication.shared
        guard app.supportsAlternateIcons, app.alternateIconName != appIconName else { return }
        try? await app.setAlternateIconName(appIconName)
    }
}

// MARK: - Tailwind-style tinted badges

/// A Tailwind hue used for type/phase badges: `bg-X-50 dark:bg-X-500/15`, `text-X-800 dark:text-X-300`.
struct Hue: Equatable, Sendable {
    let c50: UInt32, c100: UInt32, c300: UInt32, c400: UInt32, c500: UInt32, c600: UInt32, c700: UInt32, c800: UInt32, c900: UInt32

    static let emerald = Hue(c50: 0xECFDF5, c100: 0xD1FAE5, c300: 0x6EE7B7, c400: 0x34D399, c500: 0x10B981, c600: 0x059669, c700: 0x047857, c800: 0x065F46, c900: 0x064E3B)
    static let teal = Hue(c50: 0xF0FDFA, c100: 0xCCFBF1, c300: 0x5EEAD4, c400: 0x2DD4BF, c500: 0x14B8A6, c600: 0x0D9488, c700: 0x0F766E, c800: 0x115E59, c900: 0x134E4A)
    static let amber = Hue(c50: 0xFFFBEB, c100: 0xFEF3C7, c300: 0xFCD34D, c400: 0xFBBF24, c500: 0xF59E0B, c600: 0xD97706, c700: 0xB45309, c800: 0x92400E, c900: 0x78350F)
    static let rose = Hue(c50: 0xFFF1F2, c100: 0xFFE4E6, c300: 0xFDA4AF, c400: 0xFB7185, c500: 0xF43F5E, c600: 0xE11D48, c700: 0xBE123C, c800: 0x9F1239, c900: 0x881337)
    static let orange = Hue(c50: 0xFFF7ED, c100: 0xFFEDD5, c300: 0xFDBA74, c400: 0xFB923C, c500: 0xF97316, c600: 0xEA580C, c700: 0xC2410C, c800: 0x9A3412, c900: 0x7C2D12)
    static let sky = Hue(c50: 0xF0F9FF, c100: 0xE0F2FE, c300: 0x7DD3FC, c400: 0x38BDF8, c500: 0x0EA5E9, c600: 0x0284C7, c700: 0x0369A1, c800: 0x075985, c900: 0x0C4A6E)
    static let fuchsia = Hue(c50: 0xFDF4FF, c100: 0xFAE8FF, c300: 0xF0ABFC, c400: 0xE879F9, c500: 0xD946EF, c600: 0xC026D3, c700: 0xA21CAF, c800: 0x86198F, c900: 0x701A75)
    static let violet = Hue(c50: 0xF5F3FF, c100: 0xEDE9FE, c300: 0xC4B5FD, c400: 0xA78BFA, c500: 0x8B5CF6, c600: 0x7C3AED, c700: 0x6D28D9, c800: 0x5B21B6, c900: 0x4C1D95)
    static let cyan = Hue(c50: 0xECFEFF, c100: 0xCFFAFE, c300: 0x67E8F9, c400: 0x22D3EE, c500: 0x06B6D4, c600: 0x0891B2, c700: 0x0E7490, c800: 0x155E75, c900: 0x164E63)
    static let stone = Hue(c50: 0xFAFAF9, c100: 0xF5F5F4, c300: 0xD6D3D1, c400: 0xA8A29E, c500: 0x78716C, c600: 0x57534E, c700: 0x44403C, c800: 0x292524, c900: 0x1C1917)

    /// `bg-X-50 dark:bg-X-500/15` — the soft badge fill.
    var softBackground: Color {
        self == .stone ? Color(light: c100, dark: 0xFFFFFF, darkAlpha: 0.08) : Color(light: c50, dark: c500, darkAlpha: 0.15)
    }
    /// `bg-X-100 dark:bg-X-500/20` — a slightly stronger pill fill.
    var pillBackground: Color { Color(light: c100, dark: c500, darkAlpha: 0.2) }
    /// `text-X-800 dark:text-X-300`
    var text: Color {
        self == .stone ? Color(light: c600, dark: c400) : Color(light: c800, dark: c300)
    }
    /// `text-X-700 dark:text-X-400`
    var strongText: Color { Color(light: c700, dark: c400) }
    var solid: Color { Color(hex: c500) }
    var solidDark: Color { Color(hex: c600) }
}

// MARK: - Workout types (WORKOUT_STYLES in src/lib/format.ts)

@MainActor
extension WorkoutType {
    var hue: Hue {
        switch self {
        case .easy: .emerald
        case .recovery: .teal
        case .tempo: .amber
        case .intervals: .rose
        case .hills: .orange
        case .long: .sky
        case .race: .fuchsia
        case .strength: .violet
        case .cross: .cyan
        case .rest, .other: .stone
        }
    }

    /// The `hex` accent the web uses for date-tile bars and chart marks.
    var accentHex: UInt32 {
        switch self {
        case .easy: 0x10B981
        case .recovery: 0x14B8A6
        case .tempo: 0xF59E0B
        case .intervals: 0xF43F5E
        case .hills: 0xEA580C
        case .long: 0x0284C7
        case .race: 0xC026D3
        case .strength: 0x7C3AED
        case .cross: 0x0891B2
        case .rest, .other: 0xA8A29E
        }
    }

    var tint: Color { Color(hex: accentHex) }

    var label: String {
        switch self {
        case .easy: String(localized: "Easy")
        case .recovery: String(localized: "Recovery")
        case .tempo: String(localized: "Tempo")
        case .intervals: String(localized: "Intervals")
        case .hills: String(localized: "Hills")
        case .long: String(localized: "Long Run")
        case .race: String(localized: "Race Day")
        case .strength: String(localized: "Strength")
        case .cross: String(localized: "Cross-Train")
        case .rest: String(localized: "Rest")
        case .other: String(localized: "Workout")
        }
    }
}

// MARK: - Fonts

/// The web's three type families. Fredoka, Plus Jakarta Sans and JetBrains Mono aren't bundled,
/// so these use the same fallbacks the CSS names: SF Pro Rounded, SF Pro and SF Mono.
enum SlopFontFamily {
    case body, display, mono

    var design: Font.Design {
        switch self {
        case .body: .default
        case .display: .rounded
        case .mono: .monospaced
        }
    }
}

/// Applies a web font size (in CSS px) that still scales with Dynamic Type.
private struct SlopFontModifier: ViewModifier {
    let family: SlopFontFamily
    let weight: Font.Weight
    @ScaledMetric private var size: CGFloat

    init(family: SlopFontFamily, size: CGFloat, weight: Font.Weight) {
        self.family = family
        self.weight = weight
        _size = ScaledMetric(wrappedValue: size, relativeTo: size >= 18 ? .title3 : size >= 14 ? .body : .caption)
    }

    func body(content: Content) -> some View {
        content
            .font(.system(size: size, weight: weight, design: family.design))
            .monospacedDigit()
    }
}

extension View {
    /// `font-display` (headings): rounded and heavy.
    func displayFont(_ size: CGFloat, weight: Font.Weight = .bold) -> some View {
        modifier(SlopFontModifier(family: .display, size: size, weight: weight))
    }

    /// `font-mono-num`: tabular numbers.
    func monoFont(_ size: CGFloat, weight: Font.Weight = .bold) -> some View {
        modifier(SlopFontModifier(family: .mono, size: size, weight: weight))
    }

    func bodyFont(_ size: CGFloat, weight: Font.Weight = .regular) -> some View {
        modifier(SlopFontModifier(family: .body, size: size, weight: weight))
    }
}

// MARK: - Appearance

/// The Theme setting's appearance mode. `system` follows the device until the user picks one.
enum AppearancePreference: String {
    case system, light, dark

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .light: .light
        case .dark: .dark
        }
    }
}
