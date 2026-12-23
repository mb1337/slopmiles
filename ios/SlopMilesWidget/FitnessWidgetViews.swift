import Charts
import SwiftUI
import WidgetKit

// MARK: - Colors and formatting

/// The Races tab's chart colors (`FitnessCharts.Palette` in the app).
private enum LoadColor {
    static let fitness = Color(light: 0x257DE0, dark: 0x338CED)
    static let fatigue = Color(light: 0xF47230, dark: 0xE76624)
}

private enum FitnessFormat {
    static func whole(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(0))) }
    static func oneDecimal(_ value: Double) -> String { value.formatted(.number.precision(.fractionLength(1))) }
    static func signed(_ value: Double) -> String {
        value.formatted(.number.precision(.fractionLength(0)).sign(strategy: .always(includingZero: false)))
    }

    static func date(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func monthDay(_ day: String) -> String {
        date(day)?.formatted(.dateTime.month(.abbreviated).day()) ?? day
    }
}

// MARK: - Entry view

struct FitnessWidgetView: View {
    let entry: FitnessEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        content
            .containerBackground(for: .widget) {
                if let snapshot = entry.snapshot, !family.isAccessory {
                    snapshot.background
                } else {
                    Color.clear
                }
            }
            .tint(entry.snapshot?.accent ?? WidgetTokens.fallbackAccent)
            .widgetURL(FitnessSnapshot.racesURL)
    }

    @ViewBuilder
    private var content: some View {
        if let snapshot = entry.snapshot {
            if let today = snapshot.today {
                switch family {
                case .systemMedium: MediumView(snapshot: snapshot, today: today, staleDay: entry.staleDay)
                case .accessoryCircular: CircularView(label: "FIT", value: FitnessFormat.whole(today.fitness), name: "Fitness")
                case .accessoryRectangular: RectangularView(snapshot: snapshot, today: today, staleDay: entry.staleDay)
                case .accessoryInline:
                    Text("Fitness \(FitnessFormat.whole(today.fitness)) · Form \(FitnessFormat.signed(today.form))")
                default: SmallView(snapshot: snapshot, today: today, staleDay: entry.staleDay)
                }
            } else {
                NoLoadView(vdot: snapshot.vdot, family: family)
            }
        } else {
            SignedOutView(family: family, prompt: "Open SlopMiles to load your fitness")
        }
    }
}

// MARK: - Pieces

/// The name of a number, with its line's color when it's in the chart (which makes it the legend).
private struct MetricLabel: View {
    let text: LocalizedStringKey
    var line: Color?

    var body: some View {
        HStack(spacing: 4) {
            if let line {
                Capsule().fill(line).frame(width: 8, height: 3)
            }
            Text(text)
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(WidgetTokens.muted)
                .lineLimit(1)
        }
    }
}

private struct Metric: View {
    let label: LocalizedStringKey
    let value: String
    var line: Color?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MetricLabel(text: label, line: line)
            Text(value)
                .font(.system(size: 14, weight: .bold, design: .monospaced))
                .foregroundStyle(WidgetTokens.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/// Today's fitness, large, and how far it moved in four weeks (or the day it's from, once that's past).
private struct FitnessHeadline: View {
    let snapshot: FitnessSnapshot
    let today: FitnessSnapshot.Day
    let staleDay: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            MetricLabel(text: "Fitness", line: LoadColor.fitness)
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(FitnessFormat.whole(today.fitness))
                    .font(.system(size: 28, weight: .bold, design: .monospaced))
                    .foregroundStyle(WidgetTokens.ink)
                if let note {
                    Text(note)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(WidgetTokens.muted)
                        .minimumScaleFactor(0.8)
                }
            }
            .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }

    private var note: String? {
        if let staleDay { return String(localized: "on \(FitnessFormat.monthDay(staleDay))") }
        return snapshot.fitnessChange.map { String(localized: "\(FitnessFormat.signed($0)) in 4 wk") }
    }
}

/// Fitness over fatigue. Fitness is the heavier line, so the two still read apart when the
/// system tints the widget to one color.
private struct LoadChart: View {
    let load: [FitnessSnapshot.Day]

    private struct Point: Identifiable {
        let id: Date
        let day: FitnessSnapshot.Day
    }

    var body: some View {
        let points = load.compactMap { day in FitnessFormat.date(day.date).map { Point(id: $0, day: day) } }
        let values = load.flatMap { [$0.fitness, $0.fatigue] }
        let low = values.min() ?? 0
        let high = max(values.max() ?? 1, low + 1)
        Chart(points) { point in
            LineMark(x: .value("Date", point.id), y: .value("Load", point.day.fatigue), series: .value("Series", "Fatigue"))
                .foregroundStyle(LoadColor.fatigue)
                .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            LineMark(x: .value("Date", point.id), y: .value("Load", point.day.fitness), series: .value("Series", "Fitness"))
                .foregroundStyle(LoadColor.fitness)
                .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
        }
        .chartXScale(domain: (points.first?.id ?? .now)...(points.last?.id ?? .now))
        .chartYScale(domain: low...high)
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        // Room for the line caps at the edges.
        .padding(.vertical, 2)
        .accessibilityElement()
        .accessibilityLabel("Fitness and fatigue, last \(load.count) days")
    }
}

// MARK: - Families

private struct SmallView: View {
    let snapshot: FitnessSnapshot
    let today: FitnessSnapshot.Day
    let staleDay: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            FitnessHeadline(snapshot: snapshot, today: today, staleDay: staleDay)
            LoadChart(load: snapshot.load)
                .frame(maxHeight: .infinity)
            HStack(spacing: 8) {
                Metric(label: "Fatigue", value: FitnessFormat.whole(today.fatigue), line: LoadColor.fatigue)
                Metric(label: "Form", value: FitnessFormat.signed(today.form))
            }
        }
    }
}

private struct MediumView: View {
    let snapshot: FitnessSnapshot
    let today: FitnessSnapshot.Day
    let staleDay: String?

    var body: some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                FitnessHeadline(snapshot: snapshot, today: today, staleDay: staleDay)
                Spacer(minLength: 0)
                HStack(spacing: 8) {
                    Metric(label: "Fatigue", value: FitnessFormat.whole(today.fatigue), line: LoadColor.fatigue)
                    Metric(label: "Form", value: FitnessFormat.signed(today.form))
                }
                HStack(spacing: 8) {
                    Metric(label: "VDOT", value: snapshot.vdot.map(FitnessFormat.oneDecimal) ?? "—")
                    Metric(label: "VO2max", value: snapshot.vo2Max.map(FitnessFormat.oneDecimal) ?? "—")
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)

            VStack(spacing: 4) {
                LoadChart(load: snapshot.load)
                HStack {
                    Text(FitnessFormat.monthDay(snapshot.load[0].date))
                    Spacer(minLength: 4)
                    Text(staleDay.map(FitnessFormat.monthDay) ?? String(localized: "Today"))
                }
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(WidgetTokens.muted)
                .lineLimit(1)
                .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

private struct CircularView: View {
    let label: LocalizedStringKey
    let value: String
    /// What VoiceOver reads for the short label.
    let name: LocalizedStringKey

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: -1) {
                Text(label)
                    .font(.system(size: 10, weight: .semibold))
                Text(value)
                    .font(.system(size: 20, weight: .bold, design: .rounded))
                    .minimumScaleFactor(0.6)
                    .widgetAccentable()
            }
            .lineLimit(1)
            .padding(4)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(value)
    }
}

private struct RectangularView: View {
    let snapshot: FitnessSnapshot
    let today: FitnessSnapshot.Day
    let staleDay: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("Fitness \(FitnessFormat.whole(today.fitness))")
                .font(.headline)
                .widgetAccentable()
            Text("Fatigue \(FitnessFormat.whole(today.fatigue)) · Form \(FitnessFormat.signed(today.form))")
            if let staleDay {
                Text("on \(FitnessFormat.monthDay(staleDay))").foregroundStyle(.secondary)
            } else if let change = snapshot.fitnessChange {
                Text("\(FitnessFormat.signed(change)) in 4 weeks").foregroundStyle(.secondary)
            }
        }
        .font(.caption)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Without training load (runs don't come from Apple Health, or there isn't two weeks of heart
/// rate yet) VDOT is all there is to show.
private struct NoLoadView: View {
    let vdot: Double?
    let family: WidgetFamily

    var body: some View {
        let value = vdot.map(FitnessFormat.oneDecimal)
        switch family {
        case .accessoryInline:
            Text(value.map { "VDOT \($0)" } ?? String(localized: "No fitness data yet"))
        case .accessoryCircular:
            CircularView(label: "VDOT", value: value ?? "—", name: "VDOT")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                if let value { Text("VDOT \(value)").font(.headline).widgetAccentable() }
                Text("Needs two weeks of runs with heart rate")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        default:
            VStack(alignment: .leading, spacing: 0) {
                Eyebrow(value == nil ? String(localized: "Fitness") : "VDOT")
                if let value {
                    Text(value)
                        .font(.system(size: 28, weight: .bold, design: .monospaced))
                        .foregroundStyle(WidgetTokens.ink)
                }
                Spacer(minLength: 8)
                Text("Fitness and fatigue need two weeks of Apple Health runs with heart rate.")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(WidgetTokens.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

#Preview("Small", as: .systemSmall) {
    FitnessWidget()
} timeline: {
    FitnessEntry(date: .now, day: WidgetSnapshot.dayString(from: .now), snapshot: .preview)
}

#Preview("Medium", as: .systemMedium) {
    FitnessWidget()
} timeline: {
    FitnessEntry(date: .now, day: WidgetSnapshot.dayString(from: .now), snapshot: .preview)
}
