import Foundation

/// Reading a recording's series and marks. Mirrors server/services/healthAnalytics.ts, so a run looks the same
/// with and without a server.
nonisolated extension LocalHealthAnalytics {
    struct SeriesPoint: Sendable {
        /// Seconds since the workout started.
        var time: Double
        var value: Double
    }

    struct TimeWindow: Sendable {
        var from: Double
        var to: Double
        var kind = "segment"
        var unit: UnitPreference?
    }

    /// Longest gap (seconds) one sample is assumed to cover.
    private static let maxSampleSpan = 30.0

    static func rounded(_ value: Double, _ digits: Int = 0) -> Double {
        let factor = pow(10, Double(digits))
        return (value * factor).rounded() / factor
    }

    static func sorted(_ series: HealthSeriesPoints?) -> [SeriesPoint] {
        (series ?? []).filter { $0.count >= 2 && $0[0].isFinite && $0[1].isFinite }
            .map { SeriesPoint(time: $0[0], value: $0[1]) }
            .sorted { $0.time < $1.time }
    }

    /// Between the samples, and level before the first and after the last.
    static func interpolate(_ series: [SeriesPoint], at time: Double) -> Double? {
        guard let first = series.first, let last = series.last else { return nil }
        if time <= first.time { return first.value }
        if time >= last.time { return last.value }
        var (low, high) = (0, series.count - 1)
        while high - low > 1 {
            let mid = (low + high) / 2
            if series[mid].time <= time { low = mid } else { high = mid }
        }
        let (a, b) = (series[low], series[high])
        return a.time == b.time ? b.value : a.value + (b.value - a.value) * (time - a.time) / (b.time - a.time)
    }

    /// Weighted by time.
    static func mean(_ series: [SeriesPoint], from: Double, to: Double) -> Double? {
        guard !series.isEmpty, to > from else { return nil }
        var (weighted, total) = (0.0, 0.0)
        for (index, point) in series.enumerated() {
            if point.time >= to { break }
            let next = index + 1 < series.count ? series[index + 1].time : point.time + 5
            let end = min(point.time + min(next - point.time, maxSampleSpan), to)
            let start = max(point.time, from)
            if end > start {
                weighted += point.value * (end - start)
                total += end - start
            }
        }
        if total > 0 { return weighted / total }
        let inside = series.filter { $0.time >= from && $0.time <= to }.map(\.value)
        return inside.isEmpty ? nil : inside.reduce(0, +) / Double(inside.count)
    }

    /// Meters covered over time, worked out from speed when no distance was recorded.
    static func distanceSeries(_ workout: HealthWorkoutUpload) -> [SeriesPoint] {
        let distance = sorted(workout.series?.distance)
        if distance.count >= 2 { return distance }
        let speed = sorted(workout.series?.speed)
        guard speed.count >= 2 else { return [] }
        var total = 0.0
        var points = [SeriesPoint(time: speed[0].time, value: 0)]
        for (a, b) in zip(speed, speed.dropFirst()) {
            total += (a.value + b.value) / 2 * min(b.time - a.time, maxSampleSpan)
            points.append(SeriesPoint(time: b.time, value: total))
        }
        guard let meters = workout.distanceMeters, meters > 0, total > 0 else { return points }
        return points.map { SeriesPoint(time: $0.time, value: $0.value * meters / total) }
    }

    private static func offset(_ timestamp: String?, from start: Date) -> Double? {
        timestamp.flatMap(DateFormatting.parseTimestamp)?.timeIntervalSince(start)
    }

    static func elapsedSeconds(_ workout: HealthWorkoutUpload) -> Double {
        guard let start = DateFormatting.parseTimestamp(workout.startDate),
              let elapsed = offset(workout.endDate, from: start), elapsed > 0 else { return workout.durationSeconds }
        return elapsed
    }

    /// Pauses, by the athlete or automatic.
    static func pauses(_ workout: HealthWorkoutUpload) -> [TimeWindow] {
        guard let start = DateFormatting.parseTimestamp(workout.startDate) else { return [] }
        var windows: [TimeWindow] = []
        var pausedAt: Double?
        let events = (workout.events ?? []).compactMap { event in offset(event.start, from: start).map { (event.type, $0) } }
        for (type, time) in events.sorted(by: { $0.1 < $1.1 }) {
            switch type {
            case "pause", "motionPaused": pausedAt = pausedAt ?? time
            case "resume", "motionResumed":
                if let from = pausedAt, time > from { windows.append(TimeWindow(from: from, to: time)) }
                pausedAt = nil
            default: break
            }
        }
        let end = elapsedSeconds(workout)
        if let from = pausedAt, end > from { windows.append(TimeWindow(from: from, to: end)) }
        return windows
    }

    static func pausedSeconds(_ pauses: [TimeWindow], from: Double, to: Double) -> Double {
        pauses.reduce(0) { $0 + max(0, min($1.to, to) - max($1.from, from)) }
    }

    /// Climbing between two times, ignoring changes under 2 m as noise.
    private static func climb(_ altitude: [SeriesPoint], from: Double, to: Double) -> Double? {
        guard altitude.count >= 2, let first = interpolate(altitude, at: from), let last = interpolate(altitude, at: to) else { return nil }
        var (gain, anchor) = (0.0, first)
        for value in altitude.filter({ $0.time > from && $0.time < to }).map(\.value) + [last] where abs(value - anchor) >= 2 {
            gain += max(0, value - anchor)
            anchor = value
        }
        return gain
    }

    /// The highest average over 15 seconds, since a single sample can be a glitch.
    static func sustainedMaxHeartRate(_ series: HealthSeriesPoints?) -> Double? {
        let points = sorted(series)
        if points.count == 1 { return points[0].value }
        var best: Double?
        var (start, sum) = (0, 0.0)
        for (end, point) in points.enumerated() {
            sum += point.value
            while point.time - points[start].time > 15 {
                sum -= points[start].value
                start += 1
            }
            let count = end - start + 1
            if count >= 2 { best = max(best ?? 0, sum / Double(count)) }
        }
        return best
    }

    // MARK: Zones

    /// Time in each heart rate zone and the training load, leaving out pauses. Nil without a heart rate series.
    static func zoneSecondsAndLoad(_ workout: HealthWorkoutUpload, profile: HRProfile) -> (zones: [Double], trimp: Double)? {
        let heartRate = sorted(workout.series?.heartRate)
        guard heartRate.count >= 2 else { return nil }
        let (pauses, elapsed) = (pauses(workout), elapsedSeconds(workout))
        var zones = [0.0, 0, 0, 0, 0]
        var trimp = 0.0
        for (index, point) in heartRate.enumerated() {
            let next = index + 1 < heartRate.count ? heartRate[index + 1].time : min(point.time + 5, elapsed)
            let span = max(0, min(next - point.time, maxSampleSpan))
            guard span > 0, pausedSeconds(pauses, from: point.time, to: point.time + span) < span else { continue }
            zones[profile.zoneIndex(for: point.value)] += span
            trimp += profile.load(minutes: span / 60, heartRate: point.value)
        }
        return (zones.map { $0.rounded() }, rounded(trimp, 1))
    }

    // MARK: Laps

    /// Where the watch divided a workout: the steps of a custom workout, else the athlete's button marks, else
    /// segments or laps.
    static func lapWindows(_ workout: HealthWorkoutUpload) -> [TimeWindow] {
        guard let start = DateFormatting.parseTimestamp(workout.startDate) else { return [] }
        let elapsed = elapsedSeconds(workout)
        func between(_ instants: [Double], kind: String) -> [TimeWindow] {
            let bounds = [0] + instants + [elapsed]
            return zip(bounds, bounds.dropFirst()).map { TimeWindow(from: $0, to: $1, kind: kind) }.filter { $0.to - $0.from >= 5 }
        }

        var steps = (workout.activities ?? []).compactMap { activity -> TimeWindow? in
            guard let from = offset(activity.start, from: start),
                  let to = offset(activity.end, from: start) ?? activity.durationSeconds.map({ from + $0 }), to > from else { return nil }
            return TimeWindow(from: from, to: to, kind: "activity")
        }.sorted { $0.from < $1.from }
        // The watch sometimes ends a step when the whole workout ends. The next step's start is right.
        for index in steps.indices.dropLast() { steps[index].to = min(steps[index].to, steps[index + 1].from) }
        steps.removeAll { $0.to <= $0.from }
        if steps.count > 1 { return steps }

        let events = workout.events ?? []
        func instants(_ type: String) -> [Double] {
            events.filter { $0.type == type && $0.end == nil }.compactMap { offset($0.start, from: start) }
                .filter { $0 > 0 && $0 < elapsed }.sorted()
        }
        let marks = instants("marker")
        if !marks.isEmpty { return between(marks, kind: "lap") }

        for kind in ["segment", "lap"] {
            let ranged = events.filter { $0.type == kind }.compactMap { event -> TimeWindow? in
                guard let from = offset(event.start, from: start), let to = offset(event.end, from: start), to > from else { return nil }
                return TimeWindow(from: from, to: to, kind: kind)
            }.sorted { $0.from < $1.from }
            if ranged.count > 1 { return splitUnits(ranged) }
            let single = instants(kind)
            if !single.isEmpty { return between(single, kind: kind) }
        }
        return []
    }

    /// Apple Watch marks every kilometer and every mile, so a run has two rows of segments that overlap. The one
    /// with the shorter first segment is in kilometers.
    private static func splitUnits(_ windows: [TimeWindow]) -> [TimeWindow] {
        var rows: [[TimeWindow]] = []
        for window in windows {
            let gaps = rows.indices.map { (index: $0, gap: window.from - rows[$0][rows[$0].count - 1].to) }.filter { $0.gap >= -2 }
            if let nearest = gaps.min(by: { abs($0.gap) < abs($1.gap) }) { rows[nearest.index].append(window) } else { rows.append([window]) }
        }
        guard rows.count == 2 else { return windows }
        rows.sort { $0[0].to < $1[0].to }
        return zip(rows, [UnitPreference.km, .mi]).flatMap { row, unit in
            row.map { TimeWindow(from: $0.from, to: $0.to, kind: $0.kind, unit: unit) }
        }
    }

    static func buildLaps(from workout: HealthWorkoutUpload) -> [HealthLap] {
        let windows = lapWindows(workout).prefix(200)
        guard !windows.isEmpty else { return [] }
        let (heartRate, power, cadence) = (sorted(workout.series?.heartRate), sorted(workout.series?.power), sorted(workout.series?.cadence))
        let (altitude, distance, pauses) = (sorted(workout.series?.altitude), distanceSeries(workout), pauses(workout))
        // Each unit counts from 1.
        var counts: [UnitPreference?: Int] = [:]
        return windows.map { window in
            let (from, to) = (window.from, window.to)
            counts[window.unit, default: 0] += 1
            let moving = max(0, to - from - pausedSeconds(pauses, from: from, to: to))
            let meters = interpolate(distance, at: to).flatMap { end in interpolate(distance, at: from).map { end - $0 } }.flatMap { $0 > 0 ? $0 : nil }
            return HealthLap(
                index: counts[window.unit] ?? 1, kind: window.kind, unit: window.unit,
                startOffsetSeconds: from.rounded(), durationSeconds: moving.rounded(),
                distanceMeters: meters.map { rounded($0, 1) },
                averageSpeedMps: moving > 0 ? meters.map { rounded($0 / moving, 3) } : nil,
                averageHeartrate: mean(heartRate, from: from, to: to).map { rounded($0, 1) },
                maxHeartrate: heartRate.filter { $0.time >= from && $0.time <= to }.map(\.value).max()?.rounded(),
                averagePowerWatts: mean(power, from: from, to: to)?.rounded(),
                averageCadenceSpm: mean(cadence, from: from, to: to).map { rounded($0, 1) },
                elevationGainMeters: climb(altitude, from: from, to: to).map { rounded($0, 1) }
            )
        }
    }
}
