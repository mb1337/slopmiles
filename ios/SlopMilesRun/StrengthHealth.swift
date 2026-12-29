import HealthKit

extension StrengthActivityType {
    /// What Health and Apple's Workout app call it.
    nonisolated var healthActivity: HKWorkoutActivityType {
        switch self {
        case .functional: .functionalStrengthTraining
        case .core: .coreTraining
        case .traditional, .other: .traditionalStrengthTraining
        }
    }
}
