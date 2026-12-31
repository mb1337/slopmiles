import Foundation

/// How the editor sees a workout: always as steps, even a steady run, which is one step and nothing else.
nonisolated extension WorkoutTemplate {
    static func new(_ type: WorkoutType) -> WorkoutTemplate {
        var workout = WorkoutTemplate(title: "", workoutType: type)
        workout.useDefaultSteps()
        return workout
    }

    /// What a workout of this kind usually looks like, to start from.
    mutating func useDefaultSteps() {
        (structure, strengthStructure) = (nil, nil)
        func run(_ minutes: Double) -> WorkoutStep { WorkoutStep(durationSeconds: minutes * 60, purpose: "work") }
        func easy(_ minutes: Double) -> WorkoutStep { WorkoutStep(durationSeconds: minutes * 60) }
        let rest = WorkoutStep(durationSeconds: 120, purpose: "recovery")
        switch workoutType {
        case .strength:
            strengthStructure = StrengthStructure(activity: .functional, blocks: [.init(repeat: 3, steps: [
                StrengthStep(name: String(localized: "Squat"), reps: "10", purpose: "work"),
                StrengthStep(durationSeconds: 60, purpose: "recovery"),
            ])])
        case .tempo:
            structure = WorkoutStructure(warmup: easy(10), blocks: [.init(repeat: 1, steps: [run(20)])], cooldown: easy(10))
        case .intervals:
            let rep = isTreadmill ? run(3) : WorkoutStep(distanceMeters: 800, splitMeters: 400, purpose: "work")
            structure = WorkoutStructure(warmup: easy(10), blocks: [.init(repeat: 6, steps: [rep, rest])], cooldown: easy(10))
        case .hills:
            structure = WorkoutStructure(warmup: easy(10), blocks: [.init(repeat: 8, steps: [
                WorkoutStep(durationSeconds: 45, purpose: "work"), WorkoutStep(durationSeconds: 90, purpose: "recovery"),
            ])], cooldown: easy(10))
        case .long: structure = WorkoutStructure(blocks: [.init(repeat: 1, steps: [run(75)])])
        case .race where !isTreadmill:
            structure = WorkoutStructure(blocks: [.init(repeat: 1, steps: [WorkoutStep(distanceMeters: 5000, purpose: "work")])])
        default: structure = WorkoutStructure(blocks: [.init(repeat: 1, steps: [run(30)])])
        }
    }

    /// With a steady run written as its one step.
    var expanded: WorkoutTemplate {
        var workout = self
        if isStrength {
            if strengthStructure == nil { workout.useDefaultSteps() }
        } else if structure == nil {
            var step = isTreadmill ? RunStep.beltTarget(from: targetPaceDescription) : WorkoutStep()
            step.purpose = "work"
            if let targetDurationMinutes, targetDurationMinutes > 0 {
                step.durationSeconds = targetDurationMinutes * 60
            } else if let targetDistanceKm, targetDistanceKm > 0 {
                step.distanceMeters = targetDistanceKm * 1000
            }
            if step.minSpeedMps == nil, step.inclinePercent == nil, let feel = targetPaceDescription?.nonEmpty, feel.count <= Limits.cue {
                step.cue = feel
            }
            workout.structure = WorkoutStructure(blocks: [.init(repeat: 1, steps: [step])])
        }
        return workout
    }

    /// The other way: a run of one step without a target is a steady run. The length then comes from the
    /// steps, so an old one doesn't stay behind.
    var simplified: WorkoutTemplate {
        var workout = self
        (workout.targetDurationMinutes, workout.targetDistanceKm) = (nil, nil)
        guard let structure else { return workout }
        workout.targetPaceDescription = nil
        guard structure.warmup == nil, structure.cooldown == nil, structure.blocks.count == 1,
              let block = structure.blocks.first, block.repeat == 1, block.optional == nil, block.steps.count == 1,
              let step = block.steps.first, step.minSpeedMps == nil, step.minHeartrate == nil, step.inclinePercent == nil
        else {
            workout.targetHrZone = nil
            return workout
        }
        workout.structure = nil
        workout.targetDurationMinutes = step.durationSeconds.map { $0 / 60 }
        workout.targetDistanceKm = step.distanceMeters.map { $0 / 1000 }
        workout.targetPaceDescription = step.cue?.nonEmpty
        return workout
    }

    /// Moves it on or off the treadmill. The belt goes by time, and has its own targets.
    mutating func setTreadmill(_ isOn: Bool) {
        guard isOn != isTreadmill else { return }
        treadmill = isOn ? true : nil
        if isOn { (track, courseId) = (nil, nil) }
        structure?.changeSteps { step in
            if isOn {
                if let meters = step.distanceMeters {
                    // At a middling pace, to the half minute.
                    step.durationSeconds = max(30, (meters / 3 / 30).rounded() * 30)
                    (step.distanceMeters, step.splitMeters) = (nil, nil)
                }
            } else {
                step.inclinePercent = nil
                if step.minHeartrate != nil { (step.minSpeedMps, step.maxSpeedMps) = (nil, nil) }
            }
        }
    }

    /// "About 45 min", "5 mi", "Treadmill", for under its title.
    func facts(units: UnitFormatter, courseName: String? = nil) -> [String] {
        var facts: [String] = []
        if let minutes = targetDurationMinutes, minutes > 0, structure == nil, !isStrength {
            facts.append(UnitFormatter.minutes(minutes))
        } else if let km = targetDistanceKm, km > 0, structure == nil {
            facts.append(units.distance(km: km))
        } else if let estimatedMinutes {
            facts.append(String(localized: "About \(UnitFormatter.minutes(estimatedMinutes))"))
        }
        if isTreadmill { facts.append(String(localized: "Treadmill")) }
        if track == true { facts.append(String(localized: "Track")) }
        if let courseName { facts.append(courseName) }
        return facts
    }

    /// Each step on a line, with repeats together, as on the watch.
    func lines(units: UnitPreference) -> [String] {
        switch watchPlan(id: "", date: "") {
        case .run(let plan):
            // The watch shows how a steady run should feel elsewhere.
            RunFormat.lines(of: plan, units: units) + (structure == nil ? [targetPaceDescription?.nonEmpty].compactMap(\.self) : [])
        case .strength(let plan): StrengthFormat.lines(of: plan.structure)
        }
    }
}

extension WorkoutTemplate {
    /// "6 × 800 m", "20 min Tempo", "Strength": what it's called until the athlete names it.
    func automaticTitle(units: UnitPreference) -> String {
        guard !isStrength, let block = expanded.structure?.blocks.first(where: { block in
            block.steps.contains { $0.purpose == "work" }
        }), let step = block.steps.first(where: { $0.purpose == "work" }) else { return typeName }
        guard let goal = UnitFormatter(units: units).goal(of: step) else { return typeName }
        return block.repeat > 1 ? "\(block.repeat) × \(goal)" : "\(goal) \(typeName)"
    }

    /// Whether its name says how much there is to do, as it was made from its steps or came with an idea.
    var isNamedAfterSteps: Bool {
        UnitPreference.allCases.contains { title == automaticTitle(units: $0) }
            || title.contains(where: \.isNumber) && Self.starters.contains { $0.title == title }
    }

    private var typeName: String {
        switch workoutType {
        case .easy: String(localized: "Easy Run")
        case .recovery: String(localized: "Recovery Run")
        case .race: String(localized: "Race")
        default: workoutType.label
        }
    }
}

private nonisolated extension WorkoutStructure {
    mutating func changeSteps(_ change: (inout WorkoutStep) -> Void) {
        if warmup != nil { change(&warmup!) }
        if cooldown != nil { change(&cooldown!) }
        for block in blocks.indices {
            for step in blocks[block].steps.indices { change(&blocks[block].steps[step]) }
        }
    }
}
