import Foundation

/// A planned run as the iPhone hands it to the watch app, so a run needs neither the phone nor
/// the server.
nonisolated struct RunPlan: Codable, Sendable, Hashable, Identifiable {
    /// The `PlannedWorkout` it came from.
    var id: String
    /// Local `YYYY-MM-DD`.
    var date: String
    /// Local 24h `HH:MM`.
    var time: String?
    var title: String
    var isTreadmill: Bool
    /// The coach wants it run on a 400 m track.
    var isTrack = false
    /// The measured course it's planned on.
    var course: Course?
    var minutes: Double
    var meters: Double
    /// The plan's own wording: "Conversational", or "6.4 mph at 1%" on a treadmill.
    var paceCue: String?
    var heartRateCue: String?
    /// Nil for steady runs.
    var structure: WorkoutStructure?
    var isDone: Bool
    /// What kind of run it is when it was started by itself, on no plan. Nil for one of the plan's.
    var adHoc: WorkoutType?
    /// Which part of a race day it is, when that's recorded in parts. Nil for any other run.
    var racePart: RacePart?
    /// The athlete skipped it. Nil from an iPhone app that didn't know skipping.
    var isSkipped: Bool?

    var optionalRepeats: Int { structure?.blocks.reduce(0) { $0 + ($1.optional?.repeat ?? 0) } ?? 0 }
    var usesTrackDistances: Bool {
        structure?.blocks.contains { $0.steps.contains { ($0.splitMeters ?? 0) > 0 } } ?? false
    }
    /// A saved track's lines would help: it's planned on one, or has reps to split.
    var suitsTrack: Bool { !isTreadmill && course == nil && (isTrack || usesTrackDistances) }

    enum CodingKeys: String, CodingKey {
        case id, date, time, title, isTreadmill, isTrack, course, minutes, meters, paceCue, heartRateCue, structure, isDone, adHoc, racePart, isSkipped
    }
}

extension RunPlan {
    nonisolated init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        date = try c.decode(String.self, forKey: .date)
        time = try c.decodeIfPresent(String.self, forKey: .time)
        title = try c.decode(String.self, forKey: .title)
        isTreadmill = try c.decode(Bool.self, forKey: .isTreadmill)
        isTrack = try c.decodeIfPresent(Bool.self, forKey: .isTrack) ?? false
        course = try c.decodeIfPresent(Course.self, forKey: .course)
        minutes = try c.decode(Double.self, forKey: .minutes)
        meters = try c.decode(Double.self, forKey: .meters)
        paceCue = try c.decodeIfPresent(String.self, forKey: .paceCue)
        heartRateCue = try c.decodeIfPresent(String.self, forKey: .heartRateCue)
        structure = try c.decodeIfPresent(WorkoutStructure.self, forKey: .structure)
        isDone = try c.decode(Bool.self, forKey: .isDone)
        adHoc = try c.decodeIfPresent(WorkoutType.self, forKey: .adHoc)
        racePart = try c.decodeIfPresent(RacePart.self, forKey: .racePart)
        isSkipped = try c.decodeIfPresent(Bool.self, forKey: .isSkipped)
    }
}

/// Every workout the watch knows about. A new one replaces the last.
nonisolated struct RunPlanBook: Codable, Sendable, Equatable {
    var units: UnitPreference
    var plans: [RunPlan]
    /// Nil from an iPhone app that didn't send strength workouts yet.
    var strength: [StrengthPlan]?
    /// The athlete's saved tracks. Nil when the iPhone doesn't know them yet.
    var tracks: [Track]?
    /// The shoes in the athlete's rotation, in its order. Nil when the iPhone doesn't know them yet.
    var shoes: [WatchShoe]?
    /// The theme color's accent for dark mode as `0xRRGGBB`, which the watch app takes on. Nil from an
    /// iPhone app that didn't send it yet.
    var accent: UInt32?
    /// Which theme color that is, for its mascot. Nil from an iPhone app that didn't send it yet.
    var theme: ThemeColorID?
    /// The athlete's own workouts, to start any day. Nil from an iPhone app that didn't send them yet.
    var saved: [WatchPlan]?
}

/// A shoe the athlete can say they're running in.
nonisolated struct WatchShoe: Codable, Sendable, Hashable, Identifiable {
    /// Where a run in Health says which shoe it was, by its ID. The iPhone reads it when it uploads the run.
    static let healthKey = "SlopMilesShoeID"

    /// The `Shoe` it came from.
    var id: String
    /// What tells it apart from the others: "Blue Pegasus 41" when there are two pairs.
    var name: String
    /// How far it has gone, as of the last time the iPhone was in touch.
    var meters: Double
    /// Its own color as `0xRRGGBB`, light enough for a dark screen.
    var accent: UInt32?
    /// The file its photo is in on the watch, with another name for every new photo. Nil without one.
    var photo: String?
}

/// How the two devices keep the watch's shoe photos up to date. The watch says which ones it has, and the
/// iPhone sends the rest as files.
nonisolated enum ShoePhotos {
    /// In the watch's application context: the names it has.
    static let contextKey = "shoePhotos"
    /// In a file's metadata: its name.
    static let nameKey = "shoePhoto"
}

/// A planned workout of either kind.
nonisolated enum WatchPlan: Codable, Sendable, Hashable, Identifiable {
    case run(RunPlan)
    case strength(StrengthPlan)

    var id: String {
        switch self {
        case .run(let plan): plan.id
        case .strength(let plan): plan.id
        }
    }
    var date: String {
        switch self {
        case .run(let plan): plan.date
        case .strength(let plan): plan.date
        }
    }
    var title: String {
        switch self {
        case .run(let plan): plan.title
        case .strength(let plan): plan.title
        }
    }
    /// As the iPhone last knew.
    var isDone: Bool {
        switch self {
        case .run(let plan): plan.isDone
        case .strength(let plan): plan.isDone
        }
    }
}

extension RunPlanBook {
    /// All of them by day, with strength after the run it's added to, which a second run may follow.
    nonisolated var workouts: [WatchPlan] {
        let all = plans.map(WatchPlan.run) + (strength ?? []).map(WatchPlan.strength)
        var sorted = all.enumerated().sorted { ($0.element.date, $0.offset) < ($1.element.date, $1.offset) }.map(\.element)
        for addon in strength ?? [] {
            guard let run = plans.last(where: { StrengthPlan.id(for: $0.workoutID) == addon.id }),
                  let from = sorted.firstIndex(where: { $0.id == addon.id }) else { continue }
            let moved = sorted.remove(at: from)
            sorted.insert(moved, at: (sorted.firstIndex { $0.id == run.id } ?? from - 1) + 1)
        }
        return sorted
    }
}

/// One step of a run, with repeats written out.
nonisolated struct RunStep: Codable, Sendable, Hashable {
    enum Kind: String, Codable, Sendable {
        /// The whole of a run without parts.
        case steady
        case warmup, work, recovery, cooldown
        /// Whatever is run after the plan is done.
        case extra
    }

    enum Goal: Sendable, Hashable {
        case time(Double)
        case distance(Double)
        /// The athlete ends it.
        case open
    }

    var kind: Kind
    var target: WorkoutStep
    /// The same for every repeat of a step: `0.1` is the second step of the first block.
    var row: String
    /// Where the splits of a distance step end, in meters from its start; the last is the whole step.
    var splitEnds: [Double] = []
    /// The block it belongs to, and which time through it.
    var block: Int?
    var iteration: Int?
    /// Which hard part this is, out of all the required ones.
    var rep: Int?
    var repCount: Int?
    var isOptional = false

    var goal: Goal {
        if let seconds = target.durationSeconds, seconds > 0 { return .time(seconds) }
        if let meters = target.distanceMeters, meters > 0 { return .distance(meters) }
        return .open
    }

    /// A hard part by distance with splits every 200 or 400 m, not every mile or km.
    var isRepByDistance: Bool {
        guard kind == .work, case .distance = goal else { return false }
        return target.isRepLength
    }

    /// Short enough, up to 1 km, for its time to matter to the tenth.
    var isShortRep: Bool {
        guard isRepByDistance, case .distance(let meters) = goal else { return false }
        return meters <= 1000
    }

    /// The speed in the middle of the target range.
    var targetSpeed: Double? {
        guard let slow = target.minSpeedMps, let fast = target.maxSpeedMps, slow > 0 else { return nil }
        return (slow + fast) / 2
    }

    /// How long `meters` of this step should take.
    func targetSeconds(for meters: Double) -> ClosedRange<Double>? {
        guard let slow = target.minSpeedMps, let fast = target.maxSpeedMps, slow > 0, fast >= slow else { return nil }
        return meters / fast...meters / slow
    }
}

nonisolated extension RunStep {
    /// A plan's steps in the order they are run, without its optional repeats. Without a plan, or
    /// for a steady run, it's one step.
    static func steps(for plan: RunPlan?, units: UnitPreference) -> [RunStep] {
        guard let plan else { return [RunStep(kind: .steady, target: WorkoutStep(), row: "steady")] }
        guard let structure = plan.structure else {
            var target = plan.isTreadmill ? beltTarget(from: plan.paceCue) : WorkoutStep()
            if plan.minutes > 0 {
                target.durationSeconds = plan.minutes * 60
            } else if plan.meters > 0, !plan.isTreadmill {
                target.distanceMeters = plan.meters
            }
            return [RunStep(kind: .steady, target: target, row: "steady")]
        }
        var steps: [RunStep] = []
        if let warmup = structure.warmup { steps.append(RunStep(kind: .warmup, target: warmup, row: "warmup")) }
        for (index, block) in structure.blocks.enumerated() {
            for iteration in 0..<max(1, block.repeat) {
                steps += Self.steps(of: block, index: index, iteration: iteration, units: units)
            }
        }
        if let cooldown = structure.cooldown { steps.append(RunStep(kind: .cooldown, target: cooldown, row: "cooldown")) }
        let count = steps.count { $0.kind == .work }
        var rep = 0
        for index in steps.indices where steps[index].kind == .work {
            rep += 1
            steps[index].rep = rep
            steps[index].repCount = count
        }
        return steps.isEmpty ? [RunStep(kind: .steady, target: WorkoutStep(), row: "steady")] : steps
    }

    /// One time through a block.
    static func steps(
        of block: WorkoutStructure.Block, index: Int, iteration: Int, units: UnitPreference
    ) -> [RunStep] {
        block.steps.enumerated().map { position, step in
            let kind: Kind = step.purpose == "recovery" ? .recovery : .work
            return RunStep(
                kind: kind,
                target: step,
                row: "\(index).\(position)",
                splitEnds: kind == .work ? makeSplitEnds(of: step, units: units) : [],
                block: index,
                iteration: iteration,
                isOptional: iteration >= block.repeat
            )
        }
    }

    /// Every 200 or 400 m, or every mile or km of a long step. A short remainder joins the split
    /// before it: a mile in 400s ends with one of 409 m.
    static func makeSplitEnds(of step: WorkoutStep, units: UnitPreference) -> [Double] {
        guard let meters = step.distanceMeters, meters > 0 else { return [] }
        let length = step.splitMeters
            ?? (meters > WorkoutStep.longStepMeters ? UnitFormatter(units: units).metersPerUnit
                : meters >= 1000 ? 400 : 200)
        guard length > 0 else { return [meters] }
        var ends: [Double] = []
        var end = length
        while end < meters - length / 4 {
            ends.append(end)
            end += length
        }
        return ends + [meters]
    }

    /// Reads the belt settings of a steady treadmill run, which the plan only gives in words:
    /// "6.4 mph at 1%, conversational" or "10.0-10.4 km/h".
    static func beltTarget(from cue: String?) -> WorkoutStep {
        var target = WorkoutStep()
        guard let cue else { return target }
        if let match = cue.firstMatch(of: /(\d{1,2}(?:\.\d+)?)(?:\s*[-–]\s*(\d{1,2}(?:\.\d+)?))?\s*(mph|km\/h|kph)/.ignoresCase()),
           let first = Double(match.1) {
            let perSecond = (match.3.lowercased() == "mph" ? 1609.344 : 1000) / 3600
            let second = match.2.flatMap { Double($0) } ?? first
            target.minSpeedMps = min(first, second) * perSecond
            target.maxSpeedMps = max(first, second) * perSecond
        }
        if let match = cue.firstMatch(of: /(\d{1,2}(?:\.\d+)?)\s*%/), let incline = Double(match.1), incline <= 40 {
            target.inclinePercent = incline
        }
        return target
    }
}
