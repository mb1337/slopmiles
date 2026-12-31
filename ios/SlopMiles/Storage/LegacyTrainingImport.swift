import Foundation

/// Brings over what the app kept before `LocalDatabase`: `Training/training.db` with its `shoe-photos`, and
/// `workouts.json`. Runs aren't part of it, since Apple Health supplies them again. The old files stay until the athlete erases their training.
extension LocalDatabase {
    static let legacyImportedKey = "legacy_training_imported"

    /// `workouts.json`
    private nonisolated struct LegacyLibrary: Decodable {
        var saved: [SavedWorkout]?
        var recent: [RecentWorkout]?
        /// The server the saved ones were last sent to.
        var server: String?
        /// Saved ones the server doesn't have as they are here.
        var unsent: Set<String>?
        /// Deleted here, and maybe not yet there.
        var deleted: Set<String>?
    }

    /// All of it, once. False when the old database is damaged. Throws when nothing was stored, to try again.
    func importLegacyTraining(from base: URL) throws -> Bool {
        let folder = base.appending(path: "Training", directoryHint: .isDirectory)
        let file = folder.appending(path: "training.db")
        let libraryFile = base.appending(path: "workouts.json")
        let (hasFile, hasLibrary) = (
            FileManager.default.fileExists(atPath: file.path), FileManager.default.fileExists(atPath: libraryFile.path)
        )
        guard hasFile || hasLibrary, try syncMetaString(Self.legacyImportedKey) == nil else { return true }

        var isReadable = true
        var old: SQLiteConnection?
        if hasFile {
            do {
                old = try SQLiteConnection(url: file)
                try old?.quickCheck()
            } catch let error as SQLiteError where error.isDamaged {
                (old, isReadable) = (nil, false)
            }
        }
        var library: LegacyLibrary?
        if hasLibrary {
            library = try? JSONDecoder().decode(LegacyLibrary.self, from: Data(contentsOf: libraryFile))
            if library == nil { isReadable = false }
        }

        try openIfNeeded().transaction {
            if let library { try importLibrary(library) }
            if let old { try importRows(of: old, photos: folder.appending(path: "shoe-photos", directoryHint: .isDirectory)) }
            try setSyncMetaString(Self.legacyImportedKey, Self.isoNow())
        }
        return isReadable
    }

    /// After the athlete erased their training.
    func removeLegacyTraining(in base: URL) {
        for name in ["Training", "workouts.json"] { try? FileManager.default.removeItem(at: base.appending(path: name)) }
    }

    private func importLibrary(_ library: LegacyLibrary) throws {
        let known = Set(try listSavedWorkouts().map(\.id))
        for item in library.saved ?? [] where !known.contains(item.id) {
            // With a server, the rest come from there. One that was deleted there since shouldn't come back.
            guard library.server == nil || library.unsent?.contains(item.id) == true else { continue }
            try saveSavedWorkout(item)
        }
        for id in library.deleted ?? [] { try deleteSavedWorkout(id: id) }
        for item in library.recent ?? [] { try saveRecentWorkout(item) }
    }

    private func importRows(of old: SQLiteConnection, photos: URL) throws {
        let tables = Set(try old.query("SELECT name FROM sqlite_master WHERE type = 'table'").map { $0.requiredString("name") })
        func rows(_ table: String, _ order: String = "rowid") throws -> [SQLRow] {
            tables.contains(table) ? try old.query("SELECT * FROM \(table) ORDER BY \(order)") : []
        }

        for row in try rows("kv_store") {
            try importSetting(row.requiredString("key"), row.requiredString("value"), updatedAt: row.requiredString("updated_at"))
        }

        let shoes = Set(try listShoeRecords().map(\.id))
        for row in try rows("shoes") where !shoes.contains(row.requiredString("id")) {
            var hash: String?
            if let name = row.string("image_filename"), name.wholeMatch(of: /[A-Za-z0-9_-]{1,80}\.jpg/) != nil,
               let photo = try? Data(contentsOf: photos.appending(path: name)) {
                hash = try saveBlob(photo)
            }
            try saveShoeRecord(SyncShoeRecord(
                id: row.requiredString("id"), name: row.requiredString("name"), brand: row.string("brand"),
                initialDistanceMeters: row.double("initial_distance_meters") ?? 0, maxDistanceMeters: row.double("max_distance_meters"),
                isDefault: false, retired: row.bool("retired"), retiredAt: row.string("retired_at"),
                hasImage: hash != nil, imageUpdatedAt: hash == nil ? nil : row.string("image_updated_at"), imageHash: hash,
                notes: row.string("notes"), accentColor: row.string("accent_color"), curationPending: nil,
                sortOrder: row.int("sort_order") ?? 0,
                createdAt: row.requiredString("created_at"), updatedAt: row.requiredString("updated_at")
            ))
        }
        let worn = Set(try listRunShoes().map(\.runId))
        for row in try rows("run_shoes") where !worn.contains(row.requiredString("run_id")) {
            try setRunShoe(runId: row.requiredString("run_id"), shoeId: row.string("shoe_id"), assignedAt: row.requiredString("assigned_at"))
        }

        let courses = Set(try listCourses().map(\.id))
        for row in try rows("courses") where !courses.contains(row.requiredString("id")) {
            guard let start: Coordinate = Self.decode(row.string("start_json")), let end: Coordinate = Self.decode(row.string("end_json")) else { continue }
            try saveCourse(MeasuredCourse(
                id: row.requiredString("id"), name: row.requiredString("name"), track: row.bool("is_track") ? true : nil,
                distanceMeters: row.double("distance_meters") ?? 0, start: start, end: end,
                splits: Self.decode(row.string("splits_json")) ?? [], notes: row.string("notes")?.nonEmpty,
                createdAt: row.requiredString("created_at"), updatedAt: row.requiredString("updated_at")
            ))
        }

        let races = Set(try listRaces().map(\.id))
        for row in try rows("races") where !races.contains(row.requiredString("id")) {
            try saveRace(RaceEvent(
                id: row.requiredString("id"), name: row.requiredString("name"), date: row.requiredString("date"),
                distance: row.requiredString("distance"), goalTime: row.string("goal_time"), finishTime: row.string("finish_time"),
                finishRunId: row.string("finish_run_id"), notes: row.string("notes"),
                createdAt: row.requiredString("created_at"), updatedAt: row.requiredString("created_at")
            ))
        }

        for row in try rows("vdot_history") {
            try saveVdotEntry(VdotHistoryEntry(
                id: row.requiredString("id"), recordedAt: row.requiredString("recorded_at"), setBy: row.requiredString("set_by"),
                value: row.double("value"), source: row.string("source"), detail: row.string("detail"),
                effortDate: row.string("effort_date"), runId: row.string("run_id")
            ))
        }

        let notes = Set(try listRunNotes().map(\.id))
        for row in try rows("run_notes") where !notes.contains(row.requiredString("id")) {
            try saveRunNote(RunNote(
                id: row.requiredString("id"), runId: row.requiredString("run_id"), content: row.requiredString("content"),
                source: row.requiredString("source"), sessionId: row.string("session_id"),
                createdAt: row.requiredString("created_at"), updatedAt: row.requiredString("updated_at")
            ))
        }
        let corrections = Set(try listRunCorrections().map(\.runId))
        for row in try rows("run_corrections") where !corrections.contains(row.requiredString("run_id")) {
            guard let overrides: RunCorrectionOverrides = Self.decode(row.string("overrides_json")) else { continue }
            try saveRunCorrection(SyncRunCorrection(
                runId: row.requiredString("run_id"), reason: row.requiredString("reason"), overrides: overrides,
                originalSnapshot: Self.decode(row.string("original_snapshot_json")), source: row.requiredString("source"),
                createdAt: row.requiredString("created_at"), updatedAt: row.requiredString("updated_at")
            ))
        }

        let saved = Set(try listSavedWorkouts().map(\.id))
        for row in try rows("saved_workouts") where !saved.contains(row.requiredString("id")) {
            guard let workout: WorkoutTemplate = Self.decode(row.string("workout_json")) else { continue }
            try saveSavedWorkout(SavedWorkout(
                id: row.requiredString("id"), workout: workout, createdAt: row.requiredString("created_at"),
                updatedAt: row.requiredString("updated_at"), lastUsedAt: row.string("last_used_at")
            ))
        }

        try importWeeks(rows("weekly_reports", "created_at DESC"))
    }

    /// The days of each week, and what the coach wrote about it. The newest plan for a day is the one that counts.
    private func importWeeks(_ weeks: [SQLRow]) throws {
        nonisolated struct Analysis: Decodable {
            nonisolated struct Day: Decodable {
                /// Nil for one that can't be read, so the others still come over.
                var workout: PlannedWorkout?
                init(from decoder: any Decoder) { workout = try? PlannedWorkout(from: decoder) }
            }

            var plan: [Day]?
            var reviewMarkdown: String?
            var nextWeekTargetDistanceKm: Double?
            var nextWeekTargetMinutes: Double?
            var followUpQuestions: [CoachFollowUpQuestion]?
        }
        var known = try listPlannedWorkouts()
        for row in weeks {
            let source = row.requiredString("data_source")
            guard source != "demo", let analysis: Analysis = Self.decode(row.string("analysis_json")) else { continue }
            let (id, createdAt) = (row.requiredString("id"), row.requiredString("created_at"))
            let isByHand = row.string("generator_mode") == "manual"
            if !isByHand {
                try saveWeeklyReview(SyncWeeklyReview(
                    id: id, createdAt: createdAt, amendedAt: row.string("amended_at"), assessmentId: row.string("assessment_id"),
                    weekStartDate: row.requiredString("week_start_date"), weekEndDate: row.requiredString("week_end_date"),
                    planStartDate: row.requiredString("plan_start_date"), planEndDate: row.requiredString("plan_end_date"),
                    dataSource: source, generatorMode: row.requiredString("generator_mode"), modelUsed: row.requiredString("model_used"),
                    triggerType: row.requiredString("trigger_type"), runsCount: row.int("runs_count") ?? 0,
                    totalDistanceKm: row.double("total_distance_km") ?? 0, totalMovingSeconds: row.double("total_moving_seconds") ?? 0,
                    totalElevationMeters: row.double("total_elevation_meters") ?? 0, avgHeartrate: row.double("avg_heartrate"),
                    reviewMarkdown: analysis.reviewMarkdown ?? "", nextWeekTargetDistanceKm: analysis.nextWeekTargetDistanceKm,
                    nextWeekTargetMinutes: analysis.nextWeekTargetMinutes, followUpQuestions: analysis.followUpQuestions,
                    planVdot: Self.decode(row.string("plan_vdot_json")), unread: false
                ))
            }
            for workout in (analysis.plan ?? []).compactMap(\.workout) {
                guard !known.contains(where: { $0.date == workout.date || $0.id == workout.id }) else { continue }
                let item = SyncPlannedWorkout(
                    id: workout.id, date: workout.date, reportId: isByHand ? nil : id, dataSource: source,
                    origin: isByHand ? "manual" : "coach", workout: workout,
                    createdAt: createdAt, updatedAt: row.string("amended_at") ?? createdAt
                )
                known.append(item)
                try savePlannedWorkout(item)
            }
        }
    }

    private func importSetting(_ key: String, _ json: String, updatedAt: String) throws {
        /// Only what was ever changed is stored, so the rest are the defaults.
        func save<T: Codable>(_ name: String, over defaults: T) throws {
            guard var all = try JSONSerialization.jsonObject(with: JSONEncoder().encode(defaults)) as? [String: Any],
                  let stored = try? JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any] else { return }
            all.merge(stored) { $1 }
            guard let value = try? JSONDecoder().decode(T.self, from: JSONSerialization.data(withJSONObject: all)) else { return }
            try saveSetting(name, value: value, updatedAt: updatedAt)
        }
        let settings = try loadSyncedSettings()
        switch key {
        case "athlete_profile" where settings.athlete == nil: try save("athlete", over: AthleteProfile.phoneDefault)
        case "schedule_config" where settings.schedule == nil: try save("schedule", over: ScheduleConfig.phoneDefault)
        case "default_workout_times" where settings.defaultWorkoutTimes == nil:
            try save("defaultWorkoutTimes", over: LocalTrainingStore.defaultWorkoutTimes)
        case "push_notification_config" where settings.notifications == nil:
            try save("notifications", over: PushNotificationConfig.phoneDefault)
        case "theme_color" where settings.themeColor == nil:
            if let color: ThemeColorID = Self.decode(json) { try saveSetting("themeColor", value: color, updatedAt: updatedAt) }
        case "theme_mode" where settings.themeMode == nil:
            if let mode: String = Self.decode(json) { try saveSetting("themeMode", value: mode, updatedAt: updatedAt) }
        case "onboarding_completed_at": try setSyncMetaString("onboarding_completed", "1")
        default: break
        }
    }

    private static func decode<T: Decodable>(_ json: String?) -> T? {
        // A bare string isn't a JSON document to every decoder, so it goes in an array.
        json.flatMap { try? JSONDecoder().decode([T].self, from: Data("[\($0)]".utf8)).first }
    }
}
