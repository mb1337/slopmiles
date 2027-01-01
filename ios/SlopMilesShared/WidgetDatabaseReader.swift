import Foundation

/// Read-only direct SQLite reader for WidgetKit extensions sharing the App Group container.
/// Lets widgets query upcoming planned workouts and logged weekly minutes directly from
/// `slopmiles.db` + `health_cache.db` (WAL mode) even when woken independently of the main app.
nonisolated enum WidgetDatabaseReader {
    struct Summary: Sendable {
        var nextWorkoutTitle: String?
        var nextWorkoutDate: String?
        var plannedCountUpcoming: Int
        var loggedMinutesThisWeek: Double
    }

    static func readSummary(todayIso: String, weekStartIso: String, weekEndIso: String, folder: URL = AppGroupContainer.databaseFolder) -> Summary? {
        let mainURL = AppGroupContainer.mainDatabaseURL(in: folder)
        guard FileManager.default.fileExists(atPath: mainURL.path) else { return nil }
        guard let conn = try? SQLiteConnection(url: mainURL, readOnly: true) else { return nil }
        let healthURL = AppGroupContainer.healthDatabaseURL(in: folder)
        if FileManager.default.fileExists(atPath: healthURL.path) {
            try? conn.attach(url: healthURL, as: "health", readOnly: true)
        }

        let upcomingRows = (try? conn.query(
            "SELECT id, date, workout_json FROM planned_workouts WHERE date >= ? ORDER BY date ASC LIMIT 14",
            [.text(todayIso)]
        )) ?? []

        let matchedRunIDs: Set<String> = Set(
            ((try? conn.query("SELECT DISTINCT planned_workout_id FROM health.workout_matches WHERE match_kind = 'run'")) ?? [])
                .compactMap { $0.string("planned_workout_id") }
        )

        var nextTitle: String?
        var nextDate: String?
        var count = 0
        struct MiniRun: Decodable {
            var id: String, title: String, workoutType: String
            var scheduledTime: String?, completed: Bool?, skipped: [String]?
        }
        struct SecondRun: Decodable { var secondRun: MiniRun? }
        let decoder = JSONDecoder()
        for row in upcomingRows {
            guard let json = row.string("workout_json"),
                  let data = json.data(using: .utf8),
                  let first = try? decoder.decode(MiniRun.self, from: data) else { continue }
            var workouts = [first]
            if let second = (try? decoder.decode(SecondRun.self, from: data))?.secondRun {
                let isEarlier = (second.scheduledTime ?? "~") < (first.scheduledTime ?? "")
                workouts.insert(second, at: isEarlier ? 0 : 1)
            }
            for w in workouts where w.workoutType != "rest" && w.skipped?.contains("main") != true {
                count += 1
                let isDone = w.completed == true || matchedRunIDs.contains(w.id)
                if nextTitle == nil && !isDone {
                    nextTitle = w.title
                    nextDate = row.string("date")
                }
            }
        }

        var loggedMinutes = 0.0
        if let agg = try? conn.queryOne(
            "SELECT COALESCE(SUM(duration_seconds), 0) AS total_s FROM health.activities WHERE is_run = 1 AND local_date >= ? AND local_date <= ?",
            [.text(weekStartIso), .text(weekEndIso)]
        ) {
            loggedMinutes = ((agg.double("total_s") ?? 0) / 60.0).rounded()
        }

        return Summary(
            nextWorkoutTitle: nextTitle,
            nextWorkoutDate: nextDate,
            plannedCountUpcoming: count,
            loggedMinutesThisWeek: loggedMinutes
        )
    }
}
