import CoreLocation
import Foundation
import HealthKit

nonisolated protocol HealthDataReading: Sendable {
    var isAvailable: Bool { get }
    func requestAuthorization() async throws
    func requestRouteAuthorization() async throws
    func syncWorkouts(
        since anchorData: Data?,
        batchSize: Int,
        progress: @escaping @Sendable (Int, Int) async -> Void,
        send: @escaping @Sendable ([HealthWorkoutUpload]) async throws -> Void
    ) async throws -> HealthKitReader.WorkoutSyncResult
    func dailyMetrics(from: Date, to: Date) async -> [HealthDailyUpload]
    func characteristics() async -> HealthCharacteristicsUpload?
    func route(forWorkout id: UUID) async -> RunRoute?
    func canReadRoutes() async -> Bool
}

/// Reads Apple Health and turns it into the server's upload shapes (`AppleHealthSyncRequest`).
/// Everything HealthKit returns stays inside these calls; only `Sendable` upload values leave.
nonisolated struct HealthKitReader: HealthDataReading, Sendable {
    let store: HKHealthStore

    static var isAvailable: Bool { HKHealthStore.isHealthDataAvailable() }
    var isAvailable: Bool { Self.isAvailable }

    /// Workout history uploaded the first time Apple Health is turned on.
    static let initialWorkoutHistoryDays = 730
    /// Daily metrics uploaded the first time.
    static let initialDailyHistoryDays = 365
    /// Series are bucketed to this resolution (seconds) before upload.
    static let seriesBucketSeconds: Double = 5

    // MARK: Authorization

    static let dailyQuantityTypes: [HKQuantityTypeIdentifier] = [
        .restingHeartRate, .heartRateVariabilitySDNN, .respiratoryRate, .oxygenSaturation,
        .appleSleepingWristTemperature, .vo2Max, .walkingHeartRateAverage, .heartRateRecoveryOneMinute,
        .stepCount, .activeEnergyBurned, .appleExerciseTime, .timeInDaylight, .bodyMass, .bodyFatPercentage,
    ]

    static let workoutQuantityTypes: [HKQuantityTypeIdentifier] = [
        .heartRate, .distanceWalkingRunning, .distanceCycling, .distanceSwimming, .runningSpeed,
        .runningPower, .runningStrideLength, .runningVerticalOscillation, .runningGroundContactTime,
        .cyclingPower, .cyclingCadence, .workoutEffortScore, .estimatedWorkoutEffortScore, .height,
    ]

    static var readTypes: Set<HKObjectType> {
        var types: Set<HKObjectType> = [
            HKObjectType.workoutType(),
            HKSeriesType.workoutRoute(),
            HKCategoryType(.sleepAnalysis),
            HKCharacteristicType(.dateOfBirth),
            HKCharacteristicType(.biologicalSex),
        ]
        for id in dailyQuantityTypes + workoutQuantityTypes { types.insert(HKQuantityType(id)) }
        return types
    }

    func requestAuthorization() async throws {
        try await store.requestAuthorization(toShare: [], read: Self.readTypes)
    }

    /// Only what a run's map and elevation graph show.
    func requestRouteAuthorization() async throws {
        try await store.requestAuthorization(toShare: [], read: [
            HKObjectType.workoutType(),
            HKSeriesType.workoutRoute(),
            HKQuantityType(.heartRate),
            HKQuantityType(.distanceWalkingRunning),
        ])
    }

    // MARK: Workouts

    struct WorkoutSyncResult: Sendable {
        var uploadedCount: Int
        var deletedIDs: [String]
        var anchorData: Data?
    }

    /// Reads workouts added since `anchorData` (all recent history when nil) and hands them to
    /// `send` in batches as they are read, so a long history never sits in memory at once.
    /// Returns the deletions and the new anchor; save the anchor only after the final upload.
    @concurrent
    func syncWorkouts(
        since anchorData: Data?,
        batchSize: Int,
        progress: @escaping @Sendable (Int, Int) async -> Void,
        send: @escaping @Sendable ([HealthWorkoutUpload]) async throws -> Void
    ) async throws -> WorkoutSyncResult {
        let anchor = anchorData.flatMap {
            try? NSKeyedUnarchiver.unarchivedObject(ofClass: HKQueryAnchor.self, from: $0)
        }
        let start = Calendar.current.date(byAdding: .day, value: -Self.initialWorkoutHistoryDays, to: .now) ?? .distantPast
        let descriptor = HKAnchoredObjectQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForSamples(withStart: start, end: nil))],
            anchor: anchor
        )
        let result = try await descriptor.result(for: store)
        let added = result.addedSamples.sorted { $0.startDate < $1.startDate }
        var batch: [HealthWorkoutUpload] = []
        for (index, workout) in added.enumerated() {
            try Task.checkCancellation()
            batch.append(await upload(for: workout))
            if batch.count >= batchSize || index == added.count - 1 {
                try await send(batch)
                batch.removeAll(keepingCapacity: true)
            }
            await progress(index + 1, added.count)
        }
        let newAnchorData = try? NSKeyedArchiver.archivedData(withRootObject: result.newAnchor, requiringSecureCoding: true)
        return WorkoutSyncResult(
            uploadedCount: added.count,
            deletedIDs: result.deletedObjects.map { $0.uuid.uuidString },
            anchorData: newAnchorData
        )
    }

    private func upload(for workout: HKWorkout) async -> HealthWorkoutUpload {
        let activity = workout.workoutActivityType
        let metadata = workout.metadata ?? [:]
        let isRun = activity == .running

        func stat(_ id: HKQuantityTypeIdentifier, _ unit: HKUnit, sum: Bool = false) -> HealthStatUpload? {
            guard let s = workout.statistics(for: HKQuantityType(id)) else { return nil }
            let value = HealthStatUpload(
                avg: sum ? nil : s.averageQuantity()?.doubleValue(for: unit),
                min: sum ? nil : s.minimumQuantity()?.doubleValue(for: unit),
                max: sum ? nil : s.maximumQuantity()?.doubleValue(for: unit),
                sum: sum ? s.sumQuantity()?.doubleValue(for: unit) : nil
            )
            return value.isEmpty ? nil : value
        }

        let distanceType = Self.distanceType(for: activity)
        let distance = workout.statistics(for: HKQuantityType(distanceType))?.sumQuantity()?.doubleValue(for: .meter())

        let bpm = HKUnit.count().unitDivided(by: .minute())
        var stats = HealthWorkoutUpload.Stats(
            heartRate: stat(.heartRate, bpm),
            cyclingPower: stat(.cyclingPower, .watt()),
            cyclingCadence: stat(.cyclingCadence, bpm)
        )
        if isRun {
            stats.runningPower = stat(.runningPower, .watt())
            stats.runningSpeed = stat(.runningSpeed, .meter().unitDivided(by: .second()))
            stats.strideLength = stat(.runningStrideLength, .meter())
            stats.verticalOscillation = stat(.runningVerticalOscillation, .meterUnit(with: .centi))
            stats.groundContactTime = stat(.runningGroundContactTime, .secondUnit(with: .milli))
            stats.stepCount = stat(.stepCount, .count(), sum: true)
        }

        let (series, stepTotal) = await series(for: workout, isRun: isRun)
        if isRun, stats.stepCount == nil, let steps = stepTotal {
            stats.stepCount = HealthStatUpload(sum: steps)
        }
        let effort = await effortScores(for: workout)

        let events: [HealthWorkoutUpload.Event] = (workout.workoutEvents ?? []).compactMap { event in
            guard let type = Self.eventName(event.type) else { return nil }
            let interval = event.dateInterval
            return .init(
                type: type,
                start: interval.start.formatted(.iso8601),
                end: interval.duration > 0 ? interval.end.formatted(.iso8601) : nil
            )
        }
        let activities: [HealthWorkoutUpload.Activity] = workout.workoutActivities.count > 1
            ? workout.workoutActivities.map { a in
                let subDistanceType = Self.distanceType(for: a.workoutConfiguration.activityType)
                return .init(
                    activityType: Self.activityName(a.workoutConfiguration.activityType),
                    start: a.startDate.formatted(.iso8601),
                    end: a.endDate?.formatted(.iso8601),
                    durationSeconds: a.duration,
                    distanceMeters: a.statistics(for: HKQuantityType(subDistanceType))?.sumQuantity()?.doubleValue(for: .meter()),
                    averageHeartrate: a.statistics(for: HKQuantityType(.heartRate))?.averageQuantity()?.doubleValue(for: bpm)
                )
            }
            : []

        let humidity = (metadata[HKMetadataKeyWeatherHumidity] as? HKQuantity)?.doubleValue(for: .percent())
        return HealthWorkoutUpload(
            id: workout.uuid.uuidString,
            activityType: Self.activityName(activity),
            isIndoor: metadata[HKMetadataKeyIndoorWorkout] as? Bool,
            startDate: workout.startDate.formatted(.iso8601),
            endDate: workout.endDate.formatted(.iso8601),
            timeZone: metadata[HKMetadataKeyTimeZone] as? String,
            durationSeconds: workout.duration,
            distanceMeters: distance,
            activeEnergyKcal: workout.statistics(for: HKQuantityType(.activeEnergyBurned))?.sumQuantity()?.doubleValue(for: .kilocalorie()),
            elevationAscendedMeters: (metadata[HKMetadataKeyElevationAscended] as? HKQuantity)?.doubleValue(for: .meter()),
            elevationDescendedMeters: (metadata[HKMetadataKeyElevationDescended] as? HKQuantity)?.doubleValue(for: .meter()),
            sourceName: workout.sourceRevision.source.name,
            sourceBundleId: workout.sourceRevision.source.bundleIdentifier,
            deviceName: workout.device?.name,
            deviceModel: workout.device?.model,
            temperatureC: (metadata[HKMetadataKeyWeatherTemperature] as? HKQuantity)?.doubleValue(for: .degreeCelsius()),
            humidityPercent: humidity.map { $0 <= 1 ? $0 * 100 : $0 },
            averageMETs: (metadata[HKMetadataKeyAverageMETs] as? HKQuantity)?
                .doubleValue(for: HKUnit.kilocalorie().unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .hour()))),
            effortScore: effort.rated,
            estimatedEffortScore: effort.estimated,
            heartRateRecoveryBpm: await heartRateRecovery(after: workout),
            shoeId: isRun ? metadata[WatchShoe.healthKey] as? String : nil,
            adHocWorkout: WorkoutTemplate(healthValue: metadata[WorkoutTemplate.healthKey]),
            stats: stats,
            events: events.isEmpty ? nil : events,
            activities: activities.isEmpty ? nil : activities,
            series: series
        )
    }

    static func distanceType(for activity: HKWorkoutActivityType) -> HKQuantityTypeIdentifier {
        switch activity {
        case .cycling, .handCycling: .distanceCycling
        case .swimming: .distanceSwimming
        default: .distanceWalkingRunning
        }
    }

    // MARK: Series

    /// Samples recorded during the workout by the app that recorded it (so a phone's pedometer
    /// distance never doubles a watch's).
    private func workoutPredicate(_ workout: HKWorkout, sameSource: Bool) -> NSPredicate {
        let range = HKQuery.predicateForSamples(withStart: workout.startDate, end: workout.endDate, options: [])
        guard sameSource else { return range }
        let source = HKQuery.predicateForObjects(from: [workout.sourceRevision.source])
        return NSCompoundPredicate(andPredicateWithSubpredicates: [range, source])
    }

    /// Every individual value (including those inside series samples), as `(secondsFromStart, durationSeconds, value)`.
    private func values(
        _ id: HKQuantityTypeIdentifier,
        unit: HKUnit,
        workout: HKWorkout,
        sameSource: Bool = true
    ) async -> [(t: Double, span: Double, v: Double)] {
        let descriptor = HKQuantitySeriesSampleQueryDescriptor(
            predicate: .quantitySample(type: HKQuantityType(id), predicate: workoutPredicate(workout, sameSource: sameSource)),
            options: .orderByQuantitySampleStartDate
        )
        var out: [(t: Double, span: Double, v: Double)] = []
        do {
            for try await result in descriptor.results(for: store) {
                let interval = result.dateInterval
                out.append((
                    t: interval.start.timeIntervalSince(workout.startDate),
                    span: interval.duration,
                    v: result.quantity.doubleValue(for: unit)
                ))
            }
        } catch {
            return out
        }
        return out.sorted { $0.t < $1.t }
    }

    static func withSourceFallback<T>(
        sameSource: () async -> [T],
        anySource: () async -> [T]
    ) async -> [T] {
        let primary = await sameSource()
        return primary.isEmpty ? await anySource() : primary
    }

    private func valuesWithSourceFallback(
        _ id: HKQuantityTypeIdentifier,
        unit: HKUnit,
        workout: HKWorkout
    ) async -> [(t: Double, span: Double, v: Double)] {
        await Self.withSourceFallback(
            sameSource: { await values(id, unit: unit, workout: workout, sameSource: true) },
            anySource: { await values(id, unit: unit, workout: workout, sameSource: false) }
        )
    }

    private func bucketedSeries(
        _ id: HKQuantityTypeIdentifier,
        unit: HKUnit,
        workout: HKWorkout
    ) async -> HealthSeriesPoints? {
        let samples = await valuesWithSourceFallback(id, unit: unit, workout: workout)
        return Self.bucketed(samples.map { ($0.t, $0.v) })
    }

    private func series(for workout: HKWorkout, isRun: Bool) async -> (series: HealthWorkoutUpload.Series?, stepTotal: Double?) {
        let bpm = HKUnit.count().unitDivided(by: .minute())
        var series = HealthWorkoutUpload.Series(heartRate: await bucketedSeries(.heartRate, unit: bpm, workout: workout))
        var stepTotal: Double?

        if workout.workoutActivityType == .cycling {
            series.power = await bucketedSeries(.cyclingPower, unit: .watt(), workout: workout)
            series.cadence = await bucketedSeries(.cyclingCadence, unit: bpm, workout: workout)
            series.distance = Self.cumulative(await valuesWithSourceFallback(.distanceCycling, unit: .meter(), workout: workout))
        }
        if isRun || workout.workoutActivityType == .walking || workout.workoutActivityType == .hiking {
            series.distance = Self.cumulative(await valuesWithSourceFallback(.distanceWalkingRunning, unit: .meter(), workout: workout))
            series.altitude = await altitudeSeries(for: workout)
        }
        if isRun {
            series.speed = await bucketedSeries(.runningSpeed, unit: .meter().unitDivided(by: .second()), workout: workout)
            series.power = await bucketedSeries(.runningPower, unit: .watt(), workout: workout)
            series.strideLength = await bucketedSeries(.runningStrideLength, unit: .meter(), workout: workout)
            series.verticalOscillation = await bucketedSeries(.runningVerticalOscillation, unit: .meterUnit(with: .centi), workout: workout)
            series.groundContactTime = await bucketedSeries(.runningGroundContactTime, unit: .secondUnit(with: .milli), workout: workout)
            let steps = await valuesWithSourceFallback(.stepCount, unit: .count(), workout: workout)
            series.cadence = Self.bucketed(steps.compactMap { $0.span >= 1 ? ($0.t, $0.v / ($0.span / 60)) : nil })
            let total = steps.reduce(0) { $0 + $1.v }
            if total > 0 { stepTotal = total }
        }
        let hasAny = [series.heartRate, series.distance, series.speed, series.power, series.cadence,
                      series.strideLength, series.verticalOscillation, series.groundContactTime, series.altitude]
            .contains { !($0?.isEmpty ?? true) }
        return (hasAny ? series : nil, stepTotal)
    }

    /// Altitude from the GPS route. Coordinates are never uploaded.
    private func altitudeSeries(for workout: HKWorkout) async -> HealthSeriesPoints? {
        let points = await routeLocations(for: workout)
            .filter { $0.verticalAccuracy >= 0 }
            .map { ($0.timestamp.timeIntervalSince(workout.startDate), $0.altitude) }
        return Self.bucketed(points.sorted { $0.0 < $1.0 })
    }

    private func routeLocations(for workout: HKWorkout) async -> [CLLocation] {
        let routes = (try? await HKSampleQueryDescriptor(
            predicates: [.workoutRoute(HKQuery.predicateForObjects(from: workout))],
            sortDescriptors: []
        ).result(for: store)) ?? []
        var locations: [CLLocation] = []
        for route in routes {
            do {
                for try await location in HKWorkoutRouteQueryDescriptor(route).results(for: store) {
                    locations.append(location)
                }
            } catch {
                continue
            }
        }
        return locations
    }

    /// Health doesn't say whether an app may read routes, but one that another app saved gives it away: without
    /// access an app only gets its own.
    @concurrent
    func canReadRoutes() async -> Bool {
        guard let bundleID = Bundle.main.bundleIdentifier,
              let sources = try? await HKSourceQueryDescriptor(predicate: .workoutRoute()).result(for: store) else { return false }
        // The watch app's too.
        let own = Set(sources.filter { $0.bundleIdentifier.hasPrefix(bundleID) })
        let others = own.isEmpty ? nil : NSCompoundPredicate(notPredicateWithSubpredicate: HKQuery.predicateForObjects(from: own))
        let routes = HKSampleQueryDescriptor(predicates: [.workoutRoute(others)], sortDescriptors: [], limit: 1)
        return (try? await routes.result(for: store))?.isEmpty == false
    }

    /// The route of one workout, to draw on this phone. Nil when Health has no such workout, it
    /// has no GPS route (treadmill), or access to routes is off, which HealthKit doesn't reveal.
    @concurrent
    func route(forWorkout id: UUID) async -> RunRoute? {
        let workouts = try? await HKSampleQueryDescriptor(
            predicates: [.workout(HKQuery.predicateForObject(with: id))],
            sortDescriptors: [],
            limit: 1
        ).result(for: store)
        guard let workout = workouts?.first else { return nil }
        let locations = await routeLocations(for: workout)
        guard !locations.isEmpty, !Task.isCancelled else { return nil }
        // Read here rather than from the server, which keeps the series to itself.
        let bpm = HKUnit.count().unitDivided(by: .minute())
        let heartRate = await bucketedSeries(.heartRate, unit: bpm, workout: workout)
        let distance = Self.cumulative(await valuesWithSourceFallback(.distanceWalkingRunning, unit: .meter(), workout: workout))
        guard !Task.isCancelled else { return nil }
        return RunRoute(
            locations: locations,
            workoutStart: workout.startDate,
            pauses: Self.pausedIntervals(workout.workoutEvents ?? [], start: workout.startDate, end: workout.endDate),
            heartRate: heartRate ?? [],
            distance: distance ?? []
        )
    }

    /// Paused stretches in seconds since the workout started. Mirrors `pausedIntervals` in
    /// server/services/healthAnalytics.ts, which leaves them out of laps' and splits' durations.
    static func pausedIntervals(_ events: [HKWorkoutEvent], start: Date, end: Date) -> [ClosedRange<TimeInterval>] {
        var intervals: [ClosedRange<TimeInterval>] = []
        var pausedAt: TimeInterval?
        func resume(at offset: TimeInterval) {
            if let from = pausedAt, offset > from { intervals.append(from...offset) }
            pausedAt = nil
        }
        for event in events.sorted(by: { $0.dateInterval.start < $1.dateInterval.start }) {
            let offset = event.dateInterval.start.timeIntervalSince(start)
            switch event.type {
            case .pause, .motionPaused: pausedAt = pausedAt ?? offset
            case .resume, .motionResumed: resume(at: offset)
            default: break
            }
        }
        resume(at: end.timeIntervalSince(start))
        return intervals
    }

    struct EffortSample: Sendable, Hashable {
        var startDate: Date
        var endDate: Date
        var value: Double
    }

    static func bestEffortScore(for startDate: Date, _ endDate: Date, from samples: [EffortSample]) -> Double? {
        struct Candidate {
            let iou: Double
            let overlap: Double
            let endDate: Date
            let value: Double
        }
        var best: Candidate?
        for sample in samples {
            let overlap = min(endDate, sample.endDate).timeIntervalSince(max(startDate, sample.startDate))
            let isContainedPoint: Bool = {
                if sample.startDate == sample.endDate {
                    return sample.startDate >= startDate && sample.startDate <= endDate
                }
                if startDate == endDate {
                    return startDate >= sample.startDate && startDate <= sample.endDate
                }
                return false
            }()
            guard overlap > 0 || isContainedPoint else { continue }
            let union = max(endDate, sample.endDate).timeIntervalSince(min(startDate, sample.startDate))
            let positiveOverlap = max(0, overlap)
            let iou = union > 0 ? positiveOverlap / union : (isContainedPoint ? 1 : 0)
            let candidate = Candidate(iou: iou, overlap: positiveOverlap, endDate: sample.endDate, value: sample.value)
            if let current = best {
                let better = candidate.iou != current.iou
                    ? candidate.iou > current.iou
                    : candidate.overlap != current.overlap
                        ? candidate.overlap > current.overlap
                        : candidate.endDate > current.endDate
                if better { best = candidate }
            } else {
                best = candidate
            }
        }
        return best?.value
    }

    private func effortScores(for workout: HKWorkout) async -> (rated: Double?, estimated: Double?) {
        // Effort samples are stamped with the workout's dates (rated ones can be added later).
        let predicate = HKQuery.predicateForSamples(
            withStart: workout.startDate.addingTimeInterval(-60),
            end: workout.endDate.addingTimeInterval(60),
            options: []
        )
        func best(_ id: HKQuantityTypeIdentifier) async -> Double? {
            let descriptor = HKSampleQueryDescriptor(
                predicates: [.quantitySample(type: HKQuantityType(id), predicate: predicate)],
                sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)]
            )
            guard let samples = try? await descriptor.result(for: store) else { return nil }
            let mapped = samples.map {
                EffortSample(
                    startDate: $0.startDate,
                    endDate: $0.endDate,
                    value: $0.quantity.doubleValue(for: .appleEffortScore())
                )
            }
            return Self.bestEffortScore(for: workout.startDate, workout.endDate, from: mapped)
        }
        return (await best(.workoutEffortScore), await best(.estimatedWorkoutEffortScore))
    }

    private func heartRateRecovery(after workout: HKWorkout) async -> Double? {
        let predicate = HKQuery.predicateForSamples(
            withStart: workout.endDate.addingTimeInterval(-60),
            end: workout.endDate.addingTimeInterval(15 * 60),
            options: []
        )
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(.heartRateRecoveryOneMinute), predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.startDate)],
            limit: 1
        )
        return (try? await descriptor.result(for: store))?.first?.quantity
            .doubleValue(for: HKUnit.count().unitDivided(by: .minute()))
    }

    /// Bucket means at `seriesBucketSeconds`, rounded to keep uploads small.
    static func bucketed(_ points: [(Double, Double)]) -> HealthSeriesPoints? {
        var out: HealthSeriesPoints = []
        var bucket: Double?
        var sum = 0.0, count = 0.0, firstT = 0.0
        for (rawT, v) in points where rawT >= -1 {
            // HealthKit can stamp initial samples slightly before workout.startDate; clamp to >= 0
            // so the server's series validator does not drop the opening bucket.
            let t = max(0, rawT)
            let b = floor(t / seriesBucketSeconds)
            if let current = bucket, b != current, count > 0 {
                out.append([rounded(firstT, 1), rounded(sum / count, 2)])
                sum = 0; count = 0
            }
            if count == 0 {
                firstT = t
                bucket = b
            }
            sum += v
            count += 1
        }
        if count > 0 { out.append([rounded(firstT, 1), rounded(sum / count, 2)]) }
        return out.isEmpty ? nil : out
    }

    /// Running total at each sample's end, one point per bucket.
    static func cumulative(_ values: [(t: Double, span: Double, v: Double)]) -> HealthSeriesPoints? {
        guard !values.isEmpty else { return nil }
        var out: HealthSeriesPoints = []
        var total = 0.0
        var lastBucket = -Double.infinity
        for (index, value) in values.enumerated() {
            total += value.v
            let end = value.t + value.span
            let bucket = floor(end / seriesBucketSeconds)
            let isLast = index == values.count - 1
            if bucket != lastBucket || isLast {
                if bucket == lastBucket, !out.isEmpty { out.removeLast() }
                out.append([rounded(end, 1), rounded(total, 1)])
                lastBucket = bucket
            }
        }
        return out
    }

    private static func rounded(_ value: Double, _ digits: Int) -> Double {
        let factor = pow(10, Double(digits))
        return (value * factor).rounded() / factor
    }

    // MARK: Daily metrics

    /// One entry per local day in `[from, to]`. Sleep, respiratory rate and wrist temperature
    /// belong to the night ending that morning.
    @concurrent
    func dailyMetrics(from: Date, to: Date) async -> [HealthDailyUpload] {
        let calendar = Calendar.current
        let start = calendar.startOfDay(for: from)
        let end = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: to)) ?? to
        var days: [String: HealthDailyUpload] = [:]
        func update(_ date: Date, _ apply: (inout HealthDailyUpload) -> Void) {
            let key = DateFormatting.dayString(from: date)
            var entry = days[key] ?? HealthDailyUpload(date: key)
            apply(&entry)
            days[key] = entry
        }

        let bpm = HKUnit.count().unitDivided(by: .minute())
        typealias Setter = @Sendable (inout HealthDailyUpload, Double) -> Void
        let daily: [(HKQuantityTypeIdentifier, HKStatisticsOptions, HKUnit, Double, Setter)] = [
            (.restingHeartRate, .discreteAverage, bpm, 1, { $0.restingHeartRate = $1 }),
            (.heartRateVariabilitySDNN, .discreteAverage, .secondUnit(with: .milli), 1, { $0.hrvSdnnMs = $1 }),
            (.oxygenSaturation, .discreteAverage, .percent(), 100, { $0.oxygenSaturationPct = $1 }),
            (.vo2Max, .discreteAverage, HKUnit.literUnit(with: .milli).unitDivided(by: HKUnit.gramUnit(with: .kilo).unitMultiplied(by: .minute())), 1, { $0.vo2Max = $1 }),
            (.walkingHeartRateAverage, .discreteAverage, bpm, 1, { $0.walkingHeartRateAverage = $1 }),
            (.heartRateRecoveryOneMinute, .discreteAverage, bpm, 1, { $0.heartRateRecoveryBpm = $1 }),
            (.stepCount, .cumulativeSum, .count(), 1, { $0.steps = $1 }),
            (.activeEnergyBurned, .cumulativeSum, .kilocalorie(), 1, { $0.activeEnergyKcal = $1 }),
            (.appleExerciseTime, .cumulativeSum, .minute(), 1, { $0.exerciseMinutes = $1 }),
            (.timeInDaylight, .cumulativeSum, .minute(), 1, { $0.daylightMinutes = $1 }),
            (.bodyMass, .discreteAverage, .gramUnit(with: .kilo), 1, { $0.bodyMassKg = $1 }),
            (.bodyFatPercentage, .discreteAverage, .percent(), 100, { $0.bodyFatPct = $1 }),
        ]
        for (id, options, unit, scale, set) in daily {
            let descriptor = HKStatisticsCollectionQueryDescriptor(
                predicate: .quantitySample(type: HKQuantityType(id), predicate: HKQuery.predicateForSamples(withStart: start, end: end)),
                options: options,
                anchorDate: start,
                intervalComponents: DateComponents(day: 1)
            )
            guard let collection = try? await descriptor.result(for: store) else { continue }
            collection.enumerateStatistics(from: start, to: end) { statistics, _ in
                let quantity = options == .cumulativeSum ? statistics.sumQuantity() : statistics.averageQuantity()
                guard let value = quantity?.doubleValue(for: unit) else { return }
                update(statistics.startDate) { set(&$0, (value * scale * 100).rounded() / 100) }
            }
        }

        // Overnight metrics: average the samples of the night ending on each morning.
        let overnight: [(HKQuantityTypeIdentifier, HKUnit, Setter)] = [
            (.respiratoryRate, bpm, { $0.respiratoryRate = $1 }),
            (.appleSleepingWristTemperature, .degreeCelsius(), { $0.wristTemperatureC = $1 }),
        ]
        let nightStart = start.addingTimeInterval(-86400)
        for (id, unit, set) in overnight {
            let descriptor = HKSampleQueryDescriptor(
                predicates: [.quantitySample(type: HKQuantityType(id), predicate: HKQuery.predicateForSamples(withStart: nightStart, end: end))],
                sortDescriptors: [SortDescriptor(\.startDate)]
            )
            guard let samples = try? await descriptor.result(for: store) else { continue }
            var byNight: [String: [Double]] = [:]
            for sample in samples where Self.nightDate(sample.endDate) >= start {
                byNight[DateFormatting.dayString(from: Self.nightDate(sample.endDate)), default: []]
                    .append(sample.quantity.doubleValue(for: unit))
            }
            for (key, values) in byNight where !values.isEmpty {
                var entry = days[key] ?? HealthDailyUpload(date: key)
                set(&entry, ((values.reduce(0, +) / Double(values.count)) * 100).rounded() / 100)
                days[key] = entry
            }
        }

        for (key, sleep) in await sleepByNight(from: nightStart, to: end) where key >= DateFormatting.dayString(from: start) {
            var entry = days[key] ?? HealthDailyUpload(date: key)
            entry.sleep = sleep
            days[key] = entry
        }

        return days.values.filter { !$0.isEmpty }.sorted { $0.date < $1.date }
    }

    /// Sleep ending after 6 p.m. counts toward the next morning.
    private static func nightDate(_ end: Date) -> Date {
        end.addingTimeInterval(6 * 3600)
    }

    struct SleepSample: Sendable, Hashable {
        var sourceBundleID: String
        var value: Int
        var startDate: Date
        var endDate: Date
    }

    private func sleepByNight(from: Date, to: Date) async -> [String: HealthSleepUpload] {
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: HKQuery.predicateForSamples(withStart: from, end: to))],
            sortDescriptors: [SortDescriptor(\.startDate)]
        )
        guard let samples = try? await descriptor.result(for: store) else { return [:] }
        return Self.summarizeSleepByNight(samples.map {
            SleepSample(
                sourceBundleID: $0.sourceRevision.source.bundleIdentifier,
                value: $0.value,
                startDate: $0.startDate,
                endDate: $0.endDate
            )
        })
    }

    static func summarizeSleepByNight(_ samples: [SleepSample]) -> [String: HealthSleepUpload] {
        // Group by night, then by source: watches, phones and sleep apps overlap, so use one source per night.
        var nights: [String: [String: [SleepSample]]] = [:]
        for sample in samples where sample.endDate > sample.startDate {
            let night = DateFormatting.dayString(from: Self.nightDate(sample.endDate))
            nights[night, default: [:]][sample.sourceBundleID, default: []].append(sample)
        }

        let coreValue = HKCategoryValueSleepAnalysis.asleepCore.rawValue
        let deepValue = HKCategoryValueSleepAnalysis.asleepDeep.rawValue
        let remValue = HKCategoryValueSleepAnalysis.asleepREM.rawValue
        let unspecifiedValue = HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue
        let awakeValue = HKCategoryValueSleepAnalysis.awake.rawValue
        let inBedValue = HKCategoryValueSleepAnalysis.inBed.rawValue
        let stageValues: Set<Int> = [coreValue, deepValue, remValue]
        let stageOrAwakeValues: Set<Int> = [coreValue, deepValue, remValue, awakeValue]

        func mergedMinutes(_ intervals: [(Date, Date)]) -> Double {
            guard !intervals.isEmpty else { return 0 }
            let sorted = intervals.sorted { $0.0 == $1.0 ? $0.1 < $1.1 : $0.0 < $1.0 }
            var totalSeconds = 0.0
            var currentStart = sorted[0].0
            var currentEnd = sorted[0].1
            for interval in sorted.dropFirst() {
                if interval.0 <= currentEnd {
                    if interval.1 > currentEnd { currentEnd = interval.1 }
                } else {
                    totalSeconds += currentEnd.timeIntervalSince(currentStart)
                    currentStart = interval.0
                    currentEnd = interval.1
                }
            }
            totalSeconds += currentEnd.timeIntervalSince(currentStart)
            return totalSeconds / 60
        }

        func categoryMinutes(_ sourceSamples: [SleepSample], _ values: Set<Int>) -> Double {
            mergedMinutes(sourceSamples.filter { values.contains($0.value) }.map { ($0.startDate, $0.endDate) })
        }

        func asleepIntervals(_ sourceSamples: [SleepSample]) -> [(Date, Date)] {
            let stageIntervals = sourceSamples
                .filter { stageValues.contains($0.value) }
                .map { ($0.startDate, $0.endDate) }
            let stageOrAwake = sourceSamples
                .filter { stageOrAwakeValues.contains($0.value) }
                .map { ($0.startDate, $0.endDate) }
            // Many sleep apps log an overall asleepUnspecified span alongside Core/Deep/REM stages.
            // Drop any unspecified span that overlaps stage or awake spans so it is never double-counted.
            let nonOverlappingUnspecified = sourceSamples
                .filter { $0.value == unspecifiedValue }
                .map { ($0.startDate, $0.endDate) }
                .filter { unspecified in
                    !stageOrAwake.contains { span in
                        unspecified.0 < span.1 && span.0 < unspecified.1
                    }
                }
            return stageIntervals + nonOverlappingUnspecified
        }

        var out: [String: HealthSleepUpload] = [:]
        for (night, bySource) in nights {
            // Prefer a source that records sleep stages, then the one with the most deduplicated sleep.
            guard let best = bySource.sorted(by: { $0.key < $1.key }).map(\.value).max(by: { a, b in
                let aStages = categoryMinutes(a, stageValues) > 0, bStages = categoryMinutes(b, stageValues) > 0
                if aStages != bStages { return !aStages }
                let aAsleep = mergedMinutes(asleepIntervals(a)), bAsleep = mergedMinutes(asleepIntervals(b))
                if aAsleep != bAsleep { return aAsleep < bAsleep }
                return categoryMinutes(a, [inBedValue]) < categoryMinutes(b, [inBedValue])
            }) else { continue }
            let asleep = mergedMinutes(asleepIntervals(best))
            let inBed = categoryMinutes(best, [inBedValue])
            guard asleep > 0 || inBed > 0 else { continue }
            let hasStages = categoryMinutes(best, stageValues) > 0
            out[night] = HealthSleepUpload(
                inBedMinutes: inBed > 0 ? inBed.rounded() : nil,
                asleepMinutes: asleep > 0 ? asleep.rounded() : nil,
                coreMinutes: hasStages ? categoryMinutes(best, [coreValue]).rounded() : nil,
                deepMinutes: hasStages ? categoryMinutes(best, [deepValue]).rounded() : nil,
                remMinutes: hasStages ? categoryMinutes(best, [remValue]).rounded() : nil,
                awakeMinutes: hasStages ? categoryMinutes(best, [awakeValue]).rounded() : nil,
                bedtime: best.map(\.startDate).min()?.formatted(.iso8601),
                wakeTime: best.map(\.endDate).max()?.formatted(.iso8601)
            )
        }
        return out
    }

    // MARK: Characteristics

    @concurrent
    func characteristics() async -> HealthCharacteristicsUpload? {
        var out = HealthCharacteristicsUpload()
        if let dob = try? store.dateOfBirthComponents(), let year = dob.year, let month = dob.month, let day = dob.day {
            out.dateOfBirth = String(format: "%04d-%02d-%02d", year, month, day)
        }
        switch (try? store.biologicalSex())?.biologicalSex {
        case .female: out.biologicalSex = "female"
        case .male: out.biologicalSex = "male"
        case .other: out.biologicalSex = "other"
        default: break
        }
        let height = HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: HKQuantityType(.height))],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
        )
        if let sample = (try? await height.result(for: store))?.first {
            out.heightCm = (sample.quantity.doubleValue(for: .meterUnit(with: .centi)) * 10).rounded() / 10
        }
        return out.dateOfBirth == nil && out.biologicalSex == nil && out.heightCm == nil ? nil : out
    }

    // MARK: Names

    static func eventName(_ type: HKWorkoutEventType) -> String? {
        switch type {
        case .pause: "pause"
        case .resume: "resume"
        case .motionPaused: "motionPaused"
        case .motionResumed: "motionResumed"
        case .pauseOrResumeRequest: "pauseOrResumeRequest"
        case .lap: "lap"
        case .segment: "segment"
        case .marker: "marker"
        @unknown default: nil
        }
    }

    static func activityName(_ type: HKWorkoutActivityType) -> String {
        switch type {
        case .running: "running"
        case .walking: "walking"
        case .hiking: "hiking"
        case .cycling: "cycling"
        case .handCycling: "handCycling"
        case .swimming: "swimming"
        case .swimBikeRun: "swimBikeRun"
        case .transition: "transition"
        case .elliptical: "elliptical"
        case .rowing: "rowing"
        case .stairClimbing: "stairClimbing"
        case .stairs: "stairs"
        case .stepTraining: "stepTraining"
        case .traditionalStrengthTraining: "traditionalStrengthTraining"
        case .functionalStrengthTraining: "functionalStrengthTraining"
        case .coreTraining: "coreTraining"
        case .highIntensityIntervalTraining: "highIntensityIntervalTraining"
        case .crossTraining: "crossTraining"
        case .mixedCardio: "mixedCardio"
        case .jumpRope: "jumpRope"
        case .yoga: "yoga"
        case .pilates: "pilates"
        case .flexibility: "flexibility"
        case .mindAndBody: "mindAndBody"
        case .cooldown: "cooldown"
        case .preparationAndRecovery: "preparationAndRecovery"
        case .cardioDance: "cardioDance"
        case .socialDance: "socialDance"
        case .barre: "barre"
        case .boxing: "boxing"
        case .kickboxing: "kickboxing"
        case .martialArts: "martialArts"
        case .climbing: "climbing"
        case .crossCountrySkiing: "crossCountrySkiing"
        case .downhillSkiing: "downhillSkiing"
        case .snowboarding: "snowboarding"
        case .snowSports: "snowSports"
        case .skatingSports: "skatingSports"
        case .paddleSports: "paddleSports"
        case .surfingSports: "surfingSports"
        case .waterFitness: "waterFitness"
        case .soccer: "soccer"
        case .basketball: "basketball"
        case .tennis: "tennis"
        case .pickleball: "pickleball"
        case .golf: "golf"
        case .hockey: "hockey"
        case .trackAndField: "trackAndField"
        case .wheelchairRunPace: "wheelchairRunPace"
        case .wheelchairWalkPace: "wheelchairWalkPace"
        case .other: "other"
        default: "activity\(type.rawValue)"
        }
    }
}
