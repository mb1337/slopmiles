import Foundation

/// A zone as the target of a step: Daniels' easy, marathon, threshold or interval pace by VDOT, the same by maximum
/// heart rate, heart rate zones 1 to 5 as in the fitness charts, or a range of one's own in percent of VO2max or of the
/// maximum heart rate (`vo2max:75-84`).
///
/// A workout by itself (saved or shared) has only the zone, so it always means the athlete's own paces and heart rates
/// as they are now. Putting it on a day or starting it works those out. Mirrors shared/targetZones.ts.
nonisolated enum TargetZone: RawRepresentable, Hashable, Sendable {
    case paceE, paceM, paceT, paceI
    case hrE, hrM, hrT, hrI
    case hrZ1, hrZ2, hrZ3, hrZ4, hrZ5
    case percent(PercentOf, ClosedRange<Double>)

    /// What a range of one's own is a share of.
    enum PercentOf: String, Sendable {
        case vo2max, hrmax

        /// The percentages that make sense.
        var limits: ClosedRange<Double> { self == .vo2max ? 30...120 : 30...100 }
        /// The same in every language.
        var label: String { self == .vo2max ? "VO2max" : "HRmax" }
    }

    /// A range of one's own, to a tenth of a percent, whichever end comes first. Nil when it's out of range.
    static func percent(_ of: PercentOf, _ a: Double, _ b: Double) -> TargetZone? {
        let (low, high) = ((min(a, b) * 10).rounded() / 10, (max(a, b) * 10).rounded() / 10)
        guard of.limits.contains(low), of.limits.contains(high) else { return nil }
        return .percent(of, low...high)
    }

    init?(rawValue: String) {
        if let match = rawValue.wholeMatch(of: /(vo2max|hrmax):(\d{1,3}(?:\.\d)?)-(\d{1,3}(?:\.\d)?)/) {
            guard let of = PercentOf(rawValue: String(match.1)), let low = Double(match.2), let high = Double(match.3),
                  let own = Self.percent(of, low, high) else { return nil }
            self = own
        } else {
            guard let zone = (Self.paces + Self.trainingHeartRates + Self.numberedHeartRates).first(where: { $0.rawValue == rawValue })
            else { return nil }
            self = zone
        }
    }

    var rawValue: String {
        switch self {
        case .paceE: "paceE"
        case .paceM: "paceM"
        case .paceT: "paceT"
        case .paceI: "paceI"
        case .hrE: "hrE"
        case .hrM: "hrM"
        case .hrT: "hrT"
        case .hrI: "hrI"
        case .hrZ1: "hrZ1"
        case .hrZ2: "hrZ2"
        case .hrZ3: "hrZ3"
        case .hrZ4: "hrZ4"
        case .hrZ5: "hrZ5"
        case .percent(let of, let range): "\(of.rawValue):\(Self.text(range.lowerBound))-\(Self.text(range.upperBound))"
        }
    }

    /// "75" or "75.5", as in the raw value.
    static func text(_ percent: Double) -> String {
        percent == percent.rounded() ? "\(Int(percent))" : String(format: "%.1f", locale: Locale(identifier: "en_US_POSIX"), percent)
    }

    static let paces: [TargetZone] = [.paceE, .paceM, .paceT, .paceI]
    static let trainingHeartRates: [TargetZone] = [.hrE, .hrM, .hrT, .hrI]
    static let numberedHeartRates: [TargetZone] = [.hrZ1, .hrZ2, .hrZ3, .hrZ4, .hrZ5]

    /// By the share of VO2max and of the maximum heart rate they're run at (Daniels' Running Formula).
    private enum Training {
        case easy, marathon, threshold, interval

        var intensity: ClosedRange<Double> {
            switch self {
            case .easy: 0.59...0.74
            case .marathon: 0.75...0.84
            case .threshold: 0.83...0.88
            case .interval: 0.95...1
            }
        }

        var heartRate: ClosedRange<Double> {
            switch self {
            case .easy: 0.65...0.79
            case .marathon: 0.8...0.9
            case .threshold: 0.88...0.92
            case .interval: 0.98...1
            }
        }

        var label: String {
            switch self {
            case .easy: String(localized: "Easy")
            case .marathon: String(localized: "Marathon")
            case .threshold: String(localized: "Threshold")
            case .interval: String(localized: "Interval")
            }
        }
    }

    private var training: Training? {
        switch self {
        case .paceE, .hrE: .easy
        case .paceM, .hrM: .marathon
        case .paceT, .hrT: .threshold
        case .paceI, .hrI: .interval
        default: nil
        }
    }

    var isPace: Bool {
        if case .percent(let of, _) = self { of == .vo2max } else { Self.paces.contains(self) }
    }

    /// As shares of VO2max or of the maximum heart rate. Nil for zones 1 to 5.
    private var shares: ClosedRange<Double>? {
        if case .percent(_, let range) = self { return range.lowerBound / 100...range.upperBound / 100 }
        return isPace ? training?.intensity : training?.heartRate
    }

    /// "Easy" or "Z2", where it's clear what it's a zone of.
    var label: String { training?.label ?? String(rawValue.dropFirst(2)) }

    /// "Easy pace", "Easy heart rate", "Z2" or "75–84% VO2max".
    var name: String {
        if case .percent(let of, let range) = self {
            let (low, high) = (Self.text(range.lowerBound), Self.text(range.upperBound))
            return "\(low == high ? low : "\(low)–\(high)")% \(of.label)"
        }
        if isPace { return String(localized: "\(label) pace") }
        return training == nil ? label : String(localized: "\(label) heart rate")
    }

    /// In meters per second, or beats per minute. Nil when what it goes by isn't known.
    func range(for athlete: AthleteZones) -> ClosedRange<Double>? {
        guard let shares else {
            return Int(rawValue.suffix(1)).flatMap { athlete.heartRateZones[$0] }.map { Double($0.lowerBound)...Double($0.upperBound) }
        }
        if isPace {
            guard let vdot = athlete.vdot, vdot > 0 else { return nil }
            func speed(_ share: Double) -> Double {
                let vo2 = vdot * share
                return (-0.007546 * vo2 * vo2 + 5.000663 * vo2 + 29.54) / 60
            }
            return speed(shares.lowerBound)...speed(shares.upperBound)
        }
        guard let max = athlete.maxHeartRate else { return nil }
        func beats(_ share: Double) -> Double { (share * Double(max)).rounded() }
        return beats(shares.lowerBound)...beats(shares.upperBound)
    }
}

/// What an athlete's zones are worked out from. What is missing isn't known.
nonisolated struct AthleteZones: Sendable, Hashable {
    var vdot: Double?
    var maxHeartRate: Int?
    /// Zones 1 to 5, in beats per minute.
    var heartRateZones: [Int: ClosedRange<Int>] = [:]
}

nonisolated extension WorkoutStep {
    /// Nil also for one that this version doesn't know.
    var zone: TargetZone? {
        get { targetZone.flatMap(TargetZone.init(rawValue:)) }
        set { targetZone = newValue?.rawValue }
    }

    /// With the athlete's own range for its zone, as `WorkoutStructure.resolved` does.
    func resolved(for athlete: AthleteZones?, renew: Bool = false) -> WorkoutStep {
        guard let zone, renew || zoneRange == nil, let range = athlete.flatMap(zone.range) else { return self }
        var step = self
        step.zoneRange = range
        return step
    }

    /// The range that it has for its zone, if it has one.
    var zoneRange: ClosedRange<Double>? {
        get {
            guard let zone, let low = zone.isPace ? minSpeedMps : minHeartrate, let high = zone.isPace ? maxSpeedMps : maxHeartrate,
                  low <= high else { return nil }
            return low...high
        }
        set {
            guard let zone else { return }
            if zone.isPace {
                (minSpeedMps, maxSpeedMps) = (newValue?.lowerBound, newValue?.upperBound)
            } else {
                (minHeartrate, maxHeartrate) = (newValue?.lowerBound, newValue?.upperBound)
            }
        }
    }
}

nonisolated extension WorkoutStructure {
    mutating func changeSteps(_ change: (inout WorkoutStep) -> Void) {
        if warmup != nil { change(&warmup!) }
        if cooldown != nil { change(&cooldown!) }
        for block in blocks.indices {
            for step in blocks[block].steps.indices { change(&blocks[block].steps[step]) }
        }
    }

    /// With the athlete's own range in each step that has a zone. Steps that have one already keep it unless `renew` is
    /// set, and so does a step whose zone can't be worked out.
    func resolved(for athlete: AthleteZones, renew: Bool = false) -> WorkoutStructure {
        var structure = self
        structure.changeSteps { step in
            step = step.resolved(for: athlete, renew: renew)
        }
        return structure
    }
}

nonisolated extension WorkoutTemplate {
    func resolved(for athlete: AthleteZones) -> WorkoutTemplate {
        var workout = self
        workout.structure = structure?.resolved(for: athlete)
        return workout
    }

    /// As it's saved and shared: a step with a zone goes without the range it was for one athlete at one time.
    var withoutZoneRanges: WorkoutTemplate {
        var workout = self
        workout.structure?.changeSteps { $0.zoneRange = nil }
        return workout
    }
}
