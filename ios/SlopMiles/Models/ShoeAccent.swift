import Foundation

/// Shades of a shoe's own color that show against the app's surfaces: a black shoe's accent is lifted
/// in dark mode and a pale one is darkened in light mode. As `shoeAccentShades` in shared/runShoes.ts.
nonisolated enum ShoeAccent {
    /// The least forgiving surfaces of all the themes, and WCAG's contrast for graphics.
    private static let lightSurface: UInt32 = 0xF5F2EB
    private static let darkSurface: UInt32 = 0x2B2026
    private static let minimumContrast = 3.0

    static func shades(of hex: UInt32) -> (light: UInt32, dark: UInt32) {
        (shade(hex, toward: 0, against: lightSurface), shade(hex, toward: 255, against: darkSurface))
    }

    private static func shade(_ hex: UInt32, toward target: Double, against surface: UInt32) -> UInt32 {
        for step in 0...20 {
            let mix = Double(step) / 20
            let mixed = channels(hex).reduce(UInt32(0)) { result, channel in
                result << 8 | UInt32((channel + (target - channel) * mix).rounded())
            }
            if contrast(mixed, surface) >= minimumContrast { return mixed }
        }
        return hex
    }

    static func contrast(_ a: UInt32, _ b: UInt32) -> Double {
        let (x, y) = (luminance(a), luminance(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    static func channels(_ hex: UInt32) -> [Double] {
        [16, 8, 0].map { Double((hex >> $0) & 0xFF) }
    }

    private static func luminance(_ hex: UInt32) -> Double {
        let linear = channels(hex).map { channel -> Double in
            let c = channel / 255
            return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    }
}
