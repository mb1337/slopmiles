import Foundation

nonisolated enum WorkoutType: String, LenientStringEnum, CaseIterable {
    case easy, recovery, tempo, intervals, long, hills, race, strength, cross, rest
    case other

    static let unknownCase = WorkoutType.other

    /// Mirrors `isRunWorkoutType` in shared/workoutUtils.ts.
    var isRun: Bool {
        switch self {
        case .strength, .cross, .rest: false
        default: true
        }
    }

    /// Mirrors `canManuallyCompleteWorkout`: running workouts complete when a synced
    /// run matches them; only cross-training and strength are checked off by hand.
    var isManuallyCompletable: Bool { self == .cross || self == .strength }
}

/// A workout by itself, on no day: what the athlete builds, saves, shares, and starts when they like.
/// Its fields mean the same as in `PlannedWorkout`. Mirrors `WorkoutTemplate` in shared/types.ts.
nonisolated struct WorkoutTemplate: Codable, Sendable, Hashable {
    /// Where a workout in Health says what it was started as. The iPhone reads it when it uploads the workout.
    static let healthKey = "SlopMilesWorkout"
    /// What the watch can record, so what a workout by itself can be.
    static let types: [WorkoutType] = [.easy, .recovery, .long, .tempo, .intervals, .hills, .race, .strength]

    var title: String
    var workoutType: WorkoutType
    var targetDurationMinutes: Double?
    var targetDistanceKm: Double?
    /// In words, for a run without steps.
    var targetPaceDescription: String?
    var targetHrZone: String?
    var treadmill: Bool?
    var track: Bool?
    /// The measured course to run it on, one of the athlete's own.
    var courseId: String?
    /// Nil for a steady run.
    var structure: WorkoutStructure?
    var strengthStructure: StrengthStructure?

    var isStrength: Bool { workoutType == .strength }
    var isTreadmill: Bool { treadmill == true }
}

// MARK: What it comes to

nonisolated extension WorkoutTemplate {
    /// How long it takes, for a guess where the plan goes by distance. Nil when there's nothing to go by.
    var estimatedMinutes: Double? {
        if let targetDurationMinutes, targetDurationMinutes > 0 { return targetDurationMinutes }
        let seconds: Double
        if let strengthStructure {
            // Open-ended sets take about 40 seconds.
            seconds = StrengthPart.parts(of: strengthStructure).reduce(0) { $0 + ($1.seconds ?? 40) }
        } else if let structure {
            seconds = structure.seconds
        } else {
            return nil
        }
        return seconds > 0 ? max(1, (seconds / 60).rounded()) : nil
    }

    /// The workout as the watch runs it. Each start needs an ID of its own, since the watch remembers
    /// which ones are done.
    func watchPlan(id: String = UUID().uuidString, date: String, course: Course? = nil) -> WatchPlan {
        if isStrength {
            return .strength(StrengthPlan(
                id: id, date: date, title: title, minutes: estimatedMinutes,
                structure: strengthStructure ?? StrengthStructure(blocks: []), isDone: false, isAdHoc: true
            ))
        }
        return .run(RunPlan(
            id: id, date: date, title: title, isTreadmill: isTreadmill, isTrack: track == true, course: course,
            minutes: structure == nil ? targetDurationMinutes ?? 0 : estimatedMinutes ?? 0,
            meters: (targetDistanceKm ?? 0) * 1000,
            paceCue: targetPaceDescription?.nonEmpty, heartRateCue: targetHrZone?.nonEmpty,
            structure: structure?.withoutDescriptions, isDone: false, adHoc: workoutType
        ))
    }
}

private nonisolated extension WorkoutStructure {
    var seconds: Double {
        func time(_ step: WorkoutStep, speed: Double) -> Double {
            if let seconds = step.durationSeconds { return seconds }
            guard let meters = step.distanceMeters else { return 0 }
            if let slow = step.minSpeedMps, let fast = step.maxSpeedMps, slow + fast > 0 { return meters / ((slow + fast) / 2) }
            return meters / speed
        }
        let main = blocks.reduce(0) { total, block in
            total + Double(max(1, block.repeat)) * block.steps.reduce(0) {
                $0 + time($1, speed: $1.purpose == "recovery" ? 2.2 : 3.3)
            }
        }
        return (warmup.map { time($0, speed: 2.7) } ?? 0) + main + (cooldown.map { time($0, speed: 2.7) } ?? 0)
    }
}

// MARK: Starting it from the watch, and what Health keeps

nonisolated extension WatchPlan {
    /// The same workout for another start, today.
    func fresh(on day: String) -> WatchPlan {
        switch self {
        case .run(var plan):
            (plan.id, plan.date) = (UUID().uuidString, day)
            return .run(plan)
        case .strength(var plan):
            (plan.id, plan.date) = (UUID().uuidString, day)
            return .strength(plan)
        }
    }
}

nonisolated extension RunPlan {
    /// The workout it was made from, without how to run each step. Nil for one of the plan's.
    var template: WorkoutTemplate? {
        guard let adHoc else { return nil }
        return WorkoutTemplate(
            title: title, workoutType: adHoc,
            targetDurationMinutes: minutes > 0 ? minutes : nil,
            targetDistanceKm: meters > 0 && !isTreadmill ? meters / 1000 : nil,
            targetPaceDescription: paceCue, targetHrZone: heartRateCue,
            treadmill: isTreadmill ? true : nil, track: isTrack && !isTreadmill ? true : nil, structure: structure?.withoutDescriptions
        )
    }
}

nonisolated extension StrengthPlan {
    /// The workout it was made from, without how to do each exercise. Nil for one of the plan's.
    var template: WorkoutTemplate? {
        guard isAdHoc == true else { return nil }
        var structure = structure
        for block in structure.blocks.indices {
            structure.blocks[block].description = nil
            for step in structure.blocks[block].steps.indices { structure.blocks[block].steps[step].description = nil }
        }
        structure.warmup?.description = nil
        structure.cooldown?.description = nil
        return WorkoutTemplate(
            title: title, workoutType: .strength, targetDurationMinutes: minutes,
            strengthStructure: structure.blocks.isEmpty ? nil : structure
        )
    }
}

nonisolated extension WorkoutTemplate {
    /// How it's written to Health.
    var healthValue: String? {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .withoutEscapingSlashes
        return (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) }
    }

    init?(healthValue: Any?) {
        guard let text = healthValue as? String,
              let template = try? JSONDecoder().decode(WorkoutTemplate.self, from: Data(text.utf8)) else { return nil }
        self = template
    }
}

// MARK: Checking one from outside

nonisolated extension WorkoutTemplate {
    /// `TEMPLATE_LIMITS` in shared/workoutTemplates.ts.
    enum Limits {
        static let title = 80, text = 120, cue = 40, condition = 80, exercise = 60, reps = 20, description = 200
        static let steps = 120, optionalRepeats = 5
        static let seconds = 1.0...(6 * 3600), meters = 1.0...200_000
        static let speed = 0.4...12, heartRate = 30.0...250, incline = 0.0...40
    }

    struct Problem: LocalizedError, Equatable {
        var errorDescription: String?
        init(_ text: String) { errorDescription = text }
    }

    /// The workout with only what makes sense in it, as `parseWorkoutTemplate` in shared/workoutTemplates.ts
    /// would keep it. Throws a `Problem` when the watch couldn't follow it.
    func validated() throws -> WorkoutTemplate {
        guard Self.types.contains(workoutType) else { throw Problem(String(localized: "This kind of workout isn't supported.")) }
        guard let title = try text(title, Limits.title) else { throw Problem(String(localized: "The workout needs a title.")) }
        var workout = WorkoutTemplate(title: title, workoutType: workoutType)
        if let minutes = targetDurationMinutes, minutes != 0 {
            guard (0...Limits.seconds.upperBound / 60).contains(minutes) else { throw outOfRange }
            workout.targetDurationMinutes = minutes
        }
        if isStrength {
            workout.strengthStructure = try strengthStructure.map(validated)
            return workout
        }
        workout.treadmill = isTreadmill ? true : nil
        workout.track = track == true && !isTreadmill ? true : nil
        workout.courseId = isTreadmill || workout.track == true ? nil : courseId?.nonEmpty
        if let km = targetDistanceKm, km != 0, !isTreadmill {
            guard (0...Limits.meters.upperBound / 1000).contains(km) else { throw outOfRange }
            workout.targetDistanceKm = km
        }
        workout.targetPaceDescription = try text(targetPaceDescription, Limits.text)
        workout.targetHrZone = try text(targetHrZone, Limits.text)
        workout.structure = try structure.map(validated)
        return workout
    }

    private var outOfRange: Problem { Problem(String(localized: "A time, distance or target in this workout is out of range.")) }
    private var tooManySteps: Problem { Problem(String(localized: "A workout can have at most \(Limits.steps) steps, counting repeats.")) }

    private func text(_ value: String?, _ limit: Int) throws -> String? {
        guard let value = value?.nonEmpty else { return nil }
        guard value.count <= limit else { throw Problem(String(localized: "A text in this workout is too long.")) }
        return value
    }

    private func purpose(_ value: String?) throws -> String {
        guard let value, value == "work" || value == "recovery" else {
            throw Problem(String(localized: "A step in this workout is neither work nor recovery."))
        }
        return value
    }

    private func range(_ low: Double?, _ high: Double?, in limits: ClosedRange<Double>) throws -> ClosedRange<Double>? {
        guard low != nil || high != nil else { return nil }
        guard let low, let high, low <= high, limits.contains(low), limits.contains(high) else { throw outOfRange }
        return low...high
    }

    private func validated(_ step: WorkoutStep) throws -> WorkoutStep {
        var result = WorkoutStep()
        if let seconds = step.durationSeconds {
            guard Limits.seconds.contains(seconds) else { throw outOfRange }
            result.durationSeconds = seconds
        }
        if let meters = step.distanceMeters {
            guard !isTreadmill else { throw Problem(String(localized: "Steps on a treadmill go by time.")) }
            guard step.durationSeconds == nil else { throw Problem(String(localized: "A step goes by time or by distance, not both.")) }
            guard Limits.meters.contains(meters) else { throw outOfRange }
            result.distanceMeters = meters
            result.splitMeters = step.splitMeters.flatMap { [200, 400].contains($0) ? $0 : nil }
        }
        let speed = try range(step.minSpeedMps, step.maxSpeedMps, in: Limits.speed)
        let heartRate = try range(step.minHeartrate, step.maxHeartrate, in: Limits.heartRate)
        // A belt is set to a speed of its own.
        let zone = isTreadmill && step.zone?.isPace == true ? nil : step.zone
        guard isTreadmill || (speed == nil && zone?.isPace != true) || (heartRate == nil && zone?.isPace != false) else {
            throw Problem(String(localized: "A step targets pace or heart rate, not both."))
        }
        (result.minSpeedMps, result.maxSpeedMps) = (speed?.lowerBound, speed?.upperBound)
        (result.minHeartrate, result.maxHeartrate) = (heartRate?.lowerBound, heartRate?.upperBound)
        result.zone = zone
        if isTreadmill, let incline = step.inclinePercent {
            guard Limits.incline.contains(incline) else { throw outOfRange }
            result.inclinePercent = incline
        }
        result.cue = try text(step.cue, Limits.cue)
        result.description = try text(step.description, Limits.description)
        return result
    }

    private func validated(_ structure: WorkoutStructure) throws -> WorkoutStructure {
        guard !structure.blocks.isEmpty else { throw Problem(String(localized: "This workout has no steps.")) }
        var (count, hasWork) = ([structure.warmup, structure.cooldown].compactMap(\.self).count, false)
        let blocks = try structure.blocks.map { block in
            guard !block.steps.isEmpty else { throw Problem(String(localized: "This workout has no steps.")) }
            let extra = block.optional?.repeat ?? 0
            guard (1...Limits.steps).contains(block.repeat), (0...Limits.optionalRepeats).contains(extra) else { throw tooManySteps }
            count += (block.repeat + extra) * block.steps.count
            guard count <= Limits.steps else { throw tooManySteps }
            var result = WorkoutStructure.Block(repeat: block.repeat, steps: try block.steps.map { step in
                var valid = try validated(step)
                valid.purpose = try purpose(step.purpose)
                return valid
            }, description: try text(block.description, Limits.description))
            hasWork = hasWork || result.steps.contains { $0.purpose == "work" }
            if let optional = block.optional {
                // The athlete decides during the rest before it, so there has to be one.
                guard optional.repeat > 0, let condition = try text(optional.condition, Limits.condition),
                      result.steps.last?.purpose == "recovery" else {
                    throw Problem(String(localized: "Optional repeats need a condition and a recovery before them."))
                }
                result.optional = .init(repeat: optional.repeat, condition: condition)
            }
            return result
        }
        guard hasWork, count <= Limits.steps else { throw Problem(String(localized: "A workout needs at least one step that isn't a recovery.")) }
        return WorkoutStructure(
            warmup: try structure.warmup.map(validated), blocks: blocks, cooldown: try structure.cooldown.map(validated)
        )
    }

    private func validated(_ step: StrengthStep) throws -> StrengthStep {
        var result = StrengthStep(
            name: try text(step.name, Limits.exercise), reps: try text(step.reps, Limits.reps),
            description: try text(step.description, Limits.description)
        )
        if let seconds = step.durationSeconds {
            guard result.reps == nil else { throw Problem(String(localized: "A step goes by time or by reps, not both.")) }
            guard Limits.seconds.contains(seconds) else { throw outOfRange }
            result.durationSeconds = seconds
        }
        return result
    }

    private func validated(_ structure: StrengthStructure) throws -> StrengthStructure {
        guard !structure.blocks.isEmpty else { throw Problem(String(localized: "This workout has no steps.")) }
        var (count, hasWork) = ([structure.warmup, structure.cooldown].compactMap(\.self).count, false)
        let blocks = try structure.blocks.map { block in
            guard !block.steps.isEmpty else { throw Problem(String(localized: "This workout has no steps.")) }
            guard (1...Limits.steps).contains(block.repeat) else { throw tooManySteps }
            count += block.repeat * block.steps.count
            guard count <= Limits.steps else { throw tooManySteps }
            return StrengthStructure.Block(repeat: block.repeat, steps: try block.steps.map { step in
                var valid = try validated(step)
                valid.purpose = try purpose(step.purpose)
                if valid.purpose == "work" {
                    guard valid.name != nil else { throw Problem(String(localized: "Every exercise needs a name.")) }
                    hasWork = true
                }
                return valid
            }, description: try text(block.description, Limits.description))
        }
        guard hasWork else { throw Problem(String(localized: "A workout needs at least one step that isn't a recovery.")) }
        return StrengthStructure(
            title: try text(structure.title, Limits.title),
            activity: structure.activity == .other ? nil : structure.activity,
            warmup: try structure.warmup.map(validated), blocks: blocks, cooldown: try structure.cooldown.map(validated)
        )
    }
}
