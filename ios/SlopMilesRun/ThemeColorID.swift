import Foundation

/// The theme colors the athlete can pick, on the server, the iPhone and the watch.
nonisolated enum ThemeColorID: String, LenientStringEnum, CaseIterable {
    case tangerine, cobalt, matcha, berry, grape, slate
    static let unknownCase = ThemeColorID.tangerine
}
