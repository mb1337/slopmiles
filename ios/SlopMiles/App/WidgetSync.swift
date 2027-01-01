import Foundation
import WidgetKit

/// Builds the widget snapshot from the app's training weeks.
enum WidgetSnapshotBuilder {
    /// The week containing `today` and the next one (so the widget can roll over on its own),
    /// with every not-rest workout from today on.
    static func build(
        weeks: [TrainingWeek],
        today: String,
        theme: ThemeColorID,
        units: UnitFormatter,
        defaultTimes: [String: String]?,
        timeZone: TimeZone = .current
    ) -> WidgetSnapshot {
        let relevant = weeks
            .filter { $0.endDate >= today }
            .sorted { $0.startDate < $1.startDate }
            .prefix(2)

        let snapshotWeeks = relevant.map { week in
            WidgetSnapshot.Week(
                startDate: week.startDate,
                endDate: week.endDate,
                loggedMinutes: (week.stats.totalMovingSeconds / 60).rounded(),
                planWindowMinutes: (week.stats.planWindowMovingSeconds / 60).rounded(),
                targetMinutes: week.stats.targetMinutes,
                // Same values as the Training tab's stat strip.
                distance: units.distance(km: week.stats.totalDistanceKm),
                pace: units.pace(speedMps: week.stats.avgSpeedMps),
                elevation: "+\(units.elevation(meters: week.stats.totalElevationMeters))",
                heartRate: week.stats.avgHeartrate.map { "\(Int($0.rounded())) bpm" } ?? "—"
            )
        }

        let workouts: [WidgetSnapshot.Workout] = relevant.flatMap(\.days).filter { $0.date >= today }.flatMap(\.workoutsInOrder).compactMap { workout in
            guard workout.workoutType != .rest, !workout.isSkipped(.main) else { return nil }
            return WidgetSnapshot.Workout(
                id: workout.id,
                date: workout.date,
                scheduledTime: workout.resolvedScheduledTime(defaults: defaultTimes),
                title: workout.title,
                workoutType: workout.workoutType.rawValue,
                typeLabel: workout.workoutType.label,
                typeColorHex: workout.workoutType.accentHex,
                targetDurationMinutes: workout.targetDurationMinutes,
                targetDistance: workout.targetDistanceKm > 0 ? units.distance(km: workout.targetDistanceKm) : nil,
                isDone: workout.completed == true
            )
        }

        let colors = SlopTheme.widgetColors(theme)
        return WidgetSnapshot(
            accentLight: colors.accentLight,
            accentDark: colors.accentDark,
            backgroundLight: colors.surfaceLight,
            backgroundDark: colors.surfaceDark,
            weeks: snapshotWeeks,
            workouts: workouts,
            timeZone: timeZone.identifier
        )
    }
}

/// Builds the Fitness widget's snapshot from the Races tab's data.
enum FitnessSnapshotBuilder {
    /// Load averages mean little before this many days; the Races tab hides its chart until then too.
    static let minimumLoadDays = 14

    static func build(fitness: FitnessResponse, theme: ThemeColorID, timeZone: TimeZone) -> FitnessSnapshot {
        let load = fitness.health?.load ?? []
        let colors = SlopTheme.widgetColors(theme)
        return FitnessSnapshot(
            accentLight: colors.accentLight,
            accentDark: colors.accentDark,
            backgroundLight: colors.surfaceLight,
            backgroundDark: colors.surfaceDark,
            load: load.count < minimumLoadDays ? [] : load.suffix(FitnessSnapshot.chartDays).map {
                FitnessSnapshot.Day(date: $0.date, fitness: $0.fitness, fatigue: $0.fatigue, form: $0.form)
            },
            vdot: fitness.currentVdot?.value,
            vo2Max: fitness.health?.vo2Max.last?.value,
            timeZone: timeZone.identifier
        )
    }
}

/// Publishes the snapshots to the widget extension and reloads its timelines when they change.
enum WidgetSync {
    static func publish(_ snapshot: WidgetSnapshot) {
        if WidgetSnapshotStore.save(snapshot) {
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetSnapshotStore.trainingWidgetKind)
        }
    }

    static func publish(_ snapshot: FitnessSnapshot) {
        if WidgetSnapshotStore.saveFitness(snapshot) {
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetSnapshotStore.fitnessWidgetKind)
        }
    }

    /// Signed out: the widgets show a sign-in prompt instead of stale training data.
    static func clear() {
        if WidgetSnapshotStore.save(nil) {
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetSnapshotStore.trainingWidgetKind)
        }
        if WidgetSnapshotStore.saveFitness(nil) {
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetSnapshotStore.fitnessWidgetKind)
        }
    }
}
