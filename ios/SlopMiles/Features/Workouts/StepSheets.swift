import SwiftUI

/// Numbers stay close to their units on a wide page.
private let fieldRowWidth: CGFloat = 400

/// How long a step is: a time, a distance, or until the athlete ends it.
struct StepGoalEditor: View {
    enum Presets { case run, step }
    private enum Kind: Hashable { case time, distance, open }

    @Binding var step: WorkoutStep
    var isTreadmill: Bool
    var presets: Presets
    /// Called when the athlete picks another kind of length, with whether it's a distance.
    var onChoose: ((Bool) -> Void)?

    @Environment(\.units) private var units
    @State private var kind = Kind.time
    @State private var minutes = ""
    @State private var seconds = ""
    @State private var distance = ""
    /// Meters, or the athlete's miles or kilometers.
    @State private var inMeters = false
    /// Remembers the exact distance loaded into the text field so rounding for display doesn't mutate `step`.
    @State private var loadedDistance: (text: String, inMeters: Bool, meters: Double)?
    @FocusState private var focus: Field?
    private enum Field { case minutes, seconds, distance }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Picker("Length", selection: Binding(get: { kind }, set: choose)) {
                Text("Time").tag(Kind.time)
                // The distance a watch measures on a treadmill is a guess.
                if !isTreadmill { Text("Distance").tag(Kind.distance) }
                Text("Open").tag(Kind.open)
            }
            .pickerStyle(.segmented)
            switch kind {
            case .time:
                HStack(spacing: 8) {
                    number($minutes, .minutes, label: String(localized: "Minutes"))
                    Text("min").bodyFont(14).foregroundStyle(SlopTheme.muted)
                    number($seconds, .seconds, label: String(localized: "Seconds"))
                    Text("sec").bodyFont(14).foregroundStyle(SlopTheme.muted)
                }
                .frame(maxWidth: fieldRowWidth)
                chips(presets == .run ? [1200, 1800, 2700, 3600, 5400] : [30, 60, 120, 180, 300, 600]) { WorkoutStep(durationSeconds: $0) }
            case .distance:
                HStack(spacing: 8) {
                    number($distance, .distance, label: String(localized: "Distance"))
                    Picker("Unit", selection: $inMeters) {
                        Text("m").tag(true)
                        Text(units.unitLabel).tag(false)
                    }
                    .pickerStyle(.segmented)
                    .fixedSize()
                }
                .frame(maxWidth: fieldRowWidth)
                chips(presets == .run
                    ? units.units == .mi ? [3, 5, 6, 8, 10].map { $0 * 1609.344 } : [5000, 8000, 10000, 12000, 16000]
                    : [200, 400, 800, 1000, 1609.344]) { WorkoutStep(distanceMeters: $0) }
            case .open:
                Text("Runs until you press the Action button or double tap.").bodyFont(13).foregroundStyle(SlopTheme.muted)
            }
        }
        .onAppear(perform: load)
        .onChange(of: step) {
            if kind == .distance, let loaded = loadedDistance,
               loaded.meters == step.distanceMeters, loaded.text == distance, loaded.inMeters == inMeters {
                return
            }
            if parsed != Goal(step) { load() }
        }
        .onChange(of: [minutes, seconds, distance, "\(inMeters)"]) { write() }
    }

    private struct Goal: Equatable {
        var seconds: Double?
        var meters: Double?
        init(seconds: Double? = nil, meters: Double? = nil) { (self.seconds, self.meters) = (seconds, meters) }
        init(_ step: WorkoutStep) { self.init(seconds: step.durationSeconds, meters: step.distanceMeters) }
    }

    private var parsed: Goal {
        switch kind {
        case .time:
            let total = (Double(minutes) ?? 0) * 60 + (Double(seconds) ?? 0)
            return Goal(seconds: total > 0 ? total : nil)
        case .distance:
            let meters = inMeters ? Double(distance.replacing(",", with: ".")) : units.parseDistanceMeters(distance)
            return Goal(meters: meters.flatMap { $0 > 0 ? $0 : nil })
        case .open: return Goal()
        }
    }

    private func choose(_ next: Kind) {
        kind = next
        onChoose?(next == .distance)
        switch next {
        case .time: apply(WorkoutStep(durationSeconds: presets == .run ? 1800 : 180))
        case .distance: apply(WorkoutStep(distanceMeters: presets == .run ? units.metersPerUnit * 5 : 400))
        case .open: write()
        }
    }

    private func apply(_ goal: WorkoutStep) {
        (step.durationSeconds, step.distanceMeters) = (goal.durationSeconds, goal.distanceMeters)
        fixSplits()
        load()
    }

    private func write() {
        if kind == .distance, let loaded = loadedDistance,
           loaded.text == distance, loaded.inMeters == inMeters, step.distanceMeters == loaded.meters {
            return
        }
        let goal = parsed
        guard goal != Goal(step) else { return }
        loadedDistance = nil
        (step.durationSeconds, step.distanceMeters) = (goal.seconds, goal.meters)
        fixSplits()
    }

    /// Splits only make sense on a rep that's longer than one.
    private func fixSplits() {
        guard let split = step.splitMeters else { return }
        if (step.distanceMeters ?? 0) <= split || (step.distanceMeters ?? 0) > WorkoutStep.longStepMeters { step.splitMeters = nil }
    }

    private func load() {
        if let total = step.durationSeconds {
            kind = .time
            loadedDistance = nil
            minutes = total >= 60 ? "\(Int(total) / 60)" : ""
            seconds = Int(total) % 60 > 0 ? "\(Int(total) % 60)" : ""
        } else if let meters = step.distanceMeters {
            kind = .distance
            inMeters = meters < 1609 && (meters < 1000 || units.units == .mi)
            distance = (inMeters ? meters : units.distanceValue(meters: meters))
                .formatted(.number.precision(.fractionLength(0...2)).grouping(.never))
            loadedDistance = (distance, inMeters, meters)
        } else {
            kind = .open
            loadedDistance = nil
        }
    }

    private func number(_ text: Binding<String>, _ field: Field, label: String) -> some View {
        TextField(text: text, prompt: Text(verbatim: "0")) { Text(label) }
            .keyboardType(field == .distance ? .decimalPad : .numberPad)
            .focused($focus, equals: field)
            .slopField(focused: focus == field)
            .monoFont(16, weight: .semibold)
    }

    private func chips(_ values: [Double], _ goal: @escaping (Double) -> WorkoutStep) -> some View {
        FlowLayout(spacing: 6, lineSpacing: 6) {
            ForEach(values, id: \.self) { value in
                let preset = goal(value)
                let isOn = parsed == Goal(preset) || (preset.distanceMeters.map { abs($0 - (step.distanceMeters ?? 0)) < 5 } ?? false)
                Chip(units.goal(of: preset) ?? "", isOn: isOn) { apply(preset) }
            }
        }
    }
}

/// One step of a run: how long, how hard, and what for.
struct RunStepSheet: View {
    /// `pace` is how fast to run: the total duration of a step that goes by distance, else a pace per mile or km.
    private enum Target: Hashable { case none, pace, heartRate }

    @State var step: WorkoutStep
    var title: String
    var isTreadmill: Bool
    var isPart: Bool
    var onDelete: (() -> Void)?
    var onDone: (WorkoutStep) -> Void

    @Environment(\.units) private var units
    @Environment(\.dismiss) private var dismiss
    @Environment(AppSession.self) private var session: AppSession?
    @State private var target = Target.none
    /// Goes before `low` and `high`.
    @State private var zone: TargetZone?
    /// What the plan has for the zone, which stays as it is. Without it, it's what the athlete's zone is now.
    @State private var plannedRange: ClosedRange<Double>?
    /// The fields for a range of one's own in percent. `zone` is what they say, or nil while they don't make sense.
    @State private var percent: (low: String, high: String)?
    /// Also while the distance is empty, as it is halfway through typing another.
    @State private var goesByDistance = false
    /// The fields as loaded, and the step they came from, so its exact target stays when nobody touched it.
    @State private var loaded: (low: String, high: String, step: WorkoutStep)?
    @State private var low = ""
    @State private var high = ""
    @State private var speed = ""
    @State private var incline = ""
    @State private var cue = ""
    @State private var error: ErrorMessage?
    @FocusState private var focus: Field?
    private enum Field { case low, high, speed, incline, cue, description, lowPercent, highPercent }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !isPart {
                        Picker("Kind", selection: Binding(get: { step.purpose ?? "work" }, set: { step.purpose = $0 })) {
                            Text("Run").tag("work")
                            Text("Recovery").tag("recovery")
                        }
                        .pickerStyle(.segmented)
                    }
                    FieldLabel(String(localized: "Length")) {
                        StepGoalEditor(step: $step, isTreadmill: isTreadmill, presets: .step) { byDistance in
                            // A pace isn't a duration, or the other way round.
                            if target == .pace, byDistance != goesByDistance { (low, high) = ("", "") }
                            goesByDistance = byDistance
                        }
                    }
                    if isTreadmill { beltFields }
                    targetFields
                    FieldLabel(String(localized: "How It Should Feel")) {
                        TextField("Hard but controlled", text: $cue)
                            .focused($focus, equals: .cue)
                            .slopField(focused: focus == .cue)
                    }
                    if let description = step.description {
                        // What the coach wrote about the step, to change or clear.
                        FieldLabel(String(localized: "Description")) {
                            TextField("Description", text: Binding(get: { description }, set: { step.description = $0 }), axis: .vertical)
                                .lineLimit(2...5)
                                .focused($focus, equals: .description)
                                .slopField(focused: focus == .description, minHeight: 72)
                        }
                    }
                    if let onDelete {
                        Button("Delete Step", systemImage: "trash", role: .destructive) {
                            dismiss()
                            onDelete()
                        }
                        .labelStyle(TightLabelStyle())
                        .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText, minHeight: 44))
                        .frame(maxWidth: .infinity)
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .slopScreenBackground()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", role: .confirm, action: finish).confirmButtonStyle() }
            }
        }
        .onAppear(perform: load)
        // For the maximum heart rate.
        .task { if let session, session.fitness == nil { await session.loadFitness() } }
        .errorAlert($error)
    }

    private var athlete: AthleteZones { session?.athleteZones ?? AthleteZones() }

    /// The fields for a pace between two speeds. Empty while the distance is, as it is halfway through typing another.
    private func paceTexts(_ speeds: ClosedRange<Double>) -> (low: String, high: String) {
        func text(_ speed: Double) -> String {
            guard goesByDistance else { return units.paceClock(speedMps: speed) }
            return step.distanceMeters.map { UnitFormatter.duration(seconds: $0 / speed) } ?? ""
        }
        return (text(speeds.upperBound), text(speeds.lowerBound))
    }

    /// What was typed, or the zone. Empty when what the zone goes by isn't known.
    private var shown: (low: String, high: String) {
        guard let zone else { return (low, high) }
        guard let range = plannedRange ?? zone.range(for: athlete) else { return ("", "") }
        return zone.isPace ? paceTexts(range) : ("\(Int(range.lowerBound))", "\(Int(range.upperBound))")
    }

    private func zoneChips(
        _ title: String, _ zones: [TargetZone], percentOf: TargetZone.PercentOf? = nil, hint: LocalizedStringKey?
    ) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).bodyFont(13).foregroundStyle(SlopTheme.muted)
            FlowLayout(spacing: 6, lineSpacing: 6) {
                ForEach(zones, id: \.self) { choice in
                    Chip(choice.label, isOn: zone == choice) {
                        // Tapping the selected one again leaves no target.
                        let isOn = zone == choice
                        removeTarget()
                        if !isOn { zone = choice }
                    }
                }
                if percentOf != nil {
                    Chip(String(localized: "Custom %"), isOn: percent != nil) {
                        let isOn = percent != nil
                        removeTarget()
                        if !isOn {
                            percent = ("", "")
                            focus = .lowPercent
                        }
                    }
                }
            }
            if let percentOf, percent != nil {
                HStack(spacing: 8) {
                    field("", text: percentText(\.low, percentOf), .lowPercent)
                        .accessibilityLabel("Lowest percent")
                    Text("to").bodyFont(14).foregroundStyle(SlopTheme.muted)
                    field("", text: percentText(\.high, percentOf), .highPercent)
                        .accessibilityLabel("Highest percent")
                    Text(percentOf == .vo2max ? String(localized: "% of VO2max") : String(localized: "% of max"))
                        .bodyFont(14).foregroundStyle(SlopTheme.muted)
                }
                .frame(maxWidth: fieldRowWidth)
            }
            if let hint { Text(hint).bodyFont(13).foregroundStyle(SlopTheme.muted) }
        }
    }

    private func removeTarget() {
        (low, high, zone, plannedRange, percent) = ("", "", nil, nil, nil)
    }

    private func percentText(
        _ end: WritableKeyPath<(low: String, high: String), String>, _ of: TargetZone.PercentOf
    ) -> Binding<String> {
        Binding(get: { percent?[keyPath: end] ?? "" }, set: { next in
            guard var texts = percent, texts[keyPath: end] != next else { return }
            texts[keyPath: end] = next
            percent = texts
            plannedRange = nil
            // One alone stands for both ends.
            let filled = [texts.low, texts.high].compactMap(\.nonEmpty)
            let values = filled.compactMap { Double($0.replacing(",", with: ".")) }
            zone = if let first = values.first, let last = values.last, values.count == filled.count {
                TargetZone.percent(of, first, last)
            } else { nil }
        })
    }

    @ViewBuilder private var heartRateZones: some View {
        let athlete = athlete
        zoneChips(
            athlete.maxHeartRate.map { String(localized: "From your max heart rate (\($0) bpm)") } ?? String(localized: "By max heart rate"),
            TargetZone.trainingHeartRates, percentOf: .hrmax,
            hint: athlete.maxHeartRate == nil && session?.fitness != nil
                ? "Enter your max heart rate in Settings to get heart rates for these." : nil
        )
        zoneChips(
            session?.fitness?.health?.zonesSource == "apple_health"
                ? String(localized: "Your Apple Health zones") : String(localized: "Heart rate zones"),
            TargetZone.numberedHeartRates,
            hint: athlete.maxHeartRate != nil && athlete.heartRateZones.isEmpty && session?.fitness != nil
                ? "These get heart rates once your runs have synced." : nil
        )
    }

    @ViewBuilder private var paceZones: some View {
        let vdot = athlete.vdot
        zoneChips(
            vdot.map { String(localized: "From your VDOT (\($0.formatted(.number.precision(.fractionLength(1)))))") } ?? String(localized: "By VDOT"),
            TargetZone.paces, percentOf: .vo2max,
            hint: vdot == nil && session != nil ? "Set your VDOT in Races to get a pace for these." : nil
        )
    }

    private var beltFields: some View {
        HStack(alignment: .top, spacing: 12) {
            FieldLabel(units.units == .mi ? String(localized: "Speed (mph)") : String(localized: "Speed (km/h)")) {
                field("6.0", text: $speed, .speed)
            }
            FieldLabel(String(localized: "Incline (%)")) { field("1", text: $incline, .incline) }
        }
        .frame(maxWidth: fieldRowWidth)
    }

    private var targetFields: some View {
        FieldLabel(isTreadmill ? String(localized: "Heart Rate") : String(localized: "Target")) {
            if !isTreadmill {
                Picker("Target", selection: $target) {
                    Text("None").tag(Target.none)
                    Text(goesByDistance ? "Duration" : "Pace").tag(Target.pace)
                    Text("Heart Rate").tag(Target.heartRate)
                }
                .pickerStyle(.segmented)
                .onChange(of: target) { old, _ in if old != .none { removeTarget() } }
            }
            if isTreadmill || target != .none {
                let isPace = target == .pace && !isTreadmill
                let isDuration = isPace && goesByDistance
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 8) {
                        field(isDuration ? "3:10" : isPace ? "8:00" : "140", text: typed(\.low, $low), .low)
                        Text("to").bodyFont(14).foregroundStyle(SlopTheme.muted)
                        field(isDuration ? "3:15" : isPace ? "8:15" : "150", text: typed(\.high, $high), .high)
                        Text(isDuration ? String(localized: "total") : isPace ? "/\(units.unitLabel)" : "bpm")
                            .bodyFont(14).foregroundStyle(SlopTheme.muted)
                    }
                    .frame(maxWidth: fieldRowWidth)
                    if isPace { paceZones } else { heartRateZones }
                }
                .padding(.top, isTreadmill ? 0 : 4)
            }
        }
    }

    /// A target the athlete types over is no longer the zone's.
    private func typed(_ end: KeyPath<(low: String, high: String), String>, _ text: Binding<String>) -> Binding<String> {
        Binding(get: { shown[keyPath: end] }, set: { next in
            guard next != shown[keyPath: end] else { return }
            (low, high) = shown
            (zone, plannedRange, percent) = (nil, nil, nil)
            text.wrappedValue = next
        })
    }

    private func field(_ prompt: String, text: Binding<String>, _ field: Field) -> some View {
        // An example beside a zone could pass for its target.
        TextField((zone != nil || percent != nil) && (field == .low || field == .high) ? "" : prompt, text: text)
            .keyboardType(.numbersAndPunctuation)
            .autocorrectionDisabled()
            .focused($focus, equals: field)
            .slopField(focused: focus == field)
            .monoFont(16, weight: .semibold)
    }

    private func load() {
        cue = step.cue ?? ""
        goesByDistance = step.distanceMeters != nil
        if isTreadmill, let slow = step.minSpeedMps, let fast = step.maxSpeedMps {
            let (from, to) = (String(format: "%.1f", slow / units.speedUnitMps), String(format: "%.1f", fast / units.speedUnitMps))
            speed = from == to ? from : "\(from)-\(to)"
        }
        incline = step.inclinePercent.map { $0.formatted(.number.precision(.fractionLength(0...1))) } ?? ""
        if let saved = step.zone {
            (zone, plannedRange) = (saved, step.zoneRange)
            target = saved.isPace ? .pace : .heartRate
            if case .percent(_, let range) = saved {
                percent = (TargetZone.text(range.lowerBound), TargetZone.text(range.upperBound))
            }
        } else if let from = step.minHeartrate, let to = step.maxHeartrate {
            (target, low, high) = (.heartRate, "\(Int(from))", "\(Int(to))")
        } else if !isTreadmill, let slow = step.minSpeedMps, let fast = step.maxSpeedMps {
            target = .pace
            (low, high) = paceTexts(min(slow, fast)...max(slow, fast))
            loaded = (low, high, step)
        }
    }

    private struct Unreadable: LocalizedError {
        var errorDescription: String?
    }

    /// Both ends of a range, where one alone stands for both.
    private func range(_ parse: (String) -> Double?, hint: String) throws -> ClosedRange<Double>? {
        let texts = [low, high].compactMap(\.nonEmpty)
        guard !texts.isEmpty else { return nil }
        let values = texts.compactMap(parse)
        guard values.count == texts.count, let least = values.min(), let most = values.max() else { throw Unreadable(errorDescription: hint) }
        return least...most
    }

    private func finish() {
        do {
            var result = step
            result.cue = cue.nonEmpty
            result.description = step.description?.nonEmpty
            (result.minSpeedMps, result.maxSpeedMps, result.minHeartrate, result.maxHeartrate, result.inclinePercent) = (nil, nil, nil, nil, nil)
            result.targetZone = nil
            if isTreadmill {
                if let speed = speed.nonEmpty {
                    let values = speed.replacing(",", with: ".").split(whereSeparator: { "-–".contains($0) })
                        .map { Double($0.trimmingCharacters(in: .whitespaces)) }
                    guard (1...2).contains(values.count), let least = values.compactMap(\.self).min(), !values.contains(nil) else {
                        throw Unreadable(errorDescription: String(localized: "Enter the speed as on the belt, such as 6.5."))
                    }
                    result.minSpeedMps = least * units.speedUnitMps
                    result.maxSpeedMps = (values.compactMap(\.self).max() ?? least) * units.speedUnitMps
                }
                if let incline = incline.nonEmpty {
                    guard let percent = Double(incline.replacing(",", with: ".")) else {
                        throw Unreadable(errorDescription: String(localized: "Enter the incline in percent, such as 1.5."))
                    }
                    result.inclinePercent = percent
                }
            }
            if target == .pace, !isTreadmill, goesByDistance, step.distanceMeters == nil {
                throw Unreadable(errorDescription: String(localized: "Enter how far the step goes, such as 800."))
            }
            if let zone {
                // Only the zone, unless the plan already has a range for it.
                result.zone = zone
                result.zoneRange = plannedRange
            } else if percent != nil {
                throw Unreadable(errorDescription: target == .pace && !isTreadmill
                    ? String(localized: "Enter percentages of VO2max from 30 to 120, such as 75.")
                    : String(localized: "Enter percentages of your max heart rate from 30 to 100, such as 75."))
            } else if target == .pace, !isTreadmill {
                if let loaded, (loaded.low, loaded.high) == (low, high), loaded.step.distanceMeters == step.distanceMeters {
                    (result.minSpeedMps, result.maxSpeedMps) = (loaded.step.minSpeedMps, loaded.step.maxSpeedMps)
                } else {
                    let hint = goesByDistance
                        ? String(localized: "Enter how long the distance should take, such as 3:15.")
                        : String(localized: "Enter a pace as minutes and seconds, such as 8:15.")
                    // Left empty, the examples in the fields could pass for the target.
                    guard let times = try range(Self.seconds, hint: hint) else { throw Unreadable(errorDescription: hint) }
                    let meters = step.distanceMeters ?? units.metersPerUnit
                    result.minSpeedMps = meters / times.upperBound
                    result.maxSpeedMps = meters / times.lowerBound
                }
            } else if target == .heartRate || isTreadmill {
                let hint = String(localized: "Enter heart rates in beats per minute, such as 150.")
                let beats = try range({ Double($0) }, hint: hint)
                if beats == nil, !isTreadmill { throw Unreadable(errorDescription: hint) }
                (result.minHeartrate, result.maxHeartrate) = (beats?.lowerBound, beats?.upperBound)
            }
            // Checked as part of a workout, where the rules are.
            var alone = result
            alone.purpose = "work"
            _ = try WorkoutTemplate(
                title: "-", workoutType: .easy, treadmill: isTreadmill ? true : nil,
                structure: WorkoutStructure(blocks: [.init(repeat: 1, steps: [alone])])
            ).validated()
            onDone(result)
            dismiss()
        } catch {
            self.error = ErrorMessage("Check this step", error)
        }
    }

    /// "8:15", "105:00" or "1:45:00" as seconds.
    private static func seconds(_ text: String) -> Double? {
        guard let match = text.wholeMatch(of: /\s*(?:(\d{1,2}):([0-5]\d)|(\d{1,3})):([0-5]\d)\s*/),
              let minutes = (match.2 ?? match.3).flatMap({ Double($0) }), let seconds = Double(match.4) else { return nil }
        let total = (match.1.flatMap { Double($0) } ?? 0) * 3600 + minutes * 60 + seconds
        return total > 0 ? total : nil
    }
}

/// An exercise or a rest.
struct StrengthStepSheet: View {
    @State var step: StrengthStep
    var title: String
    var isPart: Bool
    var onDelete: (() -> Void)?
    var onDone: (StrengthStep) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var goesByTime = false
    @State private var name = ""
    @State private var reps = ""
    @State private var seconds = ""
    @State private var how = ""
    @State private var error: ErrorMessage?
    @FocusState private var focus: Field?
    private enum Field { case name, reps, seconds, how }

    private var isRest: Bool { !isPart && step.purpose == "recovery" }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    if !isPart {
                        Picker("Kind", selection: Binding(get: { step.purpose ?? "work" }, set: { step.purpose = $0 })) {
                            Text("Exercise").tag("work")
                            Text("Rest").tag("recovery")
                        }
                        .pickerStyle(.segmented)
                    }
                    if !isRest {
                        FieldLabel(String(localized: "Name")) {
                            TextField(isPart ? "Hip mobility" : "Bulgarian split squat", text: $name)
                                .focused($focus, equals: .name)
                                .slopField(focused: focus == .name)
                        }
                    }
                    FieldLabel(isRest ? String(localized: "Length") : String(localized: "How Much")) {
                        if !isRest {
                            Picker("How much", selection: $goesByTime) {
                                Text("Reps").tag(false)
                                Text("Time").tag(true)
                            }
                            .pickerStyle(.segmented)
                        }
                        if goesByTime || isRest {
                            HStack(spacing: 8) {
                                TextField("60", text: $seconds)
                                    .keyboardType(.numberPad)
                                    .focused($focus, equals: .seconds)
                                    .slopField(focused: focus == .seconds)
                                    .monoFont(16, weight: .semibold)
                                Text("sec").bodyFont(14).foregroundStyle(SlopTheme.muted)
                            }
                            .frame(maxWidth: fieldRowWidth / 2)
                        } else {
                            TextField("10/leg", text: $reps)
                                .focused($focus, equals: .reps)
                                .slopField(focused: focus == .reps)
                                .monoFont(16, weight: .semibold)
                        }
                    }
                    if !isRest {
                        FieldLabel(String(localized: "How to Do It")) {
                            TextField("Back foot on a bench, chest up…", text: $how, axis: .vertical)
                                .lineLimit(2...5)
                                .focused($focus, equals: .how)
                                .slopField(focused: focus == .how, minHeight: 72)
                        }
                    }
                    if let onDelete {
                        Button("Delete Step", systemImage: "trash", role: .destructive) {
                            dismiss()
                            onDelete()
                        }
                        .labelStyle(TightLabelStyle())
                        .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText, minHeight: 44))
                        .frame(maxWidth: .infinity)
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .slopScreenBackground()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done", role: .confirm, action: finish).confirmButtonStyle() }
            }
        }
        .onAppear {
            (name, reps, how) = (step.name ?? "", step.reps ?? "", step.description ?? "")
            seconds = step.durationSeconds.map { "\(Int($0))" } ?? ""
            goesByTime = step.durationSeconds != nil
        }
        .errorAlert($error)
    }

    private func finish() {
        var result = StrengthStep(purpose: step.purpose)
        if goesByTime || isRest { result.durationSeconds = Double(seconds).flatMap { $0 > 0 ? $0 : nil } } else { result.reps = reps.nonEmpty }
        if !isRest { (result.name, result.description) = (name.nonEmpty, how.nonEmpty) }
        do {
            var alone = result
            alone.purpose = "work"
            if isPart || isRest { alone.name = alone.name ?? "-" }
            _ = try WorkoutTemplate(
                title: "-", workoutType: .strength, strengthStructure: StrengthStructure(blocks: [.init(repeat: 1, steps: [alone])])
            ).validated()
            onDone(result)
            dismiss()
        } catch {
            self.error = ErrorMessage("Check this step", error)
        }
    }
}
