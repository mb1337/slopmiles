import Foundation
import Observation

/// The app without a server: its few settings, and the workouts it hands to the watch.
@Observable
final class LocalSession {
    let library: WorkoutLibrary
    @ObservationIgnored private let defaults: UserDefaults

    private static let unitsKey = "localUnits"

    /// What the phone's region uses, until the athlete says otherwise.
    var unitPreference: UnitPreference {
        didSet {
            defaults.set(unitPreference.rawValue, forKey: Self.unitsKey)
            updateWatch()
        }
    }
    var theme: ThemeColorID {
        didSet {
            defaults.set(theme.rawValue, forKey: AppSession.themeColorKey)
            updateWatch()
        }
    }

    var units: UnitFormatter { UnitFormatter(units: unitPreference) }

    init(library: WorkoutLibrary, defaults: UserDefaults = .standard) {
        (self.library, self.defaults) = (library, defaults)
        unitPreference = defaults.string(forKey: Self.unitsKey).flatMap(UnitPreference.init(rawValue:))
            ?? (Locale.current.measurementSystem == .metric ? .km : .mi)
        theme = defaults.string(forKey: AppSession.themeColorKey).flatMap(ThemeColorID.init(rawValue:)) ?? .tangerine
        library.disconnect()
        library.onChange = { [weak self] in self?.updateWatch() }
        updateWatch()
    }

    private func updateWatch() {
        WatchLink.shared.send(RunPlanBook(
            units: unitPreference, plans: [], tracks: [], shoes: [], accent: SlopTheme.widgetColors(theme).accentDark,
            theme: theme, saved: library.watchPlans()
        ))
    }
}
