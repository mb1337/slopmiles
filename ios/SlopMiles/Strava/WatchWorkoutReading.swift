import Foundation
import HealthKit

/// Finds the workouts the SlopMiles watch app saved to Apple Health.
nonisolated protocol WatchWorkoutReading: Sendable {
    func requestWatchWorkoutAccess() async throws
    /// Oldest first.
    func watchWorkouts(since start: Date) async throws -> [UUID]
    func isWatchWorkout(_ id: UUID) async -> Bool
    /// Nil when Health doesn't have the workout.
    func recording(of id: UUID) async throws -> WatchRecording?
}

nonisolated extension HealthKitReader: WatchWorkoutReading {
    /// Apple's Workout app and others get their workouts to Strava by themselves.
    private static func isOurs(_ workout: HKWorkout) -> Bool {
        isOurs(source: workout.sourceRevision.source.bundleIdentifier, app: Bundle.main.bundleIdentifier)
    }

    /// Health counts the watch app as the iPhone app, and gives its workouts the iPhone app's ID. That one saves
    /// no workouts of its own. The watch app's ID is taken too, in case Health ever tells them apart.
    static func isOurs(source: String, app: String?) -> Bool {
        guard let app else { return false }
        return source == app || source == "\(app).watchkitapp"
    }

    func requestWatchWorkoutAccess() async throws {
        try await store.requestAuthorization(toShare: [], read: [
            HKObjectType.workoutType(),
            HKSeriesType.workoutRoute(),
            HKQuantityType(.heartRate),
            HKQuantityType(.distanceWalkingRunning),
            HKQuantityType(.stepCount),
            HKQuantityType(.activeEnergyBurned),
        ])
    }

    @concurrent
    func watchWorkouts(since start: Date) async throws -> [UUID] {
        try await HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForSamples(withStart: start, end: nil, options: .strictStartDate))],
            sortDescriptors: [SortDescriptor(\.startDate)]
        ).result(for: store).filter(Self.isOurs).map(\.uuid)
    }

    @concurrent
    func isWatchWorkout(_ id: UUID) async -> Bool { (try? await workout(id)).map(Self.isOurs) ?? false }

    private func workout(_ id: UUID) async throws -> HKWorkout? {
        try await HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForObject(with: id))], sortDescriptors: [], limit: 1
        ).result(for: store).first
    }

    @concurrent
    func recording(of id: UUID) async throws -> WatchRecording? {
        guard let workout = try await workout(id), Self.isOurs(workout) else { return nil }
        let isRun = workout.workoutActivityType == .running
        let bpm = HKUnit.count().unitDivided(by: .minute())
        func total(_ id: HKQuantityTypeIdentifier, _ unit: HKUnit) -> Double {
            workout.statistics(for: HKQuantityType(id))?.sumQuantity()?.doubleValue(for: unit) ?? 0
        }
        async let heartRate = valuesWithSourceFallback(.heartRate, unit: bpm, workout: workout)
        async let distance = isRun ? valuesWithSourceFallback(.distanceWalkingRunning, unit: .meter(), workout: workout) : []
        async let steps = isRun ? valuesWithSourceFallback(.stepCount, unit: .count(), workout: workout) : []
        async let locations = isRun ? routeLocations(for: workout) : []
        return WatchRecording(
            id: id,
            title: (workout.metadata?[HKMetadataKeyWorkoutBrandName] as? String)?.nonEmpty,
            doneSteps: (workout.metadata?[DoneSteps.healthKey] as? String)?.nonEmpty,
            isRun: isRun,
            isIndoor: workout.metadata?[HKMetadataKeyIndoorWorkout] as? Bool ?? false,
            start: workout.startDate,
            duration: workout.endDate.timeIntervalSince(workout.startDate),
            pauses: Self.pausedIntervals(workout.workoutEvents ?? [], start: workout.startDate, end: workout.endDate),
            stepStarts: workout.workoutActivities.count > 1
                ? workout.workoutActivities.map { $0.startDate.timeIntervalSince(workout.startDate) } : [],
            distance: await distance,
            heartRate: await heartRate,
            steps: await steps,
            kilocalories: total(.activeEnergyBurned, .kilocalorie()),
            locations: await locations,
            totalMeters: isRun ? total(.distanceWalkingRunning, .meter()) : 0,
            hasHeartRate: workout.statistics(for: HKQuantityType(.heartRate))?.averageQuantity() != nil
        )
    }
}
