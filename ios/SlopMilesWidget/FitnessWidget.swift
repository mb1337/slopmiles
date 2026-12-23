import SwiftUI
import WidgetKit

/// Fitness, fatigue and form over the last six weeks, with VDOT and VO2max beside them.
struct FitnessWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetSnapshotStore.fitnessWidgetKind, provider: FitnessProvider()) { entry in
            FitnessWidgetView(entry: entry)
        }
        .configurationDisplayName("Fitness")
        .description("Your fitness, fatigue and form, with VDOT and VO2max.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct FitnessEntry: TimelineEntry {
    let date: Date
    /// Local `YYYY-MM-DD` of `date`.
    let day: String
    let snapshot: FitnessSnapshot?

    /// The day the numbers are from, once it's no longer today.
    var staleDay: String? {
        guard let last = snapshot?.today?.date, last < day else { return nil }
        return last
    }
}

/// The app reloads this timeline whenever the numbers change. The one later entry, at midnight,
/// is where they stop being today's.
struct FitnessProvider: TimelineProvider {
    func placeholder(in context: Context) -> FitnessEntry {
        Self.entry(at: .now, snapshot: .preview)
    }

    func getSnapshot(in context: Context, completion: @escaping (FitnessEntry) -> Void) {
        let stored = WidgetSnapshotStore.loadFitness()
        completion(Self.entry(at: .now, snapshot: stored ?? (context.isPreview ? .preview : nil)))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<FitnessEntry>) -> Void) {
        let snapshot = WidgetSnapshotStore.loadFitness()
        let calendar = snapshot?.calendar ?? .current
        var entries = [Self.entry(at: .now, snapshot: snapshot)]
        if let midnight = calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: .now)) {
            entries.append(Self.entry(at: midnight, snapshot: snapshot))
        }
        completion(Timeline(entries: entries, policy: .never))
    }

    private static func entry(at date: Date, snapshot: FitnessSnapshot?) -> FitnessEntry {
        let day = WidgetSnapshot.dayString(from: date, calendar: snapshot?.calendar ?? .current)
        return FitnessEntry(date: date, day: day, snapshot: snapshot)
    }
}

extension FitnessSnapshot {
    /// Sample data for the widget gallery: six weeks of building, with an easier week in the middle.
    static var preview: FitnessSnapshot {
        let calendar = Calendar.current
        let minutes: [Double] = [0, 55, 40, 70, 0, 45, 110]
        var fitness = 44.0
        var fatigue = 46.0
        let load = (0..<chartDays).map { index in
            let effort = minutes[index % 7] * (index / 7 == 3 ? 0.55 : 1 + Double(index) / 120)
            let form = fitness - fatigue
            fitness += (effort - fitness) / 42
            fatigue += (effort - fatigue) / 7
            let date = calendar.date(byAdding: .day, value: index - chartDays + 1, to: .now) ?? .now
            return Day(date: WidgetSnapshot.dayString(from: date), fitness: fitness, fatigue: fatigue, form: form)
        }
        return FitnessSnapshot(
            accentLight: 0xC93B04,
            accentDark: 0xFF7842,
            backgroundLight: 0xFFFFFF,
            backgroundDark: 0x1D1B18,
            load: load,
            vdot: 48.6,
            vo2Max: 51.8,
            timeZone: TimeZone.current.identifier
        )
    }
}
