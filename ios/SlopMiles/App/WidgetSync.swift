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

        let workouts: [WidgetSnapshot.Workout] = relevant.flatMap(\.days).compactMap { day in
            guard day.date >= today, let workout = day.workout, workout.workoutType != .rest else { return nil }
            return WidgetSnapshot.Workout(
                id: workout.id,
                date: day.date,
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

/// Publishes the snapshot to the widget extension and reloads its timelines when it changes.
enum WidgetSync {
    static func publish(_ snapshot: WidgetSnapshot) {
        if WidgetSnapshotStore.save(snapshot) {
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetSnapshotStore.trainingWidgetKind)
        }
    }

    /// Signed out: the widget shows a sign-in prompt instead of stale training data.
    static func clear() {
        if WidgetSnapshotStore.save(nil) {
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetSnapshotStore.trainingWidgetKind)
        }
    }
}
