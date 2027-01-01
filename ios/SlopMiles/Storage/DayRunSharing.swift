import Foundation

/// Shares one day's runs out between that day's workouts. Mirrors `splitRunsBetweenWorkouts` in shared/workoutSession.ts.
nonisolated enum DayRunSharing {
    /// Both keep their order, so the morning workout gets the earlier runs, and the cuts fall where the totals come
    /// closest to the targets. Every workout gets a run while there are enough. Returns one group per workout.
    static func split(_ runs: [SyncedRun], between workouts: [PlannedWorkout]) -> [[SyncedRun]] {
        guard workouts.count > 1 else { return workouts.isEmpty ? [] : [runs] }
        var order = Array(workouts.indices)
        // Plan order, unless every workout has a set time.
        if workouts.allSatisfy({ $0.scheduledTime?.isEmpty == false }) {
            order.sort { (workouts[$0].scheduledTime ?? "", $0) < (workouts[$1].scheduledTime ?? "", $1) }
        }

        func best(from start: Int, position: Int) -> (miss: Double, groups: [[SyncedRun]]) {
            let runsLeft = runs.count - start, workoutsLeft = order.count - position
            guard workoutsLeft > 0 else { return (0, []) }
            let isScarce = runsLeft < workoutsLeft
            let most = isScarce ? min(1, runsLeft) : runsLeft - (workoutsLeft - 1)
            let least = isScarce ? 0 : workoutsLeft == 1 ? runsLeft : 1
            var result: (miss: Double, groups: [[SyncedRun]])?
            for count in stride(from: most, through: least, by: -1) {
                let group = Array(runs[start..<(start + count)])
                let rest = best(from: start + count, position: position + 1)
                let miss = targetMiss(workouts[order[position]], group) + rest.miss
                if result.map({ miss < $0.miss }) ?? true { result = (miss, [group] + rest.groups) }
            }
            return result ?? (0, [])
        }

        var byWorkout = [[SyncedRun]](repeating: [], count: workouts.count)
        for (index, group) in zip(order, best(from: 0, position: 0).groups) { byWorkout[index] = group }
        return byWorkout
    }

    /// How far the runs are from the workout's target, relative to that target.
    private static func targetMiss(_ workout: PlannedWorkout, _ runs: [SyncedRun]) -> Double {
        if runs.isEmpty { return 0 }
        if workout.targetDurationMinutes > 0 {
            return abs(runs.reduce(0) { $0 + $1.movingTimeSeconds } / 60 / workout.targetDurationMinutes - 1)
        }
        if workout.targetDistanceKm > 0 {
            return abs(runs.reduce(0) { $0 + $1.distanceMeters } / 1000 / workout.targetDistanceKm - 1)
        }
        return 0
    }
}
