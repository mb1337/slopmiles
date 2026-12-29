import SwiftUI
import WidgetKit

@main
struct SlopMilesWidgetBundle: WidgetBundle {
    var body: some Widget {
        TrainingWeekWidget()
        FitnessWidget()
        LiveWorkoutWidget()
    }
}

/// Weekly minutes (logged against the plan's target) and the next planned workout.
struct TrainingWeekWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetSnapshotStore.trainingWidgetKind, provider: TrainingWeekProvider()) { entry in
            TrainingWeekWidgetView(entry: entry)
        }
        .configurationDisplayName("Training Week")
        .description("This week's minutes against your plan, and your next workout.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct TrainingWeekEntry: TimelineEntry {
    let date: Date
    /// Local `YYYY-MM-DD` of `date`.
    let day: String
    let snapshot: WidgetSnapshot?

    var week: WidgetSnapshot.Week? { snapshot?.week(containing: day) }
    var nextWorkout: WidgetSnapshot.Workout? { snapshot?.nextWorkout(onOrAfter: day) }
}

/// The app writes a new snapshot (and reloads this timeline) whenever plans or runs change.
/// Between those, the timeline steps through the coming midnights so "next workout" and the
/// current week move on by themselves.
struct TrainingWeekProvider: TimelineProvider {
    func placeholder(in context: Context) -> TrainingWeekEntry {
        TrainingWeekEntry(date: .now, day: WidgetSnapshot.dayString(from: .now), snapshot: .preview)
    }

    func getSnapshot(in context: Context, completion: @escaping (TrainingWeekEntry) -> Void) {
        let stored = WidgetSnapshotStore.load()
        let snapshot = stored ?? (context.isPreview ? .preview : nil)
        let day = WidgetSnapshot.dayString(from: .now, calendar: snapshot?.calendar ?? .current)
        completion(TrainingWeekEntry(date: .now, day: day, snapshot: snapshot))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<TrainingWeekEntry>) -> Void) {
        completion(Self.timeline(snapshot: WidgetSnapshotStore.load(), now: .now))
    }

    static func timeline(snapshot: WidgetSnapshot?, now: Date) -> Timeline<TrainingWeekEntry> {
        let calendar = snapshot?.calendar ?? .current
        var entries = [TrainingWeekEntry(date: now, day: WidgetSnapshot.dayString(from: now, calendar: calendar), snapshot: snapshot)]
        var midnight = calendar.startOfDay(for: now)
        let lastDay = snapshot?.lastDay
        // One entry per coming midnight through the day after the snapshot's last day (two weeks at most).
        for _ in 0..<14 {
            guard let next = calendar.date(byAdding: .day, value: 1, to: midnight) else { break }
            midnight = next
            let day = WidgetSnapshot.dayString(from: midnight, calendar: calendar)
            entries.append(TrainingWeekEntry(date: midnight, day: day, snapshot: snapshot))
            if lastDay.map({ day > $0 }) ?? true { break }
        }
        return Timeline(entries: entries, policy: .atEnd)
    }
}

extension WidgetSnapshot {
    /// Sample data for the widget gallery.
    static var preview: WidgetSnapshot {
        let today = WidgetSnapshot.dayString(from: .now)
        let tomorrow = WidgetSnapshot.dayString(from: Calendar.current.date(byAdding: .day, value: 1, to: .now) ?? .now)
        return WidgetSnapshot(
            accentLight: 0xC93B04,
            accentDark: 0xFF7842,
            backgroundLight: 0xFFFFFF,
            backgroundDark: 0x1D1B18,
            weeks: [Week(
                startDate: today, endDate: today, loggedMinutes: 142, planWindowMinutes: 142, targetMinutes: 240,
                distance: "15.3 mi", pace: "9:16 /mi", elevation: "+410 ft", heartRate: "146 bpm"
            )],
            workouts: [Workout(
                id: "preview",
                date: tomorrow,
                scheduledTime: "07:00",
                title: "Tempo 3 × 10 min",
                workoutType: "tempo",
                typeLabel: "Tempo",
                typeColorHex: 0xF59E0B,
                targetDurationMinutes: 55,
                targetDistance: "6.5 mi",
                isDone: false
            )]
        )
    }
}
