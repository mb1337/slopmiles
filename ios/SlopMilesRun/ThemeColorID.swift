import Foundation

/// The theme colors the athlete can pick, on the server, the iPhone and the watch.
nonisolated enum ThemeColorID: String, LenientStringEnum, CaseIterable {
    case matcha, tangerine, cobalt, berry, grape, slate
    /// The theme until the athlete picks one. The `AppIcon` and `AccentColor` assets are in this color.
    static let standard = ThemeColorID.matcha
    static let unknownCase = standard
}
