import Foundation

/// Compares a structured workout with its session piece by piece, as server/services/workoutComparison.ts does.
///
/// The planned steps are laid over the session in order, choosing the cut points that fit best. A cut costs
/// nothing where a recording ended, the watch changed step or the athlete pressed the lap button, so those win
/// whenever they make sense. Without them, the cuts fall where pace changes.
nonisolated enum LocalWorkoutComparison {
    private typealias Analytics = LocalHealthAnalytics
    private typealias Kind = WorkoutComparison.Kind

    private struct PlannedStep {
        var step: WorkoutStep
        var kind: Kind
        /// Repeats of one step share a row.
        var row: String
        var block: Int?
        var round: Int?
        var isOptional = false

        var goal: Double? { step.durationSeconds ?? step.distanceMeters }
        func isSameRepeat(as other: PlannedStep) -> Bool { block == other.block && round == other.round }
    }

    private enum Mark { case recording, lap }

    /// A place the session could be cut, with running totals up to it.
    private struct CutPoint {
        var seconds = 0.0
        var meters = 0.0
        var heartbeats = 0.0
        var heartSeconds = 0.0
        /// Squared speed times seconds, for how uneven the pace between two points was.
        var energy = 0.0
        /// Why a cut here is likely.
        var mark: Mark?
        /// Marks before this point, so a stretch can tell how many it runs through.
        var recordingsBefore = 0
        var lapsBefore = 0
        /// The recording has its own laps or steps, so other cuts in it are unlikely.
        var hasLaps = false

        // Two unmarked cuts have to stay cheaper than dropping a repeat, or a rep with missed lap presses is left
        // out instead of found by its pace.
        var cutCost: Double { mark != nil ? 0 : hasLaps ? 3 : 0.3 }
    }

    private struct Placed {
        var step: PlannedStep
        var from: CutPoint
        var to: CutPoint

        var seconds: Double { to.seconds - from.seconds }
        var meters: Double { to.meters - from.meters }
        var speed: Double { meters / seconds }

        var piece: WorkoutComparison.Piece {
            let heartSeconds = to.heartSeconds - from.heartSeconds
            return WorkoutComparison.Piece(
                durationSeconds: seconds.rounded(), distanceMeters: meters.rounded(), averageSpeedMps: seconds > 0 ? speed : 0,
                averageHeartrate: heartSeconds > 0 ? ((to.heartbeats - from.heartbeats) / heartSeconds).rounded() : nil
            )
        }
    }

    /// Nil when the steps can't be told apart. `runs` are in the order they were run, and `recordings` are what
    /// Health has of them, by run.
    static func compare(
        _ structure: WorkoutStructure, runs: [SyncedRun], recordings: [String: HealthWorkoutUpload], treadmill: Bool
    ) -> WorkoutComparison? {
        guard !runs.isEmpty else { return nil }
        let steps = flatten(structure)
        let points = cutPoints(runs, recordings)
        guard let end = points.last, end.seconds > 0 else { return nil }
        // The belt speed can't be held against the pace a watch guesses on a treadmill.
        let toFind = !treadmill ? steps : steps.map { step in
            var step = step
            (step.step.minSpeedMps, step.step.maxSpeedMps) = (nil, nil)
            return step
        }
        guard let placed = findSteps(points, toFind) else { return nil }

        var rows: [String] = []
        var results: [String: WorkoutComparison.Step] = [:]
        for step in steps where !step.isOptional {
            if results[step.row] != nil {
                results[step.row]?.planned.repeat? += 1
            } else {
                var planned = step.step
                (planned.repeat, planned.purpose) = (1, nil)
                rows.append(step.row)
                results[step.row] = WorkoutComparison.Step(kind: step.kind, planned: planned, pieces: [], completed: 0)
            }
        }
        for item in placed {
            guard var row = results[item.step.row] else { continue }
            let piece = item.piece
            row.pieces.append(piece)
            let actual = item.step.step.durationSeconds != nil ? piece.durationSeconds : piece.distanceMeters
            if actual >= (item.step.goal ?? 0) * 0.8 {
                if row.completed < row.planned.repeat ?? 1 { row.completed += 1 } else { row.optionalCompleted = (row.optionalCompleted ?? 0) + 1 }
            }
            results[item.step.row] = row
        }
        return WorkoutComparison(
            steps: rows.compactMap { results[$0] }.map { row in
                var row = row
                row.average = average(of: row.pieces)
                return row
            },
            estimated: placed.contains { $0.step.kind == .work && ($0.from.mark == nil || $0.to.mark == nil) },
            treadmill: treadmill ? true : nil
        )
    }

    private static func average(of pieces: [WorkoutComparison.Piece]) -> WorkoutComparison.Piece? {
        guard !pieces.isEmpty else { return nil }
        let seconds = pieces.reduce(0) { $0 + $1.durationSeconds }
        let meters = pieces.reduce(0) { $0 + $1.distanceMeters }
        let withHeartRate = pieces.filter { ($0.averageHeartrate ?? 0) > 0 }
        let heartSeconds = withHeartRate.reduce(0) { $0 + $1.durationSeconds }
        return WorkoutComparison.Piece(
            durationSeconds: (seconds / Double(pieces.count)).rounded(), distanceMeters: (meters / Double(pieces.count)).rounded(),
            averageSpeedMps: seconds > 0 ? meters / seconds : 0,
            averageHeartrate: heartSeconds > 0
                ? (withHeartRate.reduce(0) { $0 + ($1.averageHeartrate ?? 0) * $1.durationSeconds } / heartSeconds).rounded() : nil
        )
    }

    /// Every step in the order it's done, with the optional repeats.
    private static func flatten(_ structure: WorkoutStructure) -> [PlannedStep] {
        var steps: [PlannedStep] = []
        if let warmup = structure.warmup { steps.append(PlannedStep(step: warmup, kind: .warmup, row: "warmup")) }
        for (blockIndex, block) in structure.blocks.enumerated() {
            for round in 0..<max(0, block.repeat + (block.optional?.repeat ?? 0)) {
                for (stepIndex, step) in block.steps.enumerated() {
                    steps.append(PlannedStep(
                        step: step, kind: step.purpose == "recovery" ? .recovery : .work, row: "\(blockIndex).\(stepIndex)",
                        block: blockIndex, round: round, isOptional: round >= block.repeat
                    ))
                }
            }
        }
        if let cooldown = structure.cooldown { steps.append(PlannedStep(step: cooldown, kind: .cooldown, row: "cooldown")) }
        return steps
    }

    // MARK: The session

    private struct Sample {
        var seconds: Double
        var meters: Double
        var heartRate: Double?
        var endsLap = false
    }

    /// Offsets where the athlete or the watch's workout moved on, leaving out automatic mile and km laps.
    private static func deliberateMarks(_ recording: HealthWorkoutUpload) -> [Double] {
        let windows = Analytics.lapWindows(recording)
        guard windows.count >= 2 else { return [] }
        if windows[0].kind != "activity" {
            if windows.contains(where: { $0.unit != nil }) { return [] }
            let distance = Analytics.distanceSeries(recording)
            let full = windows.dropLast()
            let automatic = full.count { window in
                let meters = (Analytics.interpolate(distance, at: window.to) ?? 0) - (Analytics.interpolate(distance, at: window.from) ?? 0)
                return abs(meters - 1000) < 50 || abs(meters - 1609.344) < 80
            }
            if automatic * 2 > full.count { return [] }
        }
        return windows.flatMap { [$0.from, $0.to] }
    }

    /// Distance over time. Some apps, such as Runna, only give the distance of each step.
    private static func distance(of recording: HealthWorkoutUpload) -> [LocalHealthAnalytics.SeriesPoint] {
        let recorded = Analytics.distanceSeries(recording)
        guard recorded.count < 2, let start = DateFormatting.parseTimestamp(recording.startDate) else { return recorded }
        let steps = (recording.activities ?? []).compactMap { step in
            DateFormatting.parseTimestamp(step.start).map { (start: $0.timeIntervalSince(start), meters: step.distanceMeters) }
        }.sorted { $0.start < $1.start }
        guard steps.count >= 2, steps.allSatisfy({ $0.meters != nil }) else { return recorded }
        var meters = 0.0
        var points = [Analytics.SeriesPoint(time: 0, value: 0)]
        for (index, step) in steps.enumerated() {
            meters += step.meters ?? 0
            let end = index + 1 < steps.count ? steps[index + 1].start : Analytics.elapsedSeconds(recording)
            points.append(Analytics.SeriesPoint(time: end, value: meters))
        }
        return points
    }

    /// A run cut into short samples: every few seconds from Apple Health, else its splits.
    private static func samples(of run: SyncedRun, _ recording: HealthWorkoutUpload?) -> (samples: [Sample], hasLaps: Bool) {
        var samples: [Sample] = []
        var hasLaps = false
        let distance = recording.map(distance(of:)) ?? []
        if let recording, distance.count >= 2 {
            let elapsed = Analytics.elapsedSeconds(recording)
            let pauses = Analytics.pauses(recording)
            let heartRate = Analytics.sorted(recording.series?.heartRate)
            let marks = Set(deliberateMarks(recording).filter { $0 > 0 && $0 < elapsed })
            hasLaps = !marks.isEmpty
            var from = 0.0
            for to in (Array(marks) + [elapsed] + Array(stride(from: 5, to: elapsed, by: 5))).sorted() {
                if to > from {
                    let covered = (Analytics.interpolate(distance, at: to) ?? 0) - (Analytics.interpolate(distance, at: from) ?? 0)
                    samples.append(Sample(
                        seconds: to - from - Analytics.pausedSeconds(pauses, from: from, to: to), meters: max(0, covered),
                        heartRate: Analytics.mean(heartRate, from: from, to: to)
                    ))
                    from = to
                }
                if marks.contains(to), !samples.isEmpty { samples[samples.count - 1].endsLap = true }
            }
        } else {
            samples = (run.splits ?? []).map { split in
                Sample(
                    seconds: split.averageSpeedMps > 0 ? split.distanceMeters / split.averageSpeedMps : split.elapsedSeconds,
                    meters: split.distanceMeters, heartRate: split.averageHeartrate ?? run.averageHeartrate
                )
            }
        }
        let seconds = samples.reduce(0) { $0 + $1.seconds }
        let meters = samples.reduce(0) { $0 + $1.meters }
        guard seconds > 0, meters > 0 else {
            return ([Sample(seconds: run.movingTimeSeconds, meters: run.distanceMeters, heartRate: run.averageHeartrate)], false)
        }
        // The run's own totals win: they carry the athlete's corrections.
        for index in samples.indices {
            samples[index].seconds *= run.movingTimeSeconds / seconds
            samples[index].meters *= run.distanceMeters / meters
        }
        return (samples, hasLaps)
    }

    private static func cutPoints(_ runs: [SyncedRun], _ recordings: [String: HealthWorkoutUpload]) -> [CutPoint] {
        var points: [CutPoint] = []
        for run in runs {
            let (samples, hasLaps) = samples(of: run, recordings[run.id])
            if points.isEmpty { points.append(CutPoint(mark: .recording, hasLaps: hasLaps)) }
            for (index, sample) in samples.enumerated() {
                var point = points[points.count - 1]
                if point.mark == .recording { point.recordingsBefore += 1 }
                if point.mark == .lap { point.lapsBefore += 1 }
                point.seconds += sample.seconds
                point.meters += sample.meters
                if let heartRate = sample.heartRate, heartRate > 0 {
                    point.heartbeats += heartRate * sample.seconds
                    point.heartSeconds += sample.seconds
                }
                if sample.seconds > 0 { point.energy += sample.meters * sample.meters / sample.seconds }
                point.mark = index == samples.count - 1 ? .recording : sample.endsLap ? .lap : nil
                point.hasLaps = hasLaps
                points.append(point)
            }
        }
        return points
    }

    // MARK: Placing the steps

    /// How far a stretch may be from its goal, as a share of it, before it starts to count against the fit.
    private static func tolerance(_ kind: Kind) -> Double {
        switch kind {
        case .warmup: 0.35
        case .recovery: 0.3
        case .cooldown: 0.5
        case .work, .other: 0.1
        }
    }

    private static func skipCost(_ kind: Kind) -> Double {
        switch kind {
        case .warmup: 8
        case .recovery: 5
        case .cooldown: 4
        case .work, .other: 10
        }
    }

    private static func stretchCost(_ a: CutPoint, _ b: CutPoint, _ step: PlannedStep, sessionSpeed: Double) -> Double {
        let (seconds, meters) = (b.seconds - a.seconds, b.meters - a.meters)
        guard seconds >= 5 else { return .infinity }
        let actual = step.step.durationSeconds != nil ? seconds : meters
        var cost = 0.0
        if let goal = step.goal, goal > 0 {
            // Watch warm-ups wait for the athlete to start the first rep, so running over the planned time is normal.
            let isMarkedWarmup = step.kind == .warmup && b.mark != nil
            if actual < goal * 0.3 || actual > goal * (isMarkedWarmup ? 6 : 3) { return .infinity }
            let tolerance = isMarkedWarmup && actual > goal ? 0.9 : tolerance(step.kind)
            cost += min(30, pow(log(actual / goal) / tolerance, 2))
        }

        // One step is run at one pace, so a stretch that mixes paces probably covers two of them.
        let speed = meters / seconds
        let unevenness = max(0, b.energy - a.energy - meters * speed)
        let trusted = a.hasLaps && b.hasLaps ? 0.3 : 1
        cost += trusted * unevenness / (pow(0.12 * sessionSpeed, 2) * 120)

        let faster = log(max(speed, 0.1) / sessionSpeed)
        if step.kind == .work {
            let tooSlow = step.step.minSpeedMps.map { log($0 / max(speed, 0.1)) } ?? -faster
            cost += trusted * min(8, pow(max(0, tooSlow) / 0.1, 2))
        } else if step.kind == .recovery {
            cost += trusted * min(8, pow(max(0, faster) / 0.1, 2))
        }

        let laps = b.lapsBefore - a.lapsBefore - (a.mark == .lap ? 1 : 0)
        let recordings = b.recordingsBefore - a.recordingsBefore - (a.mark == .recording ? 1 : 0)
        return cost + Double(laps) * 1.5 + Double(recordings) * 4
    }

    /// Where a repeat or set that starts at each step ends. Dropping one whole is one decision, not several, and
    /// leaving out a repeat that was optional is as likely as running it.
    private static func droppable(_ steps: [PlannedStep]) -> [[(to: Int, cost: Double)]] {
        steps.indices.map { from in
            let step = steps[from]
            if step.block == nil || (from > 0 && steps[from - 1].isSameRepeat(as: step)) { return [] }
            func end(_ isSame: (PlannedStep) -> Bool) -> Int { steps[from...].firstIndex { !isSame($0) } ?? steps.count }
            return [
                (end { $0.isSameRepeat(as: step) }, step.isOptional ? 1 : 7),
                (end { $0.block == step.block }, step.isOptional ? 1 : 9),
            ]
        }
    }

    /// Lays the steps over the session in order. Steps can be skipped, and a little can be left over at the end.
    private static func placeSteps(_ points: [CutPoint], _ steps: [PlannedStep]) -> [Placed] {
        let (count, end) = (points.count, points.count - 1)
        let sessionSpeed = points[end].meters / points[end].seconds
        let drops = droppable(steps)
        // best[s][i]: the cheapest way to have dealt with the first s steps and be standing at point i.
        // cameFrom[s][i]: the step and point before that. The same point means the steps between were skipped.
        var best = Array(repeating: Array(repeating: Double.infinity, count: count), count: steps.count + 1)
        var cameFrom = Array(repeating: Array(repeating: (step: 0, point: 0), count: count), count: steps.count + 1)
        func reach(_ step: Int, _ point: Int, _ cost: Double, from: (step: Int, point: Int)) {
            if cost < best[step][point] {
                best[step][point] = cost
                cameFrom[step][point] = from
            }
        }
        best[0][0] = 0
        for (s, step) in steps.enumerated() {
            // A last recovery is often left out or run into the cooldown (including before optional reps).
            let isLastRecovery = step.kind == .recovery && !steps[s...].contains { $0.kind == .work && !$0.isOptional }
            let skip = isLastRecovery ? 1 : skipCost(step.kind)
            for i in 0...end {
                let soFar = best[s][i]
                guard soFar < .infinity else { continue }
                reach(s + 1, i, soFar + skip, from: (s, i))
                for drop in drops[s] { reach(drop.to, i, soFar + drop.cost, from: (s, i)) }
                guard i < end else { continue }
                for k in (i + 1)...end {
                    if let goal = step.goal, goal > 0 {
                        let covered = step.step.durationSeconds != nil ? points[k].seconds - points[i].seconds : points[k].meters - points[i].meters
                        if covered > goal * (step.kind == .warmup ? 6 : 3) { break }
                    }
                    let cost = soFar + points[k].cutCost + stretchCost(points[i], points[k], step, sessionSpeed: sessionSpeed)
                    reach(s + 1, k, cost, from: (s, i))
                }
            }
        }

        var (at, bestTotal) = (0, Double.infinity)
        for i in 0...end {
            let leftOver = points[end].seconds - points[i].seconds
            let total = best[steps.count][i] + (leftOver > 0 ? 3 + leftOver / 60 : 0)
            if total < bestTotal { (at, bestTotal) = (i, total) }
        }
        var placed: [Placed] = []
        var s = steps.count
        while s > 0 {
            let from = cameFrom[s][at]
            if from.point != at { placed.append(Placed(step: steps[from.step], from: points[from.point], to: points[at])) }
            (s, at) = (from.step, from.point)
        }
        return placed.reversed()
    }

    /// Whether a rep really stands out, or a step was just laid over easy running.
    private static func isRealRep(_ index: Int, in placed: [Placed]) -> Bool {
        let rep = placed[index]
        let actual = rep.step.step.durationSeconds != nil ? rep.seconds : rep.meters
        let miss = rep.step.goal.map { $0 > 0 ? abs(log(actual / $0)) : 0 } ?? 0
        // The athlete or watch marked both ends, so a short, slow or uphill rep still counts.
        if rep.from.mark != nil, rep.to.mark != nil { return miss < 0.5 }
        if miss > 0.2 { return false }
        let neighbors = [index - 1, index + 1].filter(placed.indices.contains).map { placed[$0] }.filter { $0.step.kind != .work }
        return !neighbors.isEmpty && neighbors.allSatisfy { rep.speed > $0.speed * 1.07 }
    }

    /// Places the steps, then drops the repeats that turn out not to be real and tries again, so a rep that was
    /// never run isn't made up from easy running. Nil when less than half the hard parts are left.
    private static func findSteps(_ points: [CutPoint], _ planned: [PlannedStep]) -> [Placed]? {
        let hardParts = planned.count { $0.kind == .work && !$0.isOptional }
        var steps = planned
        while true {
            let placed = placeSteps(points, steps)
            let reps = placed.indices.filter { placed[$0].step.kind == .work }
            if reps.isEmpty || reps.count * 2 < hardParts { return nil }
            guard let unreal = reps.first(where: { !isRealRep($0, in: placed) }) else { return placed }
            steps.removeAll { $0.isSameRepeat(as: placed[unreal].step) }
        }
    }
}
