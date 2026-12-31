import Charts
import SwiftUI

/// Training load, intensity, endurance and VO2max trends (FitnessCharts.tsx). Charts without
/// enough data stay hidden.
struct FitnessCharts: View {
    let fitness: FitnessResponse

    @Environment(AppSession.self) private var session
    @Environment(\.isSplit) private var isSplit
    @State private var parsed: ParsedFitness

    init(fitness: FitnessResponse) {
        self.fitness = fitness
        _parsed = State(initialValue: ParsedFitness(fitness))
    }

    private var watchLabel: String { DataSources.watchLabel(session.settings?.dataSource) }

    var body: some View {
        let showWeeks = parsed.weeks.count { $0.total > 0 } >= 2
        let showVo2 = parsed.watch.count >= 2 || fitness.vdotTrend.count >= 2

        Group {
            if parsed.load.count < 14, !showWeeks, parsed.decoupling.count < 3, !showVo2 {
                Text(fitness.health == nil
                    ? "Charts appear here once SlopMiles has your runs."
                    : "Charts appear here after a couple of weeks of runs with heart rate.")
                    .bodyFont(13)
                    .foregroundStyle(SlopTheme.muted)
            } else {
                // Two to a line where there is room, each line's charts starting level at the top.
                LazyVGrid(
                    columns: Array(repeating: GridItem(.flexible(), spacing: 40, alignment: .top), count: isSplit ? 2 : 1),
                    alignment: .leading,
                    spacing: 36
                ) {
                    if parsed.load.count >= 14 { LoadChartSection(load: parsed.load) }
                    if showWeeks { WeekChartSection(weeks: parsed.weeks, zones: fitness.health?.zones ?? []) }
                    if parsed.decoupling.count >= 3 { DecouplingChartSection(runs: parsed.decoupling, todayDate: parsed.todayDate) }
                    if showVo2 {
                        VO2ChartSection(
                            vdot: parsed.vdot, watch: parsed.watch.count >= 2 ? parsed.watch : [],
                            efforts: parsed.efforts, todayDate: parsed.todayDate, watchLabel: watchLabel
                        )
                    }
                }
            }
        }
        .onChange(of: fitness) { _, latest in parsed = ParsedFitness(latest) }
    }
}

private struct ParsedFitness {
    let todayDate: Date
    let load: [LoadPoint]
    let weeks: [WeekPoint]
    let decoupling: [ValuePoint]
    let watch: [ValuePoint]
    let vdot: [ValuePoint]
    let efforts: Set<String>

    init(_ fitness: FitnessResponse) {
        let today = DateFormatting.parseDay(fitness.todayIso) ?? .now
        todayDate = today
        load = (fitness.health?.load ?? []).compactMap(LoadPoint.init)
        weeks = (fitness.health?.zoneWeeks ?? []).map(WeekPoint.init)
        decoupling = (fitness.health?.decoupling ?? []).compactMap(ValuePoint.init)
        watch = (fitness.health?.vo2Max ?? []).compactMap(ValuePoint.init)
        let steps = fitness.vdotTrend.compactMap(ValuePoint.init)
        if let current = fitness.currentVdot {
            vdot = (steps.filter { $0.id != fitness.todayIso } + [ValuePoint(id: fitness.todayIso, date: today, value: current.value)])
                .sorted { $0.date < $1.date }
        } else {
            vdot = steps.sorted { $0.date < $1.date }
        }
        efforts = Set(fitness.vdotHistory.compactMap(\.effortDate))
    }
}

/// Checked for contrast and color blindness on the app's light and dark grounds.
private enum ChartPalette {
    static let fitness = Color(light: 0x257DE0, dark: 0x338CED)
    static let fatigue = Color(light: 0xF47230, dark: 0xE76624)
    static let easy = Color(light: 0x84B9F3, dark: 0x1757AC)
    static let moderate = Color(light: 0x2370CD, dark: 0x519CED)
    static let hard = Color(light: 0x0E3D7E, dark: 0xB6D5F8)
    static let muted = Color(light: 0x78716C, dark: 0xA8A29E)
}

private enum ChartFormat {
    static func whole(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0))) }
    static func oneDecimal(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(1))) }
    static func percent(_ value: Double) -> String { value.formatted(.percent.precision(.fractionLength(0))) }
    static func signed(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0)).sign(strategy: .always(includingZero: false)))
    }

    static func nearest<Point>(_ points: [Point], to target: Date?, date: (Point) -> Date) -> Point? {
        guard let target else { return nil }
        return points.min { abs(date($0).timeIntervalSince(target)) < abs(date($1).timeIntervalSince(target)) }
    }

    static func axisText(_ text: String) -> some View {
        Text(text).bodyFont(11).foregroundStyle(SlopTheme.muted)
    }

    static var monthAxis: some AxisContent {
        AxisMarks(values: .stride(by: .month)) { value in
            AxisValueLabel(anchor: .top) {
                if let date = value.as(Date.self) { axisText(date.formatted(.dateTime.month(.abbreviated))) }
            }
        }
    }

    static func valueAxis(_ label: @escaping (Double) -> String) -> some AxisContent {
        AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
            AxisGridLine(stroke: StrokeStyle(lineWidth: 1)).foregroundStyle(SlopTheme.border)
            AxisValueLabel {
                if let number = value.as(Double.self) { axisText(label(number)) }
            }
        }
    }
}

// MARK: Fitness and fatigue

private struct LoadChartSection: View {
    let load: [LoadPoint]
    @State private var selection: Date?

    var body: some View {
        let today = load[load.count - 1]
        let monthAgo = load.count > 28 ? load[load.count - 29] : nil
        let selected = ChartFormat.nearest(load, to: selection, date: \.date)
        ChartSection(
            title: String(localized: "Fitness & Fatigue"),
            subtitle: String(localized: "Training load from heart rate. Fitness builds over about six weeks of training; fatigue follows the last seven days. Form is the gap between them going into the day."),
            legend: [
                .init(label: String(localized: "Fitness"), color: ChartPalette.fitness, shape: .line),
                .init(label: String(localized: "Fatigue"), color: ChartPalette.fatigue, shape: .line),
            ],
            readout: selected.map {
                "\($0.date.monthDay): fitness \(ChartFormat.whole($0.fitness)), fatigue \(ChartFormat.whole($0.fatigue)), form \(ChartFormat.signed($0.form))"
            },
            headers: [String(localized: "Date"), String(localized: "Fitness"), String(localized: "Fatigue"), String(localized: "Form")],
            rows: {
                stride(from: load.count - 1, through: 0, by: -7).map { index in
                    let day = load[index]
                    return [day.date.monthDay, ChartFormat.whole(day.fitness), ChartFormat.whole(day.fatigue), ChartFormat.signed(day.form)]
                }
            }
        ) {
            StatStrip(items: [
                StatStripItem(
                    label: String(localized: "Fitness"), value: ChartFormat.whole(today.fitness),
                    footnote: monthAgo.map { String(localized: "\(ChartFormat.signed(today.fitness - $0.fitness)) in 4 weeks") }
                ),
                StatStripItem(label: String(localized: "Fatigue"), value: ChartFormat.whole(today.fatigue), footnote: String(localized: "today")),
                StatStripItem(
                    label: String(localized: "Form"), value: ChartFormat.signed(today.form),
                    footnote: today.form >= 0 ? String(localized: "rested going into today") : String(localized: "tired going into today")
                ),
            ])
        } chart: {
            Chart {
                ForEach(load) { day in
                    LineMark(x: .value("Date", day.date), y: .value("Load", day.fatigue), series: .value("Series", "Fatigue"))
                        .foregroundStyle(ChartPalette.fatigue)
                    LineMark(x: .value("Date", day.date), y: .value("Load", day.fitness), series: .value("Series", "Fitness"))
                        .foregroundStyle(ChartPalette.fitness)
                }
                .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                if let selected {
                    RuleMark(x: .value("Date", selected.date)).foregroundStyle(SlopTheme.borderStrong)
                    PointMark(x: .value("Date", selected.date), y: .value("Load", selected.fatigue)).foregroundStyle(ChartPalette.fatigue)
                    PointMark(x: .value("Date", selected.date), y: .value("Load", selected.fitness)).foregroundStyle(ChartPalette.fitness)
                }
            }
            .chartXScale(domain: load[0].date...today.date)
            .chartXAxis { ChartFormat.monthAxis }
            .chartYAxis { ChartFormat.valueAxis { ChartFormat.whole($0) } }
            .chartXSelection(value: $selection)
        }
    }
}

// MARK: Easy and hard minutes

private struct WeekChartSection: View {
    let weeks: [WeekPoint]
    let zones: [FitnessHealth.HeartRateZone]
    @Environment(\.slop) private var theme
    @State private var selection: String?

    var body: some View {
        let total = weeks.reduce(0) { $0 + $1.total }
        let easyShare = weeks.reduce(0) { $0 + $1.easy } / total
        let selected = weeks.first { $0.id == selection }
        let zoneTop = { (zone: Int) in zones.first { $0.zone == zone }?.maxBpm ?? 0 }
        let step = max(1, (weeks.map(\.total).max() ?? 60) / 60 / 4).rounded(.up) * 60
        let labeled = Set(weeks.enumerated().filter { $0.offset % 3 == 0 }.map(\.element.id))
        ChartSection(
            title: String(localized: "Easy vs. Hard"),
            subtitle: String(localized: "Weekly run time by heart rate. \(ChartFormat.percent(easyShare)) was easy over the last \(weeks.count) weeks; about 80% is a common target."),
            legend: [
                .init(label: String(localized: "Easy (to \(zoneTop(2)) bpm)"), color: ChartPalette.easy, shape: .square),
                .init(label: String(localized: "Moderate (to \(zoneTop(3)))"), color: ChartPalette.moderate, shape: .square),
                .init(label: String(localized: "Hard"), color: ChartPalette.hard, shape: .square),
            ],
            readout: selected.map {
                "\(DateFormatting.monthDay($0.id)): easy \(UnitFormatter.minutes($0.easy)), moderate \(UnitFormatter.minutes($0.moderate)), hard \(UnitFormatter.minutes($0.hard))"
            },
            headers: [String(localized: "Week of"), String(localized: "Easy"), String(localized: "Mod."), String(localized: "Hard"), String(localized: "Easy share")],
            rows: {
                weeks.reversed().map {
                    [
                        DateFormatting.monthDay($0.id), UnitFormatter.minutes($0.easy), UnitFormatter.minutes($0.moderate),
                        UnitFormatter.minutes($0.hard), $0.total > 0 ? ChartFormat.percent($0.easy / $0.total) : "—",
                    ]
                }
            }
        ) {
            EmptyView()
        } chart: {
            Chart(weeks) { week in
                ForEach(week.segments, id: \.name) { segment in
                    // The outline is the gap between segments.
                    BarMark(x: .value("Week", week.id), yStart: .value("Start", segment.start), yEnd: .value("End", segment.end), width: .ratio(0.72))
                        .foregroundStyle(color(segment.name))
                        .opacity(selected == nil || selected?.id == week.id ? 1 : 0.45)
                        .accessibilityLabel(DateFormatting.monthDay(week.id))
                        .accessibilityValue("\(segment.name.label) \(UnitFormatter.minutes(segment.end - segment.start))")
                }
                ForEach(week.segments.dropFirst(), id: \.name) { segment in
                    if segment.end > segment.start, segment.start > 0 {
                        RectangleMark(x: .value("Week", week.id), y: .value("Gap", segment.start), width: .ratio(0.72), height: 2)
                            .foregroundStyle(theme.ground)
                            .accessibilityHidden(true)
                    }
                }
            }
            .chartXAxis {
                AxisMarks { value in
                    AxisValueLabel(collisionResolution: .disabled) {
                        // Every third week, or the labels run into each other.
                        if let day = value.as(String.self), labeled.contains(day) {
                            ChartFormat.axisText(DateFormatting.monthDay(day)).fixedSize()
                        }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .stride(by: step)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 1)).foregroundStyle(SlopTheme.border)
                    AxisValueLabel {
                        if let minutes = value.as(Double.self) { ChartFormat.axisText("\(Int(minutes / 60))h") }
                    }
                }
            }
            .chartXSelection(value: $selection)
        }
    }

    private func color(_ segment: WeekPoint.Name) -> Color {
        switch segment {
        case .easy: ChartPalette.easy
        case .moderate: ChartPalette.moderate
        case .hard: ChartPalette.hard
        }
    }
}

// MARK: Endurance

private struct DecouplingChartSection: View {
    private static let decouplingLimit = 5.0

    let runs: [ValuePoint]
    let todayDate: Date
    @State private var selection: Date?

    var body: some View {
        let selected = ChartFormat.nearest(runs, to: selection, date: \.date)
        let start = runs[0].date
        ChartSection(
            title: String(localized: "Endurance"),
            subtitle: String(localized: "How much pace slips against heart rate from the first half to the second, on easy outdoor runs of 45 minutes or more. Under 5% means your endurance held up."),
            legend: [],
            readout: selected.map { "\($0.date.monthDay): \(ChartFormat.oneDecimal($0.value))%" },
            headers: [String(localized: "Run"), String(localized: "Drift")],
            rows: { runs.reversed().map { [$0.date.monthDay, "\(ChartFormat.oneDecimal($0.value))%"] } }
        ) {
            EmptyView()
        } chart: {
            Chart {
                ForEach(runs) { run in
                    PointMark(x: .value("Date", run.date), y: .value("Drift", run.value))
                        .foregroundStyle(ChartPalette.fitness)
                        .symbolSize(run.id == selected?.id ? 110 : 50)
                }
                RuleMark(y: .value("Limit", Self.decouplingLimit))
                    .foregroundStyle(SlopTheme.muted)
                    .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                    .annotation(position: .top, alignment: .trailing, spacing: 2) { ChartFormat.axisText(String(localized: "5% limit")) }
            }
            .chartXScale(domain: start...max(start, todayDate))
            .chartXAxis { ChartFormat.monthAxis }
            .chartYAxis { ChartFormat.valueAxis { "\(ChartFormat.whole($0))%" } }
            .chartXSelection(value: $selection)
        }
    }
}

// MARK: VDOT and VO2max

private struct VO2ChartSection: View {
    let vdot: [ValuePoint]
    let watch: [ValuePoint]
    let efforts: Set<String>
    let todayDate: Date
    let watchLabel: String
    @State private var selection: Date?

    var body: some View {
        let start = min(vdot.first?.date ?? todayDate, watch.first?.date ?? todayDate)
        let end = max(todayDate, vdot.last?.date ?? todayDate, watch.last?.date ?? todayDate)
        let values = (vdot + watch).map(\.value)
        let selectedWatch = ChartFormat.nearest(watch, to: selection, date: \.date)
        let selectedDate = selectedWatch?.date ?? selection
        let selectedVdot = selectedDate.flatMap { date in vdot.last { $0.date <= date } }
        var readout: String?
        if let selectedDate {
            let parts = [
                selectedVdot.map { "VDOT \(ChartFormat.oneDecimal($0.value))" },
                selectedWatch.map { "\(watchLabel) \(ChartFormat.oneDecimal($0.value))" },
            ].compactMap(\.self)
            readout = "\(selectedDate.monthDay): \(parts.joined(separator: ", "))"
        }
        return ChartSection(
            title: watch.isEmpty ? String(localized: "VDOT") : String(localized: "VDOT & VO2max"),
            subtitle: watch.isEmpty
                ? String(localized: "Your VDOT by the date of the effort behind it.")
                : String(localized: "VDOT comes from your races and hard efforts. The dots are \(watchLabel) estimates from everyday runs."),
            legend: watch.isEmpty ? [] : (vdot.isEmpty ? [] : [.init(label: "VDOT", color: ChartPalette.fitness, shape: .line)])
                + [.init(label: String(localized: "\(watchLabel) VO2max"), color: ChartPalette.muted, shape: .dot)],
            readout: readout,
            headers: [String(localized: "Date"), "VDOT"] + (watch.isEmpty ? [] : [watchLabel]),
            rows: {
                let vdotByDay = Dictionary(vdot.map { ($0.id, $0.value) }, uniquingKeysWith: { first, _ in first })
                let watchByDay = Dictionary(watch.map { ($0.id, $0.value) }, uniquingKeysWith: { first, _ in first })
                return Set(vdotByDay.keys).union(watchByDay.keys).sorted(by: >).map { day in
                    [DateFormatting.monthDay(day), vdotByDay[day].map(ChartFormat.oneDecimal) ?? "—"]
                        + (watch.isEmpty ? [] : [watchByDay[day].map(ChartFormat.oneDecimal) ?? "—"])
                }
            }
        ) {
            EmptyView()
        } chart: {
            Chart {
                ForEach(watch) { point in
                    PointMark(x: .value("Date", point.date), y: .value("VO2max", point.value))
                        .foregroundStyle(ChartPalette.muted)
                        .symbolSize(point.id == selectedWatch?.id ? 70 : 18)
                }
                ForEach(vdot) { point in
                    LineMark(x: .value("Date", point.date), y: .value("VO2max", point.value))
                        .foregroundStyle(ChartPalette.fitness)
                        .lineStyle(StrokeStyle(lineWidth: 2))
                        .interpolationMethod(.stepEnd)
                }
                ForEach(vdot.filter { efforts.contains($0.id) }) { point in
                    PointMark(x: .value("Date", point.date), y: .value("VO2max", point.value))
                        .foregroundStyle(ChartPalette.fitness)
                        .symbolSize(50)
                }
            }
            .chartXScale(domain: start...max(start, end))
            .chartYScale(domain: ((values.min() ?? 40) - 1).rounded(.down)...((values.max() ?? 50) + 1).rounded(.up))
            .chartXAxis { ChartFormat.monthAxis }
            .chartYAxis { ChartFormat.valueAxis { ChartFormat.whole($0) } }
            .chartXSelection(value: $selection)
        }
    }
}

// MARK: - Points

private struct LoadPoint: Identifiable {
    let date: Date
    let fitness: Double
    let fatigue: Double
    let form: Double
    var id: Date { date }

    init?(_ day: FitnessHealth.LoadDay) {
        guard let date = DateFormatting.parseDay(day.date) else { return nil }
        self.date = date
        fitness = day.fitness
        fatigue = day.fatigue
        form = day.form
    }
}

/// Minutes by intensity: easy is zones 1 and 2, moderate zone 3, hard zones 4 and 5.
private struct WeekPoint: Identifiable {
    enum Name {
        case easy, moderate, hard

        var label: String {
            switch self {
            case .easy: String(localized: "Easy")
            case .moderate: String(localized: "Moderate")
            case .hard: String(localized: "Hard")
            }
        }
    }

    let id: String
    let easy: Double
    let moderate: Double
    let hard: Double
    var total: Double { easy + moderate + hard }

    init(_ week: FitnessHealth.ZoneWeek) {
        let minutes = week.zoneSeconds.map { $0 / 60 } + Array(repeating: 0, count: max(0, 5 - week.zoneSeconds.count))
        id = week.weekStartDate
        easy = minutes[0] + minutes[1]
        moderate = minutes[2]
        hard = minutes[3] + minutes[4]
    }

    var segments: [(name: Name, start: Double, end: Double)] {
        [(.easy, 0, easy), (.moderate, easy, easy + moderate), (.hard, easy + moderate, total)]
    }
}

private struct ValuePoint: Identifiable {
    let id: String
    let date: Date
    let value: Double

    init(id: String, date: Date, value: Double) {
        self.id = id
        self.date = date
        self.value = value
    }

    init?(_ point: DatedValue) {
        guard let date = DateFormatting.parseDay(point.date) else { return nil }
        self.init(id: point.date, date: date, value: point.value)
    }

    init?(_ run: FitnessHealth.DecouplingRun) {
        guard let date = DateFormatting.parseDay(run.date) else { return nil }
        self.init(id: run.runId, date: date, value: run.pct)
    }
}

private extension Date {
    var monthDay: String { formatted(.dateTime.month(.abbreviated).day()) }
}

// MARK: - Section

/// A chart with its explanation, legend, the values under the finger, and a table of the data.
private struct ChartSection<Summary: View, Content: View>: View {
    struct LegendItem: Identifiable {
        enum Shape { case line, dot, square }
        let label: String
        let color: Color
        let shape: Shape
        var id: String { label }
    }

    let title: String
    let subtitle: String
    let legend: [LegendItem]
    let readout: String?
    let headers: [String]
    let rows: () -> [[String]]
    @ViewBuilder let summary: Summary
    @ViewBuilder let chart: Content

    @Environment(\.slop) private var theme
    @State private var showTable = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionHeading(title: title, subtitle: subtitle, size: 16)
            summary
            // The reading replaces the legend, so the chart doesn't move under the finger.
            ZStack(alignment: .leading) {
                FlowLayout(spacing: 14, lineSpacing: 4) {
                    ForEach(legend) { item in
                        HStack(spacing: 6) {
                            swatch(item)
                            Text(item.label).bodyFont(12).foregroundStyle(SlopTheme.secondary)
                        }
                    }
                }
                .opacity(readout == nil ? 1 : 0)
                if let readout {
                    Text(readout)
                        .bodyFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
            }
            .frame(minHeight: 18)
            chart
                .chartLegend(.hidden)
                .frame(height: 190)
                .accessibilityLabel("\(title) chart")
            DisclosureGroup(isExpanded: $showTable) {
                if showTable { table.padding(.top, 8) }
            } label: {
                Text("View as table").bodyFont(13, weight: .medium).foregroundStyle(SlopTheme.ink)
            }
            .tint(SlopTheme.ink)
        }
    }

    @ViewBuilder
    private func swatch(_ item: LegendItem) -> some View {
        switch item.shape {
        case .line: Capsule().fill(item.color).frame(width: 14, height: 2)
        case .dot: Circle().fill(item.color).frame(width: 8, height: 8)
        case .square: RoundedRectangle(cornerRadius: 3).fill(item.color).frame(width: 10, height: 10)
        }
    }

    private var table: some View {
        let computedRows = rows()
        return LazyVStack(spacing: 0) {
            tableRow(headers)
                .bodyFont(12, weight: .bold)
                .background(theme.panel.opacity(0.6))
            ForEach(Array(computedRows.enumerated()), id: \.offset) { _, row in
                Hairline()
                tableRow(row).monoFont(12, weight: .medium)
            }
        }
        .slopOutlined()
    }

    private func tableRow(_ cells: [String]) -> some View {
        HStack(spacing: 6) {
            ForEach(Array(cells.enumerated()), id: \.offset) { index, cell in
                Text(cell)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .frame(maxWidth: .infinity, alignment: index == 0 ? .leading : .trailing)
            }
        }
        .padding(.vertical, 8)
        .padding(.horizontal, 10)
        .accessibilityElement(children: .combine)
    }
}
