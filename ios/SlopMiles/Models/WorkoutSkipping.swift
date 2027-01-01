import Foundation

/// Mirrors the skipping functions in shared/workoutUtils.ts.
nonisolated extension PlannedWorkout {
    /// Only a race has its warmup and cooldown recorded apart from it.
    var skippableParts: [WorkoutPart] {
        let isRaceDay = workoutType == .race && !isTreadmill
        return WorkoutPart.allCases.filter { part in
            switch part {
            case .main: workoutType != .rest
            case .strength: hasSeparateStrength
            case .warmup: isRaceDay && structure?.warmup != nil
            case .cooldown: isRaceDay && structure?.cooldown != nil
            }
        }
    }

    /// The athlete called this part off. What is done anyway isn't skipped.
    func isSkipped(_ part: WorkoutPart) -> Bool {
        guard skipped?.contains(part.rawValue) == true else { return false }
        return switch part {
        case .main: completed != true
        case .strength: strengthCompleted != true
        case .warmup, .cooldown: true
        }
    }

    /// The warm-up already completes a race day, with the race still to come.
    private var hasRaceLeft: Bool {
        skippableParts.contains(.warmup) && !isSkipped(.warmup) && completionSource == "synced_run"
            && sessionRuns.count == 1 && sessionRuns[0].movingTimeSeconds < targetDurationMinutes * 60 * 0.9
    }

    func canSkip(_ part: WorkoutPart) -> Bool {
        guard skippableParts.contains(part), !isSkipped(part) else { return false }
        return switch part {
        case .strength: strengthCompleted != true
        case .main: completed != true || hasRaceLeft
        // Without the race there's nothing to warm up for.
        case .warmup, .cooldown: !isSkipped(.main)
        }
    }

    /// Skips parts, or plans them again. Ignores those that are done or that the day doesn't have.
    mutating func applySkips(_ changes: [WorkoutPart: Bool]) {
        let possible = skippableParts
        var parts = Set((skipped ?? []).compactMap(WorkoutPart.init)).intersection(possible)
        for (part, skips) in changes {
            if !skips { parts.remove(part) } else if canSkip(part) { parts.insert(part) }
        }
        if changes[.main] == true, parts.contains(.main), completed == true {
            // Only the warm-up was run, which no longer stands for the race.
            (completed, completionSource, matchedRun, matchedRuns) = (nil, nil, nil, nil)
        }
        skipped = parts.isEmpty ? nil : WorkoutPart.allCases.filter(parts.contains).map(\.rawValue)
    }

    /// Nothing is left to do that day: every part is done or skipped.
    var isSettled: Bool {
        (workoutType == .rest || completed == true || isSkipped(.main))
            && (!hasSeparateStrength || strengthCompleted == true || isSkipped(.strength))
    }
}
