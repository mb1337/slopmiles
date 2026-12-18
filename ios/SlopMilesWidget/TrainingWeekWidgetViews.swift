import SwiftUI
import WidgetKit

// MARK: - Colors

extension Color {
    init(light: UInt32, dark: UInt32, lightAlpha: Double = 1, darkAlpha: Double = 1) {
        self.init(uiColor: UIColor { @Sendable traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(hex: dark, alpha: darkAlpha)
                : UIColor(hex: light, alpha: lightAlpha)
        })
    }
}

extension UIColor {
    convenience init(hex: UInt32, alpha: Double = 1) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: alpha
        )
    }
}

/// The app's theme-independent tokens (`SlopTheme` in the app's Shared/Theme.swift).
private enum WidgetTokens {
    static let ink = Color(light: 0x1F1D1A, dark: 0xF4F1EA)
    static let muted = Color(light: 0x78716C, dark: 0xA8A29E)
    static let track = Color(light: 0xE6E1D6, dark: 0x2D2924)
    static let fallbackAccent = Color(light: 0xC93B04, dark: 0xFF7842)
}

private extension WidgetSnapshot {
    var accent: Color { Color(light: accentLight, dark: accentDark) }
    var background: Color { Color(light: backgroundLight, dark: backgroundDark) }
}

// MARK: - Formatting

private enum WidgetFormat {
    /// "Today", "Tomorrow" or "Wed", plus "7:00 AM" when the workout has a time.
    static func when(_ workout: WidgetSnapshot.Workout, today: String) -> String {
        var parts = [dayLabel(workout.date, today: today)]
        if let time = workout.scheduledTime.flatMap(clockTime) { parts.append(time) }
        return parts.joined(separator: " · ")
    }

    static func dayLabel(_ day: String, today: String) -> String {
        guard let date = parseDay(day), let start = parseDay(today) else { return day }
        let days = Calendar.current.dateComponents([.day], from: start, to: date).day ?? 0
        switch days {
        case 0: return String(localized: "Today")
        case 1: return String(localized: "Tomorrow")
        case 2...6: return date.formatted(.dateTime.weekday(.abbreviated))
        default: return date.formatted(.dateTime.month(.abbreviated).day())
        }
    }

    private static func parseDay(_ day: String) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    private static func clockTime(_ hhmm: String) -> String? {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2, let date = Calendar.current.date(from: DateComponents(hour: parts[0], minute: parts[1])) else {
            return nil
        }
        return date.formatted(date: .omitted, time: .shortened)
    }
}

// MARK: - Entry view

struct TrainingWeekWidgetView: View {
    let entry: TrainingWeekEntry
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
            .widgetURL(WidgetSnapshot.trainingURL(day: entry.nextWorkout?.date))
    }

    @ViewBuilder
    private var content: some View {
        if entry.snapshot == nil {
            SignedOutView(family: family)
        } else {
            switch family {
            case .systemMedium: MediumView(entry: entry)
            case .accessoryCircular: CircularView(week: entry.week)
            case .accessoryRectangular: RectangularView(entry: entry)
            case .accessoryInline: InlineView(entry: entry)
            default: SmallView(entry: entry)
            }
        }
    }
}

private extension WidgetFamily {
    var isAccessory: Bool {
        switch self {
        case .accessoryCircular, .accessoryRectangular, .accessoryInline: true
        default: false
        }
    }
}

// MARK: - Pieces

private struct Eyebrow: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text.uppercased())
            .font(.system(size: 10, weight: .bold))
            .tracking(0.8)
            .foregroundStyle(WidgetTokens.muted)
            .lineLimit(1)
    }
}

/// "142 / 240 min" with a progress bar, or the logged minutes alone without a plan.
private struct WeekMinutes: View {
    let week: WidgetSnapshot.Week?
    var large = true

    var body: some View {
        let logged = Int(week?.loggedMinutes ?? 0)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text("\(logged)")
                    .font(.system(size: large ? 30 : 24, weight: .bold, design: .monospaced))
                    .foregroundStyle(WidgetTokens.ink)
                    .minimumScaleFactor(0.6)
                if let target = week?.targetMinutes, target > 0 {
                    Text("/ \(Int(target.rounded())) min")
                        .font(.system(size: 12, weight: .semibold, design: .monospaced))
                        .foregroundStyle(WidgetTokens.muted)
                } else {
                    Text("min")
                        .font(.system(size: 12, weight: .semibold, design: .monospaced))
                        .foregroundStyle(WidgetTokens.muted)
                }
            }
            .lineLimit(1)

            if let week, week.targetMinutes > 0 {
                ProgressBar(fraction: week.progress)
            } else {
                Text("No plan target")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(WidgetTokens.muted)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
    }

    private var accessibilityText: String {
        guard let week, week.targetMinutes > 0 else {
            return String(localized: "\(Int(week?.loggedMinutes ?? 0)) minutes logged this week")
        }
        return String(localized: "\(Int(week.loggedMinutes)) of \(Int(week.targetMinutes.rounded())) planned minutes this week")
    }
}

private struct ProgressBar: View {
    let fraction: Double

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(WidgetTokens.track)
                Capsule()
                    .fill(.tint)
                    .frame(width: max(fraction > 0 ? 6 : 0, proxy.size.width * fraction))
                    .widgetAccentable()
            }
        }
        .frame(height: 6)
    }
}

private struct TypeDot: View {
    let workout: WidgetSnapshot.Workout

    var body: some View {
        Circle()
            .fill(Color(uiColor: UIColor(hex: workout.typeColorHex)))
            .frame(width: 7, height: 7)
            .widgetAccentable()
    }
}

/// "115 min · 13.0 mi" with the minutes large; the distance rides along in small type only
/// when it fits, so the minutes always show at full size.
private struct WorkoutDuration: View {
    let workout: WidgetSnapshot.Workout

    var body: some View {
        ViewThatFits(in: .horizontal) {
            line(distance: workout.targetDistance)
            line(distance: nil)
        }
    }

    private func line(distance: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 3) {
            Text("\(Int(workout.targetDurationMinutes.rounded()))")
                .font(.system(size: 22, weight: .bold, design: .monospaced))
                .foregroundStyle(WidgetTokens.ink)
            Text("min")
                .font(.system(size: 12, weight: .semibold, design: .monospaced))
                .foregroundStyle(WidgetTokens.muted)
            if let distance {
                Text("· \(distance)")
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundStyle(WidgetTokens.muted)
            }
        }
        .lineLimit(1)
        .fixedSize()
    }
}

/// The medium widget's next workout, using the full height of its column: type and title at
/// the top, how long it is and when at the bottom (level with the week stats beside it).
private struct NextWorkoutView: View {
    let workout: WidgetSnapshot.Workout?
    let today: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let workout {
                HStack(spacing: 5) {
                    TypeDot(workout: workout)
                    Eyebrow("Next · \(workout.typeLabel)")
                }
                Text(workout.title)
                    .font(.system(size: 18, weight: .bold, design: .rounded))
                    .foregroundStyle(WidgetTokens.ink)
                    .lineLimit(2)
                    .minimumScaleFactor(0.85)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                if workout.targetDurationMinutes > 0 {
                    WorkoutDuration(workout: workout)
                }
                Text(WidgetFormat.when(workout, today: today))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.tint)
                    .lineLimit(1)
            } else {
                Eyebrow("Next")
                Text("Nothing left on the plan")
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(WidgetTokens.muted)
                    .lineLimit(2)
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Families

private struct SmallView: View {
    let entry: TrainingWeekEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Eyebrow("This week")
            WeekMinutes(week: entry.week, large: false)
                .padding(.top, 2)
            Spacer(minLength: 8)
            SmallNextWorkout(workout: entry.nextWorkout, today: entry.day)
        }
    }
}

/// The small widget's next workout: how long it is first, then when; the title only when
/// there's no duration to show.
private struct SmallNextWorkout: View {
    let workout: WidgetSnapshot.Workout?
    let today: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let workout {
                HStack(spacing: 5) {
                    TypeDot(workout: workout)
                    Eyebrow("Next · \(workout.typeLabel)")
                }
                if workout.targetDurationMinutes > 0 {
                    WorkoutDuration(workout: workout)
                } else {
                    Text(workout.title)
                        .font(.system(size: 14, weight: .bold, design: .rounded))
                        .foregroundStyle(WidgetTokens.ink)
                        .lineLimit(1)
                }
                Text(WidgetFormat.when(workout, today: today))
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(.tint)
                    .lineLimit(1)
            } else {
                Eyebrow("Next")
                Text("Nothing left on the plan")
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(WidgetTokens.muted)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct MediumView: View {
    let entry: TrainingWeekEntry

    var body: some View {
        HStack(alignment: .top, spacing: 16) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline) {
                    Eyebrow("This week")
                    Spacer(minLength: 4)
                    if let week = entry.week, week.targetMinutes > 0 {
                        Text("\(week.percent)%")
                            .font(.system(size: 11, weight: .bold, design: .monospaced))
                            .foregroundStyle(.tint)
                    }
                }
                WeekMinutes(week: entry.week, large: false)
                Spacer(minLength: 4)
                if let week = entry.week, week.distance != nil {
                    WeekStatsGrid(week: week)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)

            NextWorkoutView(workout: entry.nextWorkout, today: entry.day)
        }
    }
}

/// Distance, average pace, elevation and heart rate (the Training tab's stat strip) as a 2×2 grid.
private struct WeekStatsGrid: View {
    let week: WidgetSnapshot.Week

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                stat("Distance", week.distance)
                stat("Elevation", week.elevation)
            }
            VStack(alignment: .leading, spacing: 4) {
                stat("Avg Pace", week.pace)
                stat("Avg HR", week.heartRate)
            }
        }
    }

    private func stat(_ label: LocalizedStringKey, _ value: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label)
                .font(.system(size: 9, weight: .medium))
                .foregroundStyle(WidgetTokens.muted)
                .lineLimit(1)
            Text(value ?? "—")
                .font(.system(size: 12, weight: .bold, design: .monospaced))
                .foregroundStyle(WidgetTokens.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

private struct CircularView: View {
    let week: WidgetSnapshot.Week?

    var body: some View {
        Gauge(value: week?.progress ?? 0) {
            Text("min")
        } currentValueLabel: {
            Text("\(Int(week?.loggedMinutes ?? 0))")
                .minimumScaleFactor(0.5)
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .widgetAccentable()
    }
}

private struct RectangularView: View {
    let entry: TrainingWeekEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            let week = entry.week
            Text(week.map { $0.targetMinutes > 0
                ? "\(Int($0.loggedMinutes)) / \(Int($0.targetMinutes.rounded())) min"
                : "\(Int($0.loggedMinutes)) min" } ?? "0 min")
                .font(.headline)
                .widgetAccentable()
            if let workout = entry.nextWorkout {
                Text(workout.title).lineLimit(1)
                Text(WidgetFormat.when(workout, today: entry.day))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            } else {
                Text("Nothing left on the plan")
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .font(.caption)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct InlineView: View {
    let entry: TrainingWeekEntry

    var body: some View {
        if let workout = entry.nextWorkout {
            Text("\(workout.typeLabel) · \(WidgetFormat.when(workout, today: entry.day))")
        } else if let week = entry.week {
            Text("\(Int(week.loggedMinutes)) min this week")
        } else {
            Text("SlopMiles")
        }
    }
}

private struct SignedOutView: View {
    let family: WidgetFamily

    var body: some View {
        switch family {
        case .accessoryInline:
            Text("Open SlopMiles")
        case .accessoryCircular:
            Image(systemName: "figure.run")
                .font(.title2)
        default:
            VStack(alignment: .leading, spacing: 4) {
                Image(systemName: "figure.run")
                    .font(.title3)
                    .foregroundStyle(.tint)
                Spacer(minLength: 0)
                Text("Open SlopMiles to load your plan")
                    .font(.system(size: 13, weight: .semibold, design: .rounded))
                    .foregroundStyle(family.isAccessory ? Color.primary : WidgetTokens.ink)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

#Preview("Small", as: .systemSmall) {
    TrainingWeekWidget()
} timeline: {
    TrainingWeekEntry(date: .now, day: WidgetSnapshot.dayString(from: .now), snapshot: .preview)
}

#Preview("Medium", as: .systemMedium) {
    TrainingWeekWidget()
} timeline: {
    TrainingWeekEntry(date: .now, day: WidgetSnapshot.dayString(from: .now), snapshot: .preview)
}
