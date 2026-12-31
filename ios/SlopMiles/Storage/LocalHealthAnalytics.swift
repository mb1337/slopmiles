import Foundation

/// Pure Swift running physiology, VDOT, TRIMP load, HR zones, splits, and workout comparison math
/// powering the local-first iOS database (no JavaScriptCore required).
nonisolated enum LocalHealthAnalytics {
    // MARK: - VDOT (Daniels-Gilbert)

    static let standardDistances: [(label: String, meters: Double)] = [
        ("5K", 5_000),
        ("10K", 10_000),
        ("Half Marathon", 21_097.5),
        ("Marathon", 42_195),
    ]

    /// Velocity (m/min) to VO2 cost (ml/kg/min).
    static func vo2Cost(velocityMPerMin v: Double) -> Double {
        -4.60 + 0.182258 * v + 0.000104 * v * v
    }

    /// Fraction of VO2max sustainable for `minutes`.
    static func percentMax(minutes t: Double) -> Double {
        0.8 + 0.1894393 * exp(-0.012778 * t) + 0.2989558 * exp(-0.1932605 * t)
    }

    /// Computes VDOT from distance (meters) and duration (seconds).
    static func vdot(distanceMeters: Double, durationSeconds: Double) -> Double? {
        guard distanceMeters >= 400, durationSeconds >= 60 else { return nil }
        let minutes = durationSeconds / 60.0
        let v = distanceMeters / minutes
        let pct = percentMax(minutes: minutes)
        guard pct > 0 else { return nil }
        let raw = vo2Cost(velocityMPerMin: v) / pct
        guard raw.isFinite, raw >= 20, raw <= 90 else { return nil }
        return (raw * 10).rounded() / 10
    }

    /// Predicts finish time in seconds for `distanceMeters` at a given `vdot` via binary search.
    static func predictSeconds(vdot target: Double, distanceMeters: Double) -> Double? {
        guard target >= 20, target <= 90, distanceMeters >= 400 else { return nil }
        var lo = distanceMeters / 8.0 // ~125s/km upper speed bound
        var hi = distanceMeters / 1.0 // 1 m/s lower speed bound
        for _ in 0..<48 {
            let mid = (lo + hi) / 2.0
            let mins = mid / 60.0
            let est = vo2Cost(velocityMPerMin: distanceMeters / mins) / percentMax(minutes: mins)
            if est > target {
                lo = mid
            } else {
                hi = mid
            }
        }
        return ((lo + hi) / 2.0).rounded()
    }

    static func predictions(for vdot: Double) -> [RacePrediction] {
        standardDistances.compactMap { item in
            guard let seconds = predictSeconds(vdot: vdot, distanceMeters: item.meters) else { return nil }
            return RacePrediction(label: item.label, distanceMeters: item.meters, seconds: seconds)
        }
    }

    static func parseRaceDistanceMeters(_ label: String) -> Double? {
        let lower = label.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if lower.contains("half") || lower == "hm" || lower == "13.1" { return 21_097.5 }
        if lower.contains("marathon") || lower == "26.2" { return 42_195 }
        if lower == "5k" || lower == "5 km" { return 5_000 }
        if lower == "10k" || lower == "10 km" { return 10_000 }
        if lower == "15k" || lower == "15 km" { return 15_000 }
        if lower == "50k" || lower == "50 km" { return 50_000 }
        if lower == "10 mi" || lower == "10 mile" || lower == "10 miles" { return 16_093.44 }
        if lower == "mile" || lower == "1 mi" || lower == "1 mile" { return 1_609.344 }
        if let m = lower.firstMatch(of: /^(\d+(?:\.\d+)?)\s*(k|km)$/), let v = Double(m.1) { return v * 1_000 }
        if let m = lower.firstMatch(of: /^(\d+(?:\.\d+)?)\s*(mi|mile|miles)$/), let v = Double(m.1) { return v * 1_609.344 }
        if let m = lower.firstMatch(of: /^(\d+(?:\.\d+)?)\s*m$/), let v = Double(m.1) { return v }
        return nil
    }

    static func parseDurationSeconds(_ text: String?) -> Double? {
        guard let raw = text?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else { return nil }
        let parts = raw.split(separator: ":").compactMap { Double($0) }
        if parts.count == 2 { return parts[0] * 60 + parts[1] }
        if parts.count == 3 { return parts[0] * 3600 + parts[1] * 60 + parts[2] }
        return nil
    }

    static func formatFinishTime(_ seconds: Double) -> String {
        let total = Int(seconds.rounded())
        let h = total / 3600
        let m = (total % 3600) / 60
        let s = total % 60
        if h > 0 { return String(format: "%d:%02d:%02d", h, m, s) }
        return String(format: "%d:%02d", m, s)
    }

    // MARK: - Heart Rate Zones & TRIMP

    struct HRProfile: Sendable {
        var maxHR: Double
        var restingHR: Double
        var zones: [FitnessHealth.HeartRateZone]

        static func build(
            runs: [SyncedRun],
            dailyMetrics: [HealthDailyUpload],
            characteristics: HealthCharacteristicsUpload?
        ) -> HRProfile {
            var observedMax = runs.compactMap(\.maxHeartrate).filter { $0 >= 130 && $0 <= 230 }.max() ?? 0
            if observedMax == 0, let dob = characteristics?.dateOfBirth, let year = Int(dob.prefix(4)) {
                let currentYear = Calendar(identifier: .gregorian).component(.year, from: .now)
                let age = max(16, min(90, currentYear - year))
                observedMax = max(150, 208.0 - 0.7 * Double(age))
            }
            let maxHR = max(165, observedMax > 0 ? observedMax : 190)

            let recentResting = dailyMetrics.suffix(60).compactMap(\.restingHeartRate).filter { $0 >= 32 && $0 <= 110 }
            let restingHR: Double
            if !recentResting.isEmpty {
                let sorted = recentResting.sorted()
                restingHR = sorted[sorted.count / 2]
            } else {
                restingHR = 55
            }

            let hrr = max(60, maxHR - restingHR)
            // 5-zone Karvonen thresholds: 50-60%, 60-70%, 70-80%, 80-90%, 90-100% HRR
            let bounds: [(Int, Double, Double)] = [
                (1, 0.00, 0.60),
                (2, 0.60, 0.70),
                (3, 0.70, 0.80),
                (4, 0.80, 0.90),
                (5, 0.90, 1.00),
            ]
            let zones = bounds.map { z, lo, hi in
                FitnessHealth.HeartRateZone(
                    zone: z,
                    minBpm: z == 1 ? 0 : Int((restingHR + hrr * lo).rounded()),
                    maxBpm: z == 5 ? Int(maxHR.rounded()) : Int((restingHR + hrr * hi).rounded()) - 1
                )
            }
            return HRProfile(maxHR: maxHR, restingHR: restingHR, zones: zones)
        }

        func zoneIndex(for bpm: Double) -> Int {
            for (idx, zone) in zones.enumerated() {
                if bpm <= Double(zone.maxBpm) || idx == zones.count - 1 {
                    return idx
                }
            }
            return 0
        }

        func trimp(durationSeconds: Double, averageHR: Double?) -> Double {
            guard durationSeconds > 0 else { return 0 }
            let minutes = durationSeconds / 60.0
            guard let hr = averageHR, hr > restingHR else {
                return (minutes * 0.8).rounded()
            }
            let hrr = max(60, maxHR - restingHR)
            let fraction = max(0, min(1.05, (hr - restingHR) / hrr))
            let raw = minutes * fraction * 0.64 * exp(1.92 * fraction)
            return (raw * 10).rounded() / 10
        }
    }

    // MARK: - Project HealthWorkoutUpload -> SyncedRun

    static func isRunActivity(_ activityType: String) -> Bool {
        let t = activityType.lowercased()
        return t == "running" || t == "run" || t == "trailrunning" || t == "treadmill"
    }

    static func isStrengthActivity(_ activityType: String) -> Bool {
        let t = activityType.lowercased()
        return t.contains("strength") || t.contains("coretraining") || t == "core"
    }

    static func projectRun(
        from upload: HealthWorkoutUpload,
        source: String = "apple_health",
        hrProfile: HRProfile,
        fallbackTimeZone: TimeZone
    ) -> SyncedRun {
        let tz = upload.timeZone.flatMap(TimeZone.init(identifier:)) ?? fallbackTimeZone
        let start = DateFormatting.parseTimestamp(upload.startDate) ?? .now
        let startDateLocal = DateFormatting.dayString(from: start, in: tz)
            + "T"
            + DateFormatting.timeString(from: start, in: tz)
            + ":00Z"

        let distance = max(0, upload.distanceMeters ?? 0)
        let moving = max(1, upload.durationSeconds)
        let elapsed = max(moving, (DateFormatting.parseTimestamp(upload.endDate)?.timeIntervalSince(start) ?? moving))
        let avgSpeed = upload.stats?.runningSpeed?.avg ?? (distance > 0 ? distance / moving : 0)
        let avgHR = upload.stats?.heartRate?.avg
        let maxHR = upload.stats?.heartRate?.max
        let minHR = upload.stats?.heartRate?.min

        let hrZones = computeZoneSeconds(series: upload.series?.heartRate, durationSeconds: moving, averageHR: avgHR, profile: hrProfile)
        let trimp = hrProfile.trimp(durationSeconds: moving, averageHR: avgHR)
        let kmSplits = buildSplits(from: upload.series, splitMeters: 1000, totalDistance: distance, totalSeconds: moving, avgHR: avgHR)
        let miSplits = buildSplits(from: upload.series, splitMeters: 1609.344, totalDistance: distance, totalSeconds: moving, avgHR: avgHR)
        let decoupling = computeDecoupling(series: upload.series, isIndoor: upload.isIndoor == true, durationSeconds: moving, hrZones: hrZones)
        let laps = buildLaps(from: upload)

        let title: String
        if let adHoc = upload.adHocWorkout?.title, !adHoc.isEmpty {
            title = adHoc
        } else if upload.isIndoor == true {
            title = String(localized: "Indoor Run")
        } else {
            let hour = Calendar(identifier: .gregorian).dateComponents(in: tz, from: start).hour ?? 9
            switch hour {
            case 4..<11: title = String(localized: "Morning Run")
            case 11..<14: title = String(localized: "Lunch Run")
            case 14..<18: title = String(localized: "Afternoon Run")
            default: title = String(localized: "Evening Run")
            }
        }

        let summary = HealthRunSummary(
            activityType: upload.activityType,
            isIndoor: upload.isIndoor,
            sourceName: upload.sourceName,
            deviceName: upload.deviceName,
            activeEnergyKcal: upload.activeEnergyKcal,
            effortScore: upload.effortScore,
            estimatedEffortScore: upload.estimatedEffortScore,
            temperatureC: upload.temperatureC,
            humidityPercent: upload.humidityPercent,
            minHeartrate: minHR,
            heartRateRecoveryBpm: upload.heartRateRecoveryBpm,
            averagePowerWatts: upload.stats?.runningPower?.avg,
            maxPowerWatts: upload.stats?.runningPower?.max,
            averageStrideLengthMeters: upload.stats?.strideLength?.avg,
            averageVerticalOscillationCm: upload.stats?.verticalOscillation?.avg,
            averageGroundContactTimeMs: upload.stats?.groundContactTime?.avg,
            hrZoneSeconds: hrZones,
            aerobicDecouplingPct: decoupling,
            trimp: trimp,
            laps: laps.isEmpty ? nil : laps,
            hasSeries: upload.series != nil ? true : nil
        )

        let cadence: Double? = {
            if let steps = upload.stats?.stepCount?.sum, moving > 60 {
                return ((steps / (moving / 60.0)) * 10).rounded() / 10
            }
            return nil
        }()

        return SyncedRun(
            id: upload.id,
            name: title,
            sportType: upload.isIndoor == true ? "VirtualRun" : "Run",
            startDate: upload.startDate,
            startDateLocal: startDateLocal,
            distanceMeters: distance,
            movingTimeSeconds: moving,
            elapsedTimeSeconds: elapsed,
            totalElevationGainMeters: upload.elevationAscendedMeters ?? 0,
            averageSpeedMps: avgSpeed,
            maxSpeedMps: upload.stats?.runningSpeed?.max,
            averageHeartrate: avgHR,
            maxHeartrate: maxHR,
            averageCadence: cadence,
            description: nil,
            perceivedExertion: upload.effortScore ?? upload.estimatedEffortScore,
            splits: kmSplits.isEmpty ? nil : kmSplits,
            mileSplits: miSplits.isEmpty ? nil : miSplits,
            source: source,
            correction: nil,
            notes: nil,
            isIndoor: upload.isIndoor,
            shoeId: nil,
            health: summary,
            adHocWorkout: upload.adHocWorkout
        )
    }

    private static func computeZoneSeconds(
        series: HealthSeriesPoints?,
        durationSeconds: Double,
        averageHR: Double?,
        profile: HRProfile
    ) -> [Double]? {
        if let series, series.count >= 2 {
            var buckets = [0.0, 0.0, 0.0, 0.0, 0.0]
            for idx in 1..<series.count {
                guard series[idx - 1].count >= 2, series[idx].count >= 2 else { continue }
                let dt = max(0, min(60, series[idx][0] - series[idx - 1][0]))
                let hr = (series[idx - 1][1] + series[idx][1]) / 2.0
                guard hr > 40 else { continue }
                buckets[profile.zoneIndex(for: hr)] += dt
            }
            if buckets.reduce(0, +) > 0 {
                return buckets.map { $0.rounded() }
            }
        }
        guard let avg = averageHR, avg > 40 else { return nil }
        var buckets = [0.0, 0.0, 0.0, 0.0, 0.0]
        buckets[profile.zoneIndex(for: avg)] = durationSeconds.rounded()
        return buckets
    }

    private static func buildSplits(
        from series: HealthWorkoutUpload.Series?,
        splitMeters: Double,
        totalDistance: Double,
        totalSeconds: Double,
        avgHR: Double?
    ) -> [RunSplit] {
        guard let distPoints = series?.distance, distPoints.count >= 2, totalDistance >= splitMeters * 0.5 else {
            return []
        }
        let hrPoints = series?.heartRate ?? []
        let altPoints = series?.altitude ?? []

        var splits: [RunSplit] = []
        var splitIndex = 1
        var prevTime = 0.0
        var prevDist = 0.0
        var target = splitMeters

        func avgValue(in points: HealthSeriesPoints, from t0: Double, to t1: Double) -> Double? {
            let slice = points.filter { $0.count >= 2 && $0[0] >= t0 && $0[0] <= t1 }
            guard !slice.isEmpty else { return nil }
            return slice.reduce(0.0) { $0 + $1[1] } / Double(slice.count)
        }

        func elevationStats(from t0: Double, to t1: Double) -> (diff: Double?, gain: Double?) {
            let slice = altPoints.filter { $0.count >= 2 && $0[0] >= t0 && $0[0] <= t1 }
            guard slice.count >= 2 else { return (nil, nil) }
            let diff = slice.last![1] - slice.first![1]
            var gain = 0.0
            for i in 1..<slice.count {
                let d = slice[i][1] - slice[i - 1][1]
                if d > 0 { gain += d }
            }
            return ((diff * 10).rounded() / 10, (gain * 10).rounded() / 10)
        }

        for point in distPoints where point.count >= 2 {
            let t = point[0]
            let d = point[1]
            while d >= target {
                let dt = max(1, t - prevTime)
                let segDist = target - prevDist
                let elev = elevationStats(from: prevTime, to: t)
                splits.append(RunSplit(
                    splitNumber: splitIndex,
                    distanceMeters: segDist.rounded(),
                    elapsedSeconds: dt.rounded(),
                    averageSpeedMps: segDist / dt,
                    elevationDiffMeters: elev.diff,
                    elevationGainMeters: elev.gain,
                    averageHeartrate: avgValue(in: hrPoints, from: prevTime, to: t) ?? avgHR
                ))
                splitIndex += 1
                prevTime = t
                prevDist = target
                target += splitMeters
            }
        }
        let remDist = totalDistance - prevDist
        let remTime = max(1, totalSeconds - prevTime)
        if remDist >= 50 {
            let elev = elevationStats(from: prevTime, to: totalSeconds)
            splits.append(RunSplit(
                splitNumber: splitIndex,
                distanceMeters: remDist.rounded(),
                elapsedSeconds: remTime.rounded(),
                averageSpeedMps: remDist / remTime,
                elevationDiffMeters: elev.diff,
                elevationGainMeters: elev.gain,
                averageHeartrate: avgValue(in: hrPoints, from: prevTime, to: totalSeconds) ?? avgHR
            ))
        }
        return splits
    }

    private static func computeDecoupling(
        series: HealthWorkoutUpload.Series?,
        isIndoor: Bool,
        durationSeconds: Double,
        hrZones: [Double]?
    ) -> Double? {
        guard !isIndoor, durationSeconds >= 45 * 60,
              let hrZones, hrZones.count >= 5 else { return nil }
        let totalZ = hrZones.reduce(0, +)
        guard totalZ > 0, (hrZones[0] + hrZones[1]) / totalZ >= 0.70 else { return nil }
        guard let hr = series?.heartRate, let speed = series?.speed, hr.count >= 20, speed.count >= 20 else { return nil }
        let mid = durationSeconds / 2.0
        func ef(from t0: Double, to t1: Double) -> Double? {
            let hSlice = hr.filter { $0.count >= 2 && $0[0] >= t0 && $0[0] < t1 }
            let sSlice = speed.filter { $0.count >= 2 && $0[0] >= t0 && $0[0] < t1 }
            guard !hSlice.isEmpty, !sSlice.isEmpty else { return nil }
            let avgH = hSlice.reduce(0.0) { $0 + $1[1] } / Double(hSlice.count)
            let avgS = sSlice.reduce(0.0) { $0 + $1[1] } / Double(sSlice.count)
            guard avgH > 60, avgS > 0.5 else { return nil }
            return (avgS * 60.0) / avgH
        }
        guard let ef1 = ef(from: 600, to: mid), let ef2 = ef(from: mid, to: durationSeconds), ef1 > 0 else { return nil }
        let pct = ((ef1 - ef2) / ef1) * 100.0
        guard pct.isFinite, abs(pct) <= 40 else { return nil }
        return (pct * 10).rounded() / 10
    }

    private static func buildLaps(from upload: HealthWorkoutUpload) -> [HealthLap] {
        guard let start = DateFormatting.parseTimestamp(upload.startDate) else { return [] }
        let events = (upload.events ?? []).filter { $0.type == "lap" || $0.type == "segment" }
        guard !events.isEmpty else { return [] }
        var laps: [HealthLap] = []
        for (idx, ev) in events.enumerated() {
            guard let evStart = DateFormatting.parseTimestamp(ev.start) else { continue }
            let evEnd = ev.end.flatMap(DateFormatting.parseTimestamp) ?? DateFormatting.parseTimestamp(upload.endDate) ?? evStart
            let offset = max(0, evStart.timeIntervalSince(start))
            let dur = max(1, evEnd.timeIntervalSince(evStart))
            laps.append(HealthLap(
                index: idx + 1,
                kind: ev.type,
                unit: nil,
                startOffsetSeconds: offset,
                durationSeconds: dur,
                distanceMeters: nil,
                averageSpeedMps: nil,
                averageHeartrate: nil,
                maxHeartrate: nil,
                averagePowerWatts: nil,
                averageCadenceSpm: nil,
                elevationGainMeters: nil
            ))
        }
        return laps
    }

    // MARK: - Build FitnessResponse

    static func buildFitness(
        todayIso: String,
        vdotHistory: [VdotHistoryEntry],
        races: [RaceEvent],
        runs: [SyncedRun],
        dailyMetrics: [HealthDailyUpload],
        characteristics: HealthCharacteristicsUpload?,
        dataSource: String,
        reviewDayOfWeek: Int,
        timeZone: TimeZone
    ) -> FitnessResponse {
        let currentVdot: VdotRecord? = vdotHistory.first.flatMap { entry in
            guard let value = entry.value else { return nil }
            return VdotRecord(
                value: value,
                source: entry.source ?? "manual",
                detail: entry.detail ?? "",
                effortDate: entry.effortDate ?? String(entry.recordedAt.prefix(10)),
                runId: entry.runId,
                setBy: entry.setBy,
                updatedAt: entry.recordedAt
            )
        }

        let vdotTrend: [DatedValue] = vdotHistory.reversed().compactMap { entry in
            guard let v = entry.value else { return nil }
            let date = entry.effortDate ?? String(entry.recordedAt.prefix(10))
            return DatedValue(date: date, value: v)
        }

        let preds = currentVdot.map { predictions(for: $0.value) } ?? []

        let raceInsights: [RaceInsight] = races.map { race in
            let dist = parseRaceDistanceMeters(race.distance)
            let goalSec = parseDurationSeconds(race.goalTime)
            let finishSec = parseDurationSeconds(race.finishTime)
            let predictedSec = (race.date >= todayIso && dist != nil && currentVdot != nil)
                ? predictSeconds(vdot: currentVdot!.value, distanceMeters: dist!)
                : nil
            let resVdot = (dist != nil && finishSec != nil)
                ? vdot(distanceMeters: dist!, durationSeconds: finishSec!)
                : nil

            var suggested: SuggestedRaceResult?
            if finishSec == nil, race.date <= todayIso, let dist {
                let matching = runs.filter { run in
                    let day = run.localDay(in: timeZone)
                    let diff = abs(DateFormatting.daysBetween(race.date, day) ?? 99)
                    return diff <= 1 && run.distanceMeters >= dist * 0.85 && run.distanceMeters <= dist * 1.15
                }.max { $0.distanceMeters < $1.distanceMeters }
                if let m = matching {
                    suggested = SuggestedRaceResult(
                        runId: m.id,
                        runName: m.name,
                        finishTime: formatFinishTime(m.movingTimeSeconds)
                    )
                }
            }

            var vdotSuggestion: VdotUpdate?
            if let resVdot, (currentVdot == nil || race.date > currentVdot!.effortDate) {
                vdotSuggestion = VdotUpdate(
                    value: resVdot,
                    source: "race",
                    detail: "\(race.name) (\(race.finishTime ?? ""))",
                    effortDate: race.date,
                    runId: race.finishRunId
                )
            }

            return RaceInsight(
                raceId: race.id,
                predictedSeconds: predictedSec,
                goalSeconds: goalSec,
                finishSeconds: finishSec,
                resultVdot: resVdot,
                suggestedResult: suggested,
                vdotSuggestion: vdotSuggestion
            )
        }

        let health: FitnessHealth? = {
            guard dataSource == "apple_health" || dataSource == "garmin",
                  (!runs.isEmpty || !dailyMetrics.isEmpty) else { return nil }
            let hrProfile = HRProfile.build(runs: runs, dailyMetrics: dailyMetrics, characteristics: characteristics)

            // 26-week (182 days) CTL (42d) / ATL (7d) / Form from daily TRIMP
            var trimpByDay: [String: Double] = [:]
            for run in runs {
                let day = run.localDay(in: timeZone)
                let t = run.health?.trimp ?? hrProfile.trimp(durationSeconds: run.movingTimeSeconds, averageHR: run.averageHeartrate)
                trimpByDay[day, default: 0] += t
            }
            let startLoad = TrainingWeekBuilder.addDays(todayIso, -224)
            var ctl = 0.0
            var atl = 0.0
            var loadDays: [FitnessHealth.LoadDay] = []
            let displayStart = TrainingWeekBuilder.addDays(todayIso, -181)
            var cursor = startLoad
            while cursor <= todayIso {
                let load = trimpByDay[cursor] ?? 0
                if cursor >= displayStart {
                    loadDays.append(FitnessHealth.LoadDay(
                        date: cursor,
                        fitness: (ctl * 10).rounded() / 10,
                        fatigue: (atl * 10).rounded() / 10,
                        form: ((ctl - atl) * 10).rounded() / 10
                    ))
                }
                ctl += (load - ctl) / 42.0
                atl += (load - atl) / 7.0
                cursor = TrainingWeekBuilder.addDays(cursor, 1)
            }

            // 12-week HR zone totals
            let weekStartDow = TrainingWeekBuilder.weekStartDow(reviewDayOfWeek: reviewDayOfWeek)
            var zonesByWeek: [String: [Double]] = [:]
            let cutoffZones = TrainingWeekBuilder.addDays(todayIso, -84)
            for run in runs {
                let day = run.localDay(in: timeZone)
                guard day >= cutoffZones else { continue }
                let ws = TrainingWeekBuilder.weekStart(for: day, weekStartDow: weekStartDow)
                let zs = run.health?.hrZoneSeconds ?? computeZoneSeconds(series: nil, durationSeconds: run.movingTimeSeconds, averageHR: run.averageHeartrate, profile: hrProfile) ?? [0, 0, 0, 0, 0]
                var acc = zonesByWeek[ws] ?? [0, 0, 0, 0, 0]
                for i in 0..<min(5, zs.count) { acc[i] += zs[i] }
                zonesByWeek[ws] = acc
            }
            let zoneWeeks = zonesByWeek.keys.sorted().map { ws in
                FitnessHealth.ZoneWeek(weekStartDate: ws, zoneSeconds: zonesByWeek[ws] ?? [0, 0, 0, 0, 0])
            }

            // Decoupling runs (oldest first)
            let decoupling = runs.compactMap { run -> FitnessHealth.DecouplingRun? in
                guard let pct = run.health?.aerobicDecouplingPct else { return nil }
                return FitnessHealth.DecouplingRun(runId: run.id, date: run.localDay(in: timeZone), pct: pct)
            }.sorted { $0.date < $1.date }

            // VO2max series
            let vo2Max = dailyMetrics.compactMap { day -> DatedValue? in
                guard let v = day.vo2Max, v > 15, v < 95 else { return nil }
                return DatedValue(date: day.date, value: (v * 10).rounded() / 10)
            }

            return FitnessHealth(
                load: loadDays,
                zoneWeeks: zoneWeeks,
                zones: hrProfile.zones,
                decoupling: decoupling,
                vo2Max: vo2Max
            )
        }()

        return FitnessResponse(
            todayIso: todayIso,
            currentVdot: currentVdot,
            vdotHistory: vdotHistory,
            vdotTrend: vdotTrend,
            predictions: preds,
            races: raceInsights,
            health: health
        )
    }
}
