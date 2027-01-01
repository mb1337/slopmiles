import CryptoKit
import Foundation
import OSLog

/// Always-local, zero-dependency SQLite database for SlopMiles on iOS and iPadOS.
///
/// Storage layout inside the shared App Group container:
/// - `slopmiles.db` (backed up): Tier 1 user-authored entities, Tier 3 cached coach artifacts, sync metadata.
/// - `health/health_cache.db` (excluded from backup): Tier 2 lightweight activity summaries, normalized
///   daily metrics, optional series cache, and derived `workout_matches`.
/// - `blobs/<sha256>.jpg`: Content-addressed shoe photos shared across local UI, Watch, CloudKit `CKAsset`,
///   and server `/api/blobs/:hash`.
actor LocalDatabase {
    static let shared = LocalDatabase(legacyFolder: .applicationSupportDirectory)

    private nonisolated let queue = DispatchSerialQueue(label: "app.slopmiles.localdb", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "database")
    private static let schemaVersion = 1

    let folder: URL
    /// Where the app kept training before this database, to bring it over once.
    private let legacyFolder: URL?
    private var conn: SQLiteConnection?
    private(set) var wasMainSetAside = false
    private(set) var healthStartedEmpty = false
    private(set) var problem: String?

    private let encoder: JSONEncoder = {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys]
        return enc
    }()
    private let decoder = JSONDecoder()

    init(folder: URL = AppGroupContainer.databaseFolder, legacyFolder: URL? = nil) {
        self.folder = folder
        self.legacyFolder = legacyFolder
    }

    // MARK: - Lifecycle

    func openIfNeeded() throws -> SQLiteConnection {
        if let conn { return conn }
        try AppGroupContainer.prepareDirectories(in: folder)

        let mainURL = AppGroupContainer.mainDatabaseURL(in: folder)
        let healthURL = AppGroupContainer.healthDatabaseURL(in: folder)
        healthStartedEmpty = !FileManager.default.fileExists(atPath: healthURL.path)
        // Reading every page takes too long for each launch, so that's only for when `checkForDamage` found some.
        let isSuspect = FileManager.default.fileExists(atPath: damageNote.path)

        let db: SQLiteConnection
        do {
            let candidate = try SQLiteConnection(url: mainURL)
            if isSuspect { try candidate.quickCheck() } else { try candidate.verifyReadable() }
            db = candidate
        } catch let error as SQLiteError where error.isDamaged {
            Self.log.fault("Main database damaged, setting aside: \(error.message)")
            try SQLiteConnection.setAsideCorruptDatabase(mainURL)
            wasMainSetAside = true
            problem = String(localized: "Your training data couldn't be read, so SlopMiles started fresh. The unreadable file was kept.")
            db = try SQLiteConnection(url: mainURL)
        }

        do {
            try db.attach(url: healthURL, as: "health")
            if isSuspect { try db.quickCheck(schema: "health") } else { try db.verifyReadable(schema: "health") }
        } catch let error as SQLiteError where error.isDamaged {
            Self.log.error("Health cache database damaged, rebuilding: \(error.message)")
            db.detach("health")
            SQLiteConnection.removeDatabaseFiles(healthURL)
            healthStartedEmpty = true
            try db.attach(url: healthURL, as: "health")
        }

        try migrateIfNeeded(db)
        self.conn = db
        if isSuspect { try? FileManager.default.removeItem(at: damageNote) }
        if let legacyFolder {
            do {
                if try !importLegacyTraining(from: legacyFolder) {
                    problem = String(localized: "Your training from the previous version couldn't be read. The file was kept.")
                }
            } catch {
                // Nothing was stored, and the old files are still there: the next launch tries again.
                Self.log.error("Couldn't bring over the previous version's training: \(error.localizedDescription)")
                problem = String(localized: "Your training from the previous version couldn't be brought over yet. SlopMiles tries again the next time it opens.")
            }
        }
        return db
    }

    /// Left by `checkForDamage` for the next launch.
    private nonisolated var damageNote: URL { folder.appending(path: "damaged") }

    /// Reads every page of both databases, on connections of its own so nothing waits for it. Opening only
    /// reads the start of them. The next launch recovers from what this finds, before anything uses them.
    @concurrent nonisolated func checkForDamage() async {
        for file in [AppGroupContainer.mainDatabaseURL(in: folder), AppGroupContainer.healthDatabaseURL(in: folder)]
        where FileManager.default.fileExists(atPath: file.path) {
            do {
                try SQLiteConnection(url: file, readOnly: true).quickCheck()
            } catch let error as SQLiteError where error.isDamaged {
                Self.log.fault("\(file.lastPathComponent) is damaged: \(error.message)")
                try? Data().write(to: damageNote)
            } catch {
                Self.log.error("Couldn't check \(file.lastPathComponent): \(error.localizedDescription)")
            }
        }
    }

    func takeHealthStartedEmpty() throws -> Bool {
        _ = try openIfNeeded()
        defer { healthStartedEmpty = false }
        return healthStartedEmpty
    }

    /// Erases all training data. With `preserveSettings` ("Delete All Data") it's also deleted from iCloud, and so
    /// from the athlete's other devices. Without ("Disconnect & Clear This Device") only this device forgets it.
    func eraseAllData(preserveSettings: Bool = false) throws {
        let db = try openIfNeeded()
        try db.transaction {
            if preserveSettings {
                let now = Self.isoNow()
                for (type, table, key) in Self.syncedTables { try queueTombstones(type, "SELECT \(key) AS id FROM \(table)", deletedAt: now, in: db) }
                try queueHealthTombstones(deletedAt: now, in: db)
            } else {
                try db.run("DELETE FROM pending_tombstones")
            }
            for table in [
                "planned_workouts", "saved_workouts", "recent_workouts",
                "shoes", "courses", "races", "vdot_entries",
                "run_shoes", "run_notes", "run_corrections",
                "weekly_reviews", "assessments", "roadmaps",
                "coach_memories", "coach_chat_sessions", "coach_chat_messages",
                "cloudkit_record_meta",
            ] {
                try db.run("DELETE FROM \(table)")
            }
            for healthTable in ["health.activities", "health.activity_series", "health.daily_metrics", "health.workout_matches"] {
                try db.run("DELETE FROM \(healthTable)")
            }
            if !preserveSettings {
                try db.run("DELETE FROM athlete_settings")
                try db.run("DELETE FROM sync_meta WHERE key != ?", [.text(Self.legacyImportedKey)])
            } else {
                try db.run("DELETE FROM sync_meta WHERE key IN ('server_cursor', 'health_last_sync_at', 'health_device_label', 'hr_zones_version', 'observed_max_hr')")
            }
        }
        clearAllBlobs()
        if let legacyFolder { removeLegacyTraining(in: legacyFolder) }
    }

    /// What the server gave this device, before it sends everything again. Edits it doesn't have yet stay.
    private func clearServerCopies(in db: SQLiteConnection) throws {
        for (_, table, _) in Self.syncedTables { try db.run("DELETE FROM \(table) WHERE dirty = 0") }
        try clearCoachCopies(in: db)
        for table in ["health.activities", "health.activity_series", "health.daily_metrics", "health.workout_matches"] {
            try db.run("DELETE FROM \(table)")
        }
    }

    private func clearCoachCopies(in db: SQLiteConnection) throws {
        for table in ["weekly_reviews", "assessments", "roadmaps", "coach_memories", "coach_chat_sessions", "coach_chat_messages"] {
            try db.run("DELETE FROM \(table)")
        }
    }

    /// What the athlete writes, by the column that identifies it.
    private static let syncedTables: [(type: SyncEntityType, table: String, key: String)] = [
        (.plannedWorkout, "planned_workouts", "id"), (.savedWorkout, "saved_workouts", "id"), (.shoe, "shoes", "id"),
        (.course, "courses", "id"), (.race, "races", "id"), (.vdotEntry, "vdot_entries", "id"),
        (.runShoe, "run_shoes", "run_id"), (.runNote, "run_notes", "id"), (.runCorrection, "run_corrections", "run_id"),
    ]

    // MARK: - Schema Migrations

    private func migrateIfNeeded(_ db: SQLiteConnection) throws {
        let mainVer = try db.userVersion(schema: "main")
        if mainVer < Self.schemaVersion {
            try db.transaction {
                try db.execute("""
                CREATE TABLE IF NOT EXISTS planned_workouts (
                    id TEXT PRIMARY KEY,
                    date TEXT NOT NULL,
                    report_id TEXT,
                    data_source TEXT NOT NULL DEFAULT 'apple_health',
                    origin TEXT NOT NULL DEFAULT 'manual',
                    workout_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    sync_rev INTEGER NOT NULL DEFAULT 0,
                    dirty INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_planned_workouts_date ON planned_workouts (date);
                CREATE INDEX IF NOT EXISTS idx_planned_workouts_report ON planned_workouts (report_id);
                CREATE INDEX IF NOT EXISTS idx_planned_workouts_dirty ON planned_workouts (dirty);

                CREATE TABLE IF NOT EXISTS saved_workouts (
                    id TEXT PRIMARY KEY,
                    workout_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    last_used_at TEXT,
                    dirty INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS recent_workouts (
                    id TEXT PRIMARY KEY,
                    workout_json TEXT NOT NULL,
                    used_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_recent_workouts_used ON recent_workouts (used_at DESC);

                CREATE TABLE IF NOT EXISTS shoes (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    brand TEXT,
                    initial_distance_meters REAL NOT NULL DEFAULT 0,
                    max_distance_meters REAL,
                    retired INTEGER NOT NULL DEFAULT 0,
                    retired_at TEXT,
                    has_image INTEGER NOT NULL DEFAULT 0,
                    image_updated_at TEXT,
                    image_hash TEXT,
                    notes TEXT,
                    accent_color TEXT,
                    curation_pending INTEGER NOT NULL DEFAULT 0,
                    sort_order INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS courses (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    is_track INTEGER NOT NULL DEFAULT 0,
                    course_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS races (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    date TEXT NOT NULL,
                    distance TEXT NOT NULL,
                    goal_time TEXT,
                    finish_time TEXT,
                    finish_run_id TEXT,
                    notes TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_races_date ON races (date ASC);

                CREATE TABLE IF NOT EXISTS vdot_entries (
                    id TEXT PRIMARY KEY,
                    recorded_at TEXT NOT NULL,
                    set_by TEXT NOT NULL,
                    value REAL,
                    source TEXT,
                    detail TEXT,
                    effort_date TEXT,
                    run_id TEXT,
                    dirty INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_vdot_recorded ON vdot_entries (recorded_at DESC, id DESC);

                CREATE TABLE IF NOT EXISTS run_shoes (
                    run_id TEXT PRIMARY KEY,
                    shoe_id TEXT NOT NULL,
                    assigned_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS run_notes (
                    id TEXT PRIMARY KEY,
                    run_id TEXT NOT NULL,
                    content TEXT NOT NULL,
                    source TEXT NOT NULL,
                    session_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_run_notes_run ON run_notes (run_id, created_at ASC);

                CREATE TABLE IF NOT EXISTS run_corrections (
                    run_id TEXT PRIMARY KEY,
                    correction_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS athlete_settings (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );

                -- Tier 3: Server-owned coach artifacts (cached locally for offline reading)
                CREATE TABLE IF NOT EXISTS weekly_reviews (
                    id TEXT PRIMARY KEY,
                    data_source TEXT NOT NULL,
                    week_start_date TEXT NOT NULL,
                    plan_start_date TEXT NOT NULL,
                    plan_end_date TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    unread INTEGER NOT NULL DEFAULT 0,
                    review_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_weekly_reviews_created ON weekly_reviews (created_at DESC);

                CREATE TABLE IF NOT EXISTS assessments (
                    id TEXT PRIMARY KEY,
                    data_source TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    unread INTEGER NOT NULL DEFAULT 0,
                    assessment_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS roadmaps (
                    id TEXT PRIMARY KEY,
                    data_source TEXT NOT NULL,
                    end_date TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    roadmap_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS coach_memories (
                    id TEXT PRIMARY KEY,
                    retired_at TEXT,
                    updated_at TEXT NOT NULL,
                    memory_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS coach_chat_sessions (
                    id TEXT PRIMARY KEY,
                    updated_at TEXT NOT NULL,
                    unread INTEGER NOT NULL DEFAULT 0,
                    session_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS coach_chat_messages (
                    id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    message_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON coach_chat_messages (session_id, created_at ASC);

                -- Sync metadata & outbox tombstones
                CREATE TABLE IF NOT EXISTS sync_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT,
                    blob_value BLOB
                );

                CREATE TABLE IF NOT EXISTS pending_tombstones (
                    entity_type TEXT NOT NULL,
                    entity_id TEXT NOT NULL,
                    deleted_at TEXT NOT NULL,
                    PRIMARY KEY (entity_type, entity_id)
                );

                CREATE TABLE IF NOT EXISTS cloudkit_record_meta (
                    zone_name TEXT NOT NULL,
                    record_type TEXT NOT NULL,
                    record_name TEXT NOT NULL,
                    system_fields BLOB NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (zone_name, record_type, record_name)
                );
                """)
                try db.setUserVersion(Self.schemaVersion, schema: "main")
            }
        }

        let healthVer = try db.userVersion(schema: "health")
        if healthVer < Self.schemaVersion {
            try db.transaction {
                try db.execute("""
                CREATE TABLE IF NOT EXISTS health.activities (
                    id TEXT PRIMARY KEY,
                    source TEXT NOT NULL DEFAULT 'apple_health',
                    activity_type TEXT NOT NULL,
                    is_run INTEGER NOT NULL,
                    is_indoor INTEGER NOT NULL DEFAULT 0,
                    start_date TEXT NOT NULL,
                    end_date TEXT NOT NULL,
                    local_date TEXT NOT NULL,
                    duration_seconds REAL NOT NULL,
                    distance_meters REAL,
                    run_json TEXT,
                    workout_summary_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS health.idx_activities_source_start ON activities (source, start_date DESC);
                CREATE INDEX IF NOT EXISTS health.idx_activities_source_local ON activities (source, local_date DESC);

                CREATE TABLE IF NOT EXISTS health.activity_series (
                    activity_id TEXT PRIMARY KEY,
                    series_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS health.daily_metrics (
                    date TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'apple_health',
                    resting_hr REAL,
                    hrv_sdnn_ms REAL,
                    vo2_max REAL,
                    respiratory_rate REAL,
                    wrist_temp_c REAL,
                    steps REAL,
                    active_kcal REAL,
                    body_mass_kg REAL,
                    sleep_asleep_min REAL,
                    sleep_deep_min REAL,
                    sleep_rem_min REAL,
                    sleep_core_min REAL,
                    sleep_awake_min REAL,
                    metrics_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    dirty INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (date, source)
                );
                CREATE INDEX IF NOT EXISTS health.idx_daily_metrics_source_date ON daily_metrics (source, date ASC);

                CREATE TABLE IF NOT EXISTS health.workout_matches (
                    planned_workout_id TEXT NOT NULL,
                    activity_id TEXT NOT NULL,
                    match_kind TEXT NOT NULL,
                    matched_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (planned_workout_id, activity_id, match_kind)
                );
                """)
                try db.setUserVersion(Self.schemaVersion, schema: "health")
            }
        }
    }

    // MARK: - Sync Meta & Blobs

    func syncMetaString(_ key: String) throws -> String? {
        try openIfNeeded().queryOne("SELECT value FROM sync_meta WHERE key = ?", [.text(key)])?.string("value")
    }

    func setSyncMetaString(_ key: String, _ value: String?) throws {
        let db = try openIfNeeded()
        if let value {
            try db.run(
                "INSERT INTO sync_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [.text(key), .text(value)]
            )
        } else {
            try db.run("DELETE FROM sync_meta WHERE key = ?", [.text(key)])
        }
    }

    func syncMetaBlob(_ key: String) throws -> Data? {
        try openIfNeeded().queryOne("SELECT blob_value FROM sync_meta WHERE key = ?", [.text(key)])?.data("blob_value")
    }

    func setSyncMetaBlob(_ key: String, _ data: Data?) throws {
        let db = try openIfNeeded()
        if let data {
            try db.run(
                "INSERT INTO sync_meta (key, blob_value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET blob_value = excluded.blob_value",
                [.text(key), .blob(data)]
            )
        } else {
            try db.run("DELETE FROM sync_meta WHERE key = ?", [.text(key)])
        }
    }

    func serverCursor() throws -> Int {
        Int(try syncMetaString("server_cursor") ?? "0") ?? 0
    }

    func setServerCursor(_ cursor: Int) throws {
        try setSyncMetaString("server_cursor", String(max(0, cursor)))
    }

    // MARK: - Content-Addressed Blobs (Shoe Photos)

    nonisolated static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    func saveBlob(_ data: Data) throws -> String {
        try AppGroupContainer.prepareDirectories(in: folder)
        let hash = Self.sha256Hex(data)
        let url = AppGroupContainer.blobsFolderURL(in: folder).appending(path: "\(hash).jpg")
        if !FileManager.default.fileExists(atPath: url.path) {
            try data.write(to: url, options: .atomic)
        }
        return hash
    }

    func blobURL(hash: String) -> URL? {
        let clean = hash.lowercased()
        guard clean.count == 64, clean.allSatisfy(\.isHexDigit) else { return nil }
        let url = AppGroupContainer.blobsFolderURL(in: folder).appending(path: "\(clean).jpg")
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }

    func readBlob(hash: String) -> Data? {
        blobURL(hash: hash).flatMap { try? Data(contentsOf: $0) }
    }

    private func clearAllBlobs() {
        let dir = AppGroupContainer.blobsFolderURL(in: folder)
        let files = (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? []
        for file in files { try? FileManager.default.removeItem(at: file) }
    }

    // MARK: - CloudKit Record System Fields

    func cloudKitSystemFields(zone: String, recordType: String, recordName: String) throws -> Data? {
        try openIfNeeded().queryOne(
            "SELECT system_fields FROM cloudkit_record_meta WHERE zone_name = ? AND record_type = ? AND record_name = ?",
            [.text(zone), .text(recordType), .text(recordName)]
        )?.data("system_fields")
    }

    func saveCloudKitSystemFields(zone: String, recordType: String, recordName: String, data: Data) throws {
        try openIfNeeded().run(
            """
            INSERT INTO cloudkit_record_meta (zone_name, record_type, record_name, system_fields, updated_at)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(zone_name, record_type, record_name) DO UPDATE SET
                system_fields = excluded.system_fields, updated_at = excluded.updated_at
            """,
            [.text(zone), .text(recordType), .text(recordName), .blob(data), .text(Self.isoNow())]
        )
    }

    func deleteCloudKitSystemFields(zone: String, recordType: String, recordName: String) throws {
        try openIfNeeded().run(
            "DELETE FROM cloudkit_record_meta WHERE zone_name = ? AND record_type = ? AND record_name = ?",
            [.text(zone), .text(recordType), .text(recordName)]
        )
    }

    /// Queues the deletion of what iCloud still has and this device doesn't: a server says what was deleted while this
    /// device was on it, and iCloud never heard. `includingHealth` only on the device that sends that to iCloud.
    func queueDeletionsICloudMissed(includingHealth: Bool) throws {
        let db = try openIfNeeded()
        let now = Self.isoNow()
        func queue(_ type: SyncEntityType, unlessIn rows: String) throws {
            let prefix = "\(type.rawValue)|"
            try queueTombstones(
                type,
                "SELECT substr(record_name, ?) AS id FROM cloudkit_record_meta "
                    + "WHERE substr(record_name, 1, ?) = ? AND substr(record_name, ?) NOT IN (\(rows))",
                [.int(prefix.count + 1), .int(prefix.count), .text(prefix), .int(prefix.count + 1)], deletedAt: now, in: db
            )
        }
        try db.transaction {
            for (type, table, key) in Self.syncedTables { try queue(type, unlessIn: "SELECT \(key) FROM \(table)") }
            guard includingHealth else { return }
            // Without any of it, the cache was just made anew: backups leave it out.
            if try db.queryOne("SELECT 1 FROM health.activities LIMIT 1") != nil {
                try queue(.activityRun, unlessIn: "SELECT id FROM health.activities WHERE is_run = 1")
                try queue(.activityOther, unlessIn: "SELECT id FROM health.activities WHERE is_run = 0")
            }
            if try db.queryOne("SELECT 1 FROM health.daily_metrics LIMIT 1") != nil {
                try queue(.dailyMetrics, unlessIn: "SELECT source || ':' || date FROM health.daily_metrics")
            }
        }
    }

    /// Another iCloud account has none of the records that the last one had.
    func forgetCloudKitRecords() throws {
        let db = try openIfNeeded()
        try db.run("DELETE FROM cloudkit_record_meta")
        try db.run("DELETE FROM sync_meta WHERE key IN ('telemetry_writer_is_phone', 'moved_to_server_json')")
    }

    // MARK: - Tier 1: Settings

    func loadSyncedSettings() throws -> SyncedSettingsPayload {
        let db = try openIfNeeded()
        let rows = try db.query("SELECT key, value_json, updated_at FROM athlete_settings")
        var payload = SyncedSettingsPayload()
        for row in rows {
            let key = row.requiredString("key")
            let updatedAt = row.requiredString("updated_at")
            guard let data = row.requiredString("value_json").data(using: .utf8) else { continue }
            switch key {
            case "athlete":
                if let val = try? decoder.decode(AthleteProfile.self, from: data) {
                    payload.athlete = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            case "schedule":
                if let val = try? decoder.decode(ScheduleConfig.self, from: data) {
                    payload.schedule = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            case "defaultWorkoutTimes":
                if let val = try? decoder.decode([String: String].self, from: data) {
                    payload.defaultWorkoutTimes = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            case "notifications":
                if let val = try? decoder.decode(PushNotificationConfig.self, from: data) {
                    payload.notifications = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            case "themeColor":
                if let val = try? decoder.decode(ThemeColorID.self, from: data) {
                    payload.themeColor = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            case "themeMode":
                if let val = try? decoder.decode(String.self, from: data) {
                    payload.themeMode = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            case "heartRateZones":
                if let val = try? decoder.decode([Int].self, from: data) {
                    payload.heartRateZones = TimestampedSetting(value: val, updatedAt: updatedAt)
                }
            default:
                break
            }
        }
        return payload
    }

    func saveSetting<T: Encodable>(_ key: String, value: T, updatedAt: String = LocalDatabase.isoNow(), markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty {
            // Respect LWW when applying a remote setting.
            if let existingAt = try db.queryOne("SELECT updated_at FROM athlete_settings WHERE key = ?", [.text(key)])?.string("updated_at"),
               existingAt >= updatedAt {
                return
            }
        }
        let json = try encodeJSON(value)
        try db.run(
            """
            INSERT INTO athlete_settings (key, value_json, updated_at, dirty)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                value_json = excluded.value_json,
                updated_at = excluded.updated_at,
                dirty = excluded.dirty
            """,
            [.text(key), .text(json), .text(updatedAt), .bool(markDirty)]
        )
    }

    /// Follows the phone's time zone without a server. That isn't an edit: it doesn't sync, and an edit made on
    /// another device still counts as newer.
    func setScheduleTimeZone(_ identifier: String) throws {
        guard var schedule = try loadSyncedSettings().schedule?.value, schedule.timezone != identifier else { return }
        schedule.timezone = identifier
        try openIfNeeded().run("UPDATE athlete_settings SET value_json = ? WHERE key = 'schedule'", [.text(encodeJSON(schedule))])
    }

    // MARK: - Tier 1: Planned Workouts

    /// All of these changes, or none.
    func changePlannedWorkouts(deleting ids: [String], saving items: [SyncPlannedWorkout], at now: String) throws {
        try openIfNeeded().transaction {
            for id in ids { try deletePlannedWorkout(id: id, deletedAt: now) }
            for item in items { try savePlannedWorkout(item) }
        }
    }

    func listPlannedWorkouts(dataSource: String? = nil) throws -> [SyncPlannedWorkout] {
        let db = try openIfNeeded()
        let rows: [SQLRow]
        if let dataSource {
            if dataSource == "demo" {
                rows = try db.query("SELECT * FROM planned_workouts WHERE data_source = 'demo' ORDER BY date ASC, id ASC")
            } else {
                rows = try db.query("SELECT * FROM planned_workouts WHERE data_source != 'demo' ORDER BY date ASC, id ASC")
            }
        } else {
            rows = try db.query("SELECT * FROM planned_workouts ORDER BY date ASC, id ASC")
        }
        return rows.compactMap { decodePlannedWorkoutRow($0) }
    }

    func plannedWorkout(id: String) throws -> SyncPlannedWorkout? {
        guard let row = try openIfNeeded().queryOne("SELECT * FROM planned_workouts WHERE id = ?", [.text(id)]) else {
            return nil
        }
        return decodePlannedWorkoutRow(row)
    }

    func savePlannedWorkout(_ item: SyncPlannedWorkout, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty, try keepsLocal(.plannedWorkout, id: item.id, over: item.updatedAt, in: db) { return }
        let json = try encodeJSON(item.workout)
        try db.run(
            """
            INSERT INTO planned_workouts (id, date, report_id, data_source, origin, workout_json, created_at, updated_at, sync_rev, dirty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                date = excluded.date,
                report_id = excluded.report_id,
                data_source = excluded.data_source,
                origin = excluded.origin,
                workout_json = excluded.workout_json,
                updated_at = excluded.updated_at,
                sync_rev = excluded.sync_rev,
                dirty = excluded.dirty
            """,
            [
                .text(item.id), .text(item.date), .optional(item.reportId),
                .text(item.dataSource), .text(item.origin), .text(json),
                .text(item.createdAt), .text(item.updatedAt),
                .int(item.syncRev ?? 0), .bool(markDirty),
            ]
        )
        try clearTombstone(entityType: .plannedWorkout, entityId: item.id, in: db)
    }

    func deletePlannedWorkout(id: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.transaction {
            try db.run("DELETE FROM health.workout_matches WHERE planned_workout_id = ?", [.text(id)])
            try db.run("DELETE FROM planned_workouts WHERE id = ?", [.text(id)])
            if recordTombstone {
                try queueTombstone(entityType: .plannedWorkout, entityId: id, deletedAt: deletedAt, in: db)
            }
        }
    }

    private func decodePlannedWorkoutRow(_ row: SQLRow) -> SyncPlannedWorkout? {
        guard let data = row.requiredString("workout_json").data(using: .utf8),
              let workout = try? decoder.decode(PlannedWorkout.self, from: data) else { return nil }
        return SyncPlannedWorkout(
            id: row.requiredString("id"),
            date: row.requiredString("date"),
            reportId: row.string("report_id"),
            dataSource: row.requiredString("data_source"),
            origin: row.requiredString("origin"),
            workout: workout,
            createdAt: row.requiredString("created_at"),
            updatedAt: row.requiredString("updated_at"),
            syncRev: row.int("sync_rev")
        )
    }

    // MARK: - Tier 1: Saved & Recent Workouts (replaces workouts.json)

    func listSavedWorkouts() throws -> [SavedWorkout] {
        let rows = try openIfNeeded().query(
            "SELECT * FROM saved_workouts ORDER BY COALESCE(last_used_at, updated_at) DESC, id ASC"
        )
        return rows.compactMap(decodeSavedWorkoutRow)
    }

    func savedWorkout(id: String) throws -> SavedWorkout? {
        try openIfNeeded().queryOne("SELECT * FROM saved_workouts WHERE id = ?", [.text(id)]).flatMap(decodeSavedWorkoutRow)
    }

    private func decodeSavedWorkoutRow(_ row: SQLRow) -> SavedWorkout? {
        guard let data = row.requiredString("workout_json").data(using: .utf8),
              let template = try? decoder.decode(WorkoutTemplate.self, from: data) else { return nil }
        return SavedWorkout(
            id: row.requiredString("id"),
            workout: template,
            createdAt: row.requiredString("created_at"),
            updatedAt: row.requiredString("updated_at"),
            lastUsedAt: row.string("last_used_at")
        )
    }

    func saveSavedWorkout(_ item: SavedWorkout, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty, try keepsLocal(.savedWorkout, id: item.id, over: item.updatedAt, in: db) {
            // Starting a workout doesn't change it, so when it was last started counts by itself.
            if let used = item.lastUsedAt {
                try db.run(
                    "UPDATE saved_workouts SET last_used_at = ? WHERE id = ? AND COALESCE(last_used_at, '') < ?",
                    [.text(used), .text(item.id), .text(used)]
                )
            }
            return
        }
        let json = try encodeJSON(item.workout)
        try db.run(
            """
            INSERT INTO saved_workouts (id, workout_json, created_at, updated_at, last_used_at, dirty)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                workout_json = excluded.workout_json,
                updated_at = excluded.updated_at,
                last_used_at = NULLIF(MAX(COALESCE(excluded.last_used_at, ''), COALESCE(saved_workouts.last_used_at, '')), ''),
                dirty = MAX(excluded.dirty, saved_workouts.dirty = 1
                    AND COALESCE(saved_workouts.last_used_at, '') > COALESCE(excluded.last_used_at, ''))
            """,
            [.text(item.id), .text(json), .text(item.createdAt), .text(item.updatedAt), .optional(item.lastUsedAt), .bool(markDirty)]
        )
        try clearTombstone(entityType: .savedWorkout, entityId: item.id, in: db)
    }

    func deleteSavedWorkout(id: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.run("DELETE FROM saved_workouts WHERE id = ?", [.text(id)])
        if recordTombstone {
            try queueTombstone(entityType: .savedWorkout, entityId: id, deletedAt: deletedAt, in: db)
        }
    }

    func listRecentWorkouts(limit: Int = 10) throws -> [RecentWorkout] {
        let rows = try openIfNeeded().query("SELECT * FROM recent_workouts ORDER BY used_at DESC LIMIT ?", [.int(limit)])
        return rows.compactMap { row in
            guard let data = row.requiredString("workout_json").data(using: .utf8),
                  let template = try? decoder.decode(WorkoutTemplate.self, from: data) else { return nil }
            return RecentWorkout(id: row.requiredString("id"), workout: template, usedAt: row.requiredString("used_at"))
        }
    }

    func saveRecentWorkout(_ item: RecentWorkout, maxCount: Int = 10) throws {
        let db = try openIfNeeded()
        let json = try encodeJSON(item.workout)
        try db.transaction {
            try db.run(
                """
                INSERT INTO recent_workouts (id, workout_json, used_at) VALUES (?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET workout_json = excluded.workout_json, used_at = excluded.used_at
                """,
                [.text(item.id), .text(json), .text(item.usedAt)]
            )
            try db.run(
                "DELETE FROM recent_workouts WHERE id NOT IN (SELECT id FROM recent_workouts ORDER BY used_at DESC LIMIT ?)",
                [.int(maxCount)]
            )
        }
    }

    func deleteRecentWorkout(id: String) throws {
        try openIfNeeded().run("DELETE FROM recent_workouts WHERE id = ?", [.text(id)])
    }

    // MARK: - Tier 1: Shoes

    func listShoeRecords() throws -> [SyncShoeRecord] {
        let rows = try openIfNeeded().query(
            """
            SELECT * FROM shoes
            ORDER BY retired ASC,
              CASE WHEN retired = 0 THEN sort_order END ASC,
              CASE WHEN retired = 1 THEN COALESCE(retired_at, updated_at) END DESC,
              created_at ASC
            """
        )
        return rows.map(rowToShoeRecord)
    }

    func shoeRecord(id: String) throws -> SyncShoeRecord? {
        try openIfNeeded().queryOne("SELECT * FROM shoes WHERE id = ?", [.text(id)]).map(rowToShoeRecord)
    }

    func saveShoeRecord(_ record: SyncShoeRecord, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        var shoe = record
        if !markDirty, shoe.imageHash == nil, let here = try shoeRecord(id: shoe.id), here.updatedAt == shoe.updatedAt, here.imageHash != nil {
            // The same version, without the photo that the server couldn't take.
            (shoe.hasImage, shoe.imageHash, shoe.imageUpdatedAt) = (here.hasImage, here.imageHash, here.imageUpdatedAt)
        }
        if !markDirty, try keepsLocal(.shoe, id: shoe.id, over: shoe.updatedAt, in: db) { return }
        try db.run(
            """
            INSERT INTO shoes (
                id, name, brand, initial_distance_meters, max_distance_meters,
                retired, retired_at, has_image, image_updated_at, image_hash,
                notes, accent_color, curation_pending, sort_order, created_at, updated_at, dirty
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                brand = excluded.brand,
                initial_distance_meters = excluded.initial_distance_meters,
                max_distance_meters = excluded.max_distance_meters,
                retired = excluded.retired,
                retired_at = excluded.retired_at,
                has_image = excluded.has_image,
                image_updated_at = excluded.image_updated_at,
                image_hash = excluded.image_hash,
                notes = excluded.notes,
                accent_color = excluded.accent_color,
                curation_pending = excluded.curation_pending,
                sort_order = excluded.sort_order,
                updated_at = excluded.updated_at,
                dirty = excluded.dirty
            """,
            [
                .text(shoe.id), .text(shoe.name), .optional(shoe.brand),
                .double(shoe.initialDistanceMeters), .optional(shoe.maxDistanceMeters),
                .bool(shoe.retired), .optional(shoe.retiredAt),
                .bool(shoe.hasImage), .optional(shoe.imageUpdatedAt), .optional(shoe.imageHash),
                .optional(shoe.notes), .optional(shoe.accentColor),
                .bool(shoe.curationPending == true), .int(shoe.sortOrder),
                .text(shoe.createdAt), .text(shoe.updatedAt), .bool(markDirty),
            ]
        )
        try clearTombstone(entityType: .shoe, entityId: shoe.id, in: db)
    }

    func deleteShoe(id: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.transaction {
            let runIDs = try db.query("SELECT run_id FROM run_shoes WHERE shoe_id = ?", [.text(id)]).map { $0.requiredString("run_id") }
            try db.run("DELETE FROM run_shoes WHERE shoe_id = ?", [.text(id)])
            try db.run("DELETE FROM shoes WHERE id = ?", [.text(id)])
            if recordTombstone {
                for runID in runIDs {
                    try queueTombstone(entityType: .runShoe, entityId: runID, deletedAt: deletedAt, in: db)
                }
                try queueTombstone(entityType: .shoe, entityId: id, deletedAt: deletedAt, in: db)
            }
        }
    }

    private func rowToShoeRecord(_ row: SQLRow) -> SyncShoeRecord {
        SyncShoeRecord(
            id: row.requiredString("id"),
            name: row.requiredString("name"),
            brand: row.string("brand"),
            initialDistanceMeters: row.double("initial_distance_meters") ?? 0,
            maxDistanceMeters: row.double("max_distance_meters"),
            isDefault: false,
            retired: row.bool("retired"),
            retiredAt: row.string("retired_at"),
            hasImage: row.bool("has_image"),
            imageUpdatedAt: row.string("image_updated_at"),
            imageHash: row.string("image_hash"),
            notes: row.string("notes"),
            accentColor: row.string("accent_color"),
            curationPending: row.bool("curation_pending") ? true : nil,
            sortOrder: row.int("sort_order") ?? 0,
            createdAt: row.requiredString("created_at"),
            updatedAt: row.requiredString("updated_at")
        )
    }

    // MARK: - Tier 1: Courses, Races, VDOT, Run Overlays

    func listCourses() throws -> [MeasuredCourse] {
        let rows = try openIfNeeded().query("SELECT course_json FROM courses ORDER BY name COLLATE NOCASE ASC, created_at ASC")
        return rows.compactMap { row in
            row.requiredString("course_json").data(using: .utf8).flatMap { try? decoder.decode(MeasuredCourse.self, from: $0) }
        }
    }

    func course(id: String) throws -> MeasuredCourse? {
        guard let json = try openIfNeeded().queryOne("SELECT course_json FROM courses WHERE id = ?", [.text(id)])?.string("course_json"),
              let data = json.data(using: .utf8) else { return nil }
        return try? decoder.decode(MeasuredCourse.self, from: data)
    }

    func saveCourse(_ course: MeasuredCourse, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty, try keepsLocal(.course, id: course.id, over: course.updatedAt, in: db) { return }
        let json = try encodeJSON(course)
        try db.run(
            """
            INSERT INTO courses (id, name, is_track, course_json, created_at, updated_at, dirty)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, is_track = excluded.is_track, course_json = excluded.course_json,
                updated_at = excluded.updated_at, dirty = excluded.dirty
            """,
            [.text(course.id), .text(course.name), .bool(course.isTrack), .text(json), .text(course.createdAt), .text(course.updatedAt), .bool(markDirty)]
        )
        try clearTombstone(entityType: .course, entityId: course.id, in: db)
    }

    func deleteCourse(id: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.run("DELETE FROM courses WHERE id = ?", [.text(id)])
        if recordTombstone { try queueTombstone(entityType: .course, entityId: id, deletedAt: deletedAt, in: db) }
    }

    func listRaces() throws -> [RaceEvent] {
        let rows = try openIfNeeded().query("SELECT * FROM races ORDER BY date ASC, created_at ASC")
        return rows.map(rowToRace)
    }

    func race(id: String) throws -> RaceEvent? {
        try openIfNeeded().queryOne("SELECT * FROM races WHERE id = ?", [.text(id)]).map(rowToRace)
    }

    private func rowToRace(_ row: SQLRow) -> RaceEvent {
        RaceEvent(
            id: row.requiredString("id"),
            name: row.requiredString("name"),
            date: row.requiredString("date"),
            distance: row.requiredString("distance"),
            goalTime: row.string("goal_time"),
            finishTime: row.string("finish_time"),
            finishRunId: row.string("finish_run_id"),
            notes: row.string("notes"),
            createdAt: row.requiredString("created_at"),
            updatedAt: row.string("updated_at")
        )
    }

    func saveRace(_ race: RaceEvent, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        let updatedAt = race.updatedAt ?? Self.isoNow()
        if !markDirty, try keepsLocal(.race, id: race.id, over: updatedAt, in: db) { return }
        try db.run(
            """
            INSERT INTO races (id, name, date, distance, goal_time, finish_time, finish_run_id, notes, created_at, updated_at, dirty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name, date = excluded.date, distance = excluded.distance,
                goal_time = excluded.goal_time, finish_time = excluded.finish_time,
                finish_run_id = excluded.finish_run_id, notes = excluded.notes,
                updated_at = excluded.updated_at, dirty = excluded.dirty
            """,
            [
                .text(race.id), .text(race.name), .text(race.date), .text(race.distance),
                .optional(race.goalTime), .optional(race.finishTime), .optional(race.finishRunId),
                .optional(race.notes), .text(race.createdAt), .text(updatedAt), .bool(markDirty),
            ]
        )
        try clearTombstone(entityType: .race, entityId: race.id, in: db)
    }

    func deleteRace(id: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.run("DELETE FROM races WHERE id = ?", [.text(id)])
        if recordTombstone { try queueTombstone(entityType: .race, entityId: id, deletedAt: deletedAt, in: db) }
    }

    func listVdotEntries(limit: Int = 100) throws -> [VdotHistoryEntry] {
        let rows = try openIfNeeded().query(
            "SELECT * FROM vdot_entries ORDER BY recorded_at DESC, id DESC LIMIT ?",
            [.int(limit)]
        )
        return rows.map(rowToVdotEntry)
    }

    func vdotEntry(id: String) throws -> VdotHistoryEntry? {
        try openIfNeeded().queryOne("SELECT * FROM vdot_entries WHERE id = ?", [.text(id)]).map(rowToVdotEntry)
    }

    private func rowToVdotEntry(_ row: SQLRow) -> VdotHistoryEntry {
        VdotHistoryEntry(
            id: row.requiredString("id"),
            recordedAt: row.requiredString("recorded_at"),
            setBy: row.requiredString("set_by"),
            value: row.double("value"),
            source: row.string("source"),
            detail: row.string("detail"),
            effortDate: row.string("effort_date"),
            runId: row.string("run_id")
        )
    }

    func saveVdotEntry(_ entry: VdotHistoryEntry, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty, try keepsLocal(.vdotEntry, id: entry.id, over: entry.recordedAt, in: db) { return }
        try db.run(
            """
            INSERT INTO vdot_entries (id, recorded_at, set_by, value, source, detail, effort_date, run_id, dirty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO NOTHING
            """,
            [
                .text(entry.id), .text(entry.recordedAt), .text(entry.setBy),
                .optional(entry.value), .optional(entry.source), .optional(entry.detail),
                .optional(entry.effortDate), .optional(entry.runId), .bool(markDirty),
            ]
        )
    }

    func listRunShoes() throws -> [SyncRunShoeAssignment] {
        try openIfNeeded().query("SELECT run_id, shoe_id, assigned_at FROM run_shoes").map { row in
            SyncRunShoeAssignment(
                runId: row.requiredString("run_id"),
                shoeId: row.requiredString("shoe_id"),
                assignedAt: row.requiredString("assigned_at")
            )
        }
    }

    func runShoe(runId: String) throws -> SyncRunShoeAssignment? {
        try openIfNeeded().queryOne("SELECT run_id, shoe_id, assigned_at FROM run_shoes WHERE run_id = ?", [.text(runId)]).map { row in
            SyncRunShoeAssignment(
                runId: row.requiredString("run_id"),
                shoeId: row.requiredString("shoe_id"),
                assignedAt: row.requiredString("assigned_at")
            )
        }
    }

    func setRunShoe(runId: String, shoeId: String?, assignedAt: String = LocalDatabase.isoNow(), markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if let shoeId, !shoeId.isEmpty {
            if !markDirty, try keepsLocal(.runShoe, id: runId, over: assignedAt, in: db) { return }
            try db.run(
                """
                INSERT INTO run_shoes (run_id, shoe_id, assigned_at, dirty) VALUES (?, ?, ?, ?)
                ON CONFLICT(run_id) DO UPDATE SET shoe_id = excluded.shoe_id, assigned_at = excluded.assigned_at, dirty = excluded.dirty
                """,
                [.text(runId), .text(shoeId), .text(assignedAt), .bool(markDirty)]
            )
            try clearTombstone(entityType: .runShoe, entityId: runId, in: db)
        } else {
            try db.run("DELETE FROM run_shoes WHERE run_id = ?", [.text(runId)])
            if markDirty { try queueTombstone(entityType: .runShoe, entityId: runId, deletedAt: assignedAt, in: db) }
        }
    }

    func listRunNotes(runId: String? = nil) throws -> [RunNote] {
        let db = try openIfNeeded()
        let rows: [SQLRow] = if let runId {
            try db.query("SELECT * FROM run_notes WHERE run_id = ? ORDER BY created_at ASC, id ASC", [.text(runId)])
        } else {
            try db.query("SELECT * FROM run_notes ORDER BY created_at ASC, id ASC")
        }
        return rows.map(rowToRunNote)
    }

    func runNote(id: String) throws -> RunNote? {
        try openIfNeeded().queryOne("SELECT * FROM run_notes WHERE id = ?", [.text(id)]).map(rowToRunNote)
    }

    private func rowToRunNote(_ row: SQLRow) -> RunNote {
        RunNote(
            id: row.requiredString("id"),
            runId: row.requiredString("run_id"),
            content: row.requiredString("content"),
            source: row.requiredString("source"),
            sessionId: row.string("session_id"),
            createdAt: row.requiredString("created_at"),
            updatedAt: row.requiredString("updated_at")
        )
    }

    func saveRunNote(_ note: RunNote, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty, try keepsLocal(.runNote, id: note.id, over: note.updatedAt, in: db) { return }
        try db.run(
            """
            INSERT INTO run_notes (id, run_id, content, source, session_id, created_at, updated_at, dirty)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at, dirty = excluded.dirty
            """,
            [
                .text(note.id), .text(note.runId), .text(note.content), .text(note.source),
                .optional(note.sessionId), .text(note.createdAt), .text(note.updatedAt), .bool(markDirty),
            ]
        )
        try clearTombstone(entityType: .runNote, entityId: note.id, in: db)
    }

    func deleteRunNote(id: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.run("DELETE FROM run_notes WHERE id = ?", [.text(id)])
        if recordTombstone { try queueTombstone(entityType: .runNote, entityId: id, deletedAt: deletedAt, in: db) }
    }

    func listRunCorrections() throws -> [SyncRunCorrection] {
        let rows = try openIfNeeded().query("SELECT correction_json FROM run_corrections ORDER BY updated_at DESC")
        return rows.compactMap { row in
            row.requiredString("correction_json").data(using: .utf8).flatMap { try? decoder.decode(SyncRunCorrection.self, from: $0) }
        }
    }

    func runCorrection(runId: String) throws -> SyncRunCorrection? {
        guard let json = try openIfNeeded().queryOne(
            "SELECT correction_json FROM run_corrections WHERE run_id = ?", [.text(runId)]
        )?.string("correction_json"),
              let data = json.data(using: .utf8) else { return nil }
        return try? decoder.decode(SyncRunCorrection.self, from: data)
    }

    func saveRunCorrection(_ correction: SyncRunCorrection, markDirty: Bool = true) throws {
        let db = try openIfNeeded()
        if !markDirty, try keepsLocal(.runCorrection, id: correction.runId, over: correction.updatedAt, in: db) { return }
        let json = try encodeJSON(correction)
        try db.run(
            """
            INSERT INTO run_corrections (run_id, correction_json, updated_at, dirty)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(run_id) DO UPDATE SET correction_json = excluded.correction_json, updated_at = excluded.updated_at, dirty = excluded.dirty
            """,
            [.text(correction.runId), .text(json), .text(correction.updatedAt), .bool(markDirty)]
        )
        try clearTombstone(entityType: .runCorrection, entityId: correction.runId, in: db)
    }

    func deleteRunCorrection(runId: String, deletedAt: String = LocalDatabase.isoNow(), recordTombstone: Bool = true) throws {
        let db = try openIfNeeded()
        try db.run("DELETE FROM run_corrections WHERE run_id = ?", [.text(runId)])
        if recordTombstone { try queueTombstone(entityType: .runCorrection, entityId: runId, deletedAt: deletedAt, in: db) }
    }

    // MARK: - Tier 2: Activities, Series & Normalized Daily Metrics (health_cache.db)

    func upsertActivityRun(_ run: SyncedRun, summary: HealthWorkoutUpload? = nil, localDate: String, markDirty: Bool = false) throws {
        let db = try openIfNeeded()
        try clearTombstone(entityType: .activityRun, entityId: "\(run.source):\(run.id)", in: db)
        let nowIso = Self.isoNow()
        let runJSON = try encodeJSON(run)
        // Strip raw 1 Hz series from summary_json so `activities` rows stay tiny (~500 bytes).
        var lightSummary = summary ?? HealthWorkoutUpload(
            id: run.id,
            activityType: run.health?.activityType ?? "running",
            isIndoor: run.isIndoor,
            startDate: run.startDate,
            endDate: run.startDate,
            timeZone: nil,
            durationSeconds: run.movingTimeSeconds,
            distanceMeters: run.distanceMeters,
            activeEnergyKcal: run.health?.activeEnergyKcal,
            elevationAscendedMeters: run.totalElevationGainMeters,
            effortScore: run.health?.effortScore,
            estimatedEffortScore: run.health?.estimatedEffortScore,
            adHocWorkout: run.adHocWorkout
        )
        lightSummary.series = nil
        let summaryJSON = try encodeJSON(lightSummary)
        try db.run(
            """
            INSERT INTO health.activities (
                id, source, activity_type, is_run, is_indoor, start_date, end_date, local_date,
                duration_seconds, distance_meters, run_json, workout_summary_json, updated_at, dirty
            ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                source = excluded.source,
                activity_type = excluded.activity_type,
                is_run = 1,
                is_indoor = excluded.is_indoor,
                start_date = excluded.start_date,
                end_date = excluded.end_date,
                local_date = excluded.local_date,
                duration_seconds = excluded.duration_seconds,
                distance_meters = excluded.distance_meters,
                run_json = excluded.run_json,
                workout_summary_json = excluded.workout_summary_json,
                updated_at = excluded.updated_at,
                dirty = excluded.dirty
            """,
            [
                .text(run.id), .text(run.source), .text(lightSummary.activityType),
                .bool(run.isIndoor == true), .text(run.startDate), .text(lightSummary.endDate),
                .text(localDate), .double(run.movingTimeSeconds), .double(run.distanceMeters),
                .text(runJSON), .text(summaryJSON), .text(nowIso), .bool(markDirty),
            ]
        )
    }

    func upsertOtherActivity(_ workout: HealthWorkoutUpload, source: String, localDate: String, markDirty: Bool = false) throws {
        let db = try openIfNeeded()
        try clearTombstone(entityType: .activityOther, entityId: "\(source):\(workout.id)", in: db)
        var light = workout
        light.series = nil
        let summaryJSON = try encodeJSON(light)
        try db.run(
            """
            INSERT INTO health.activities (
                id, source, activity_type, is_run, is_indoor, start_date, end_date, local_date,
                duration_seconds, distance_meters, run_json, workout_summary_json, updated_at, dirty
            ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                source = excluded.source,
                activity_type = excluded.activity_type,
                is_run = 0,
                is_indoor = excluded.is_indoor,
                start_date = excluded.start_date,
                end_date = excluded.end_date,
                local_date = excluded.local_date,
                duration_seconds = excluded.duration_seconds,
                distance_meters = excluded.distance_meters,
                run_json = NULL,
                workout_summary_json = excluded.workout_summary_json,
                updated_at = excluded.updated_at,
                dirty = excluded.dirty
            """,
            [
                .text(workout.id), .text(source), .text(workout.activityType),
                .bool(workout.isIndoor == true), .text(workout.startDate), .text(workout.endDate),
                .text(localDate), .double(workout.durationSeconds), .optional(workout.distanceMeters),
                .text(summaryJSON), .text(Self.isoNow()), .bool(markDirty),
            ]
        )
    }

    func saveActivitySeries(activityId: String, series: HealthWorkoutUpload.Series) throws {
        let json = try encodeJSON(series)
        try openIfNeeded().run(
            """
            INSERT INTO health.activity_series (activity_id, series_json, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(activity_id) DO UPDATE SET series_json = excluded.series_json, updated_at = excluded.updated_at
            """,
            [.text(activityId), .text(json), .text(Self.isoNow())]
        )
    }

    func loadActivitySeries(activityId: String) throws -> HealthWorkoutUpload.Series? {
        guard let json = try openIfNeeded().queryOne(
            "SELECT series_json FROM health.activity_series WHERE activity_id = ?",
            [.text(activityId)]
        )?.string("series_json"),
              let data = json.data(using: .utf8)
        else { return nil }
        return try? decoder.decode(HealthWorkoutUpload.Series.self, from: data)
    }

    /// With `recordTombstones`, they're also deleted from iCloud.
    func deleteActivities(ids: [String], source: String? = nil, recordTombstones: Bool = false) throws {
        guard !ids.isEmpty else { return }
        let db = try openIfNeeded()
        let now = Self.isoNow()
        try db.transaction {
            for id in ids {
                if recordTombstones, let row = try db.queryOne("SELECT source, is_run FROM health.activities WHERE id = ?", [.text(id)]) {
                    try queueTombstone(
                        entityType: row.bool("is_run") ? .activityRun : .activityOther,
                        entityId: "\(row.requiredString("source")):\(id)", deletedAt: now, in: db
                    )
                }
                if let source {
                    try db.run("DELETE FROM health.activities WHERE id = ? AND source = ?", [.text(id), .text(source)])
                } else {
                    try db.run("DELETE FROM health.activities WHERE id = ?", [.text(id)])
                }
                try db.run("DELETE FROM health.activity_series WHERE activity_id = ?", [.text(id)])
                try db.run("DELETE FROM health.workout_matches WHERE activity_id = ?", [.text(id)])
            }
        }
    }

    func listRawActivityRuns(source: String? = nil, limit: Int? = nil) throws -> [SyncedRun] {
        let db = try openIfNeeded()
        var sql = "SELECT run_json FROM health.activities WHERE is_run = 1 AND run_json IS NOT NULL"
        var params: [SQLValue] = []
        if let source {
            sql += " AND source = ?"
            params.append(.text(source))
        }
        sql += " ORDER BY start_date DESC"
        if let limit, limit > 0 {
            sql += " LIMIT ?"
            params.append(.int(limit))
        }
        return try db.query(sql, params).compactMap { row in
            row.requiredString("run_json").data(using: .utf8).flatMap { try? decoder.decode(SyncedRun.self, from: $0) }
        }
    }

    func rawActivityRun(id: String) throws -> SyncedRun? {
        guard let json = try openIfNeeded().queryOne(
            "SELECT run_json FROM health.activities WHERE id = ? AND is_run = 1 AND run_json IS NOT NULL",
            [.text(id)]
        )?.string("run_json"),
              let data = json.data(using: .utf8) else { return nil }
        return try? decoder.decode(SyncedRun.self, from: data)
    }

    func listOtherActivitySummaries(source: String? = nil) throws -> [HealthWorkoutUpload] {
        let db = try openIfNeeded()
        var sql = "SELECT workout_summary_json FROM health.activities WHERE is_run = 0"
        var params: [SQLValue] = []
        if let source {
            sql += " AND source = ?"
            params.append(.text(source))
        }
        sql += " ORDER BY start_date DESC"
        return try db.query(sql, params).compactMap { row in
            row.requiredString("workout_summary_json").data(using: .utf8).flatMap {
                try? decoder.decode(HealthWorkoutUpload.self, from: $0)
            }
        }
    }

    func loadActivitySummary(id: String) throws -> HealthWorkoutUpload? {
        guard let json = try openIfNeeded().queryOne(
            "SELECT workout_summary_json FROM health.activities WHERE id = ?",
            [.text(id)]
        )?.string("workout_summary_json"),
              let data = json.data(using: .utf8)
        else { return nil }
        return try? decoder.decode(HealthWorkoutUpload.self, from: data)
    }

    /// The highest heart rate held for 15 seconds since a day, as `estimateHeartRateProfile` on the server finds it.
    func observedMaxHeartRate(since day: String) throws -> Double? {
        let rows = try openIfNeeded().query(
            """
            SELECT * FROM (
                SELECT id, COALESCE(json_extract(workout_summary_json, '$.stats.heartRate.max'), json_extract(run_json, '$.maxHeartrate')) AS peak
                FROM health.activities WHERE start_date >= ?
            ) WHERE peak IS NOT NULL ORDER BY peak DESC
            """,
            [.text(day)]
        )
        var best: Double?
        for row in rows {
            guard let peak = row.double("peak") else { continue }
            // An average can't be above the peak, so the rest are lower.
            if let best, best >= peak { break }
            let sustained = try loadActivitySeries(activityId: row.requiredString("id")).flatMap {
                LocalHealthAnalytics.sustainedMaxHeartRate($0.heartRate)
            }
            let value = sustained ?? peak
            if (100...225).contains(value) { best = max(best ?? 0, value) }
        }
        return best
    }

    /// Every run whose recording is here, as Health sent it, one at a time.
    func recordedRunIDs() throws -> [String] {
        try openIfNeeded().query(
            "SELECT id FROM health.activities WHERE is_run = 1 AND id IN (SELECT activity_id FROM health.activity_series)"
        ).map { $0.requiredString("id") }
    }

    /// The recording with its series.
    func loadRecording(id: String) throws -> HealthWorkoutUpload? {
        guard var workout = try loadActivitySummary(id: id) else { return nil }
        workout.series = try loadActivitySeries(activityId: id)
        return workout
    }

    func upsertDailyMetrics(_ days: [HealthDailyUpload], source: String, markDirty: Bool = false) throws {
        guard !days.isEmpty else { return }
        let db = try openIfNeeded()
        let nowIso = Self.isoNow()
        try db.transaction {
            for day in days {
                try clearTombstone(entityType: .dailyMetrics, entityId: "\(source):\(day.date)", in: db)
                let json = try encodeJSON(day)
                try db.run(
                    """
                    INSERT INTO health.daily_metrics (
                        date, source, resting_hr, hrv_sdnn_ms, vo2_max, respiratory_rate, wrist_temp_c,
                        steps, active_kcal, body_mass_kg, sleep_asleep_min, sleep_deep_min,
                        sleep_rem_min, sleep_core_min, sleep_awake_min, metrics_json, updated_at, dirty
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(date, source) DO UPDATE SET
                        resting_hr = excluded.resting_hr,
                        hrv_sdnn_ms = excluded.hrv_sdnn_ms,
                        vo2_max = excluded.vo2_max,
                        respiratory_rate = excluded.respiratory_rate,
                        wrist_temp_c = excluded.wrist_temp_c,
                        steps = excluded.steps,
                        active_kcal = excluded.active_kcal,
                        body_mass_kg = excluded.body_mass_kg,
                        sleep_asleep_min = excluded.sleep_asleep_min,
                        sleep_deep_min = excluded.sleep_deep_min,
                        sleep_rem_min = excluded.sleep_rem_min,
                        sleep_core_min = excluded.sleep_core_min,
                        sleep_awake_min = excluded.sleep_awake_min,
                        metrics_json = excluded.metrics_json,
                        updated_at = excluded.updated_at,
                        dirty = excluded.dirty
                    """,
                    [
                        .text(day.date), .text(source),
                        .optional(day.restingHeartRate), .optional(day.hrvSdnnMs), .optional(day.vo2Max),
                        .optional(day.respiratoryRate), .optional(day.wristTemperatureC),
                        .optional(day.steps), .optional(day.activeEnergyKcal), .optional(day.bodyMassKg),
                        .optional(day.sleep?.asleepMinutes), .optional(day.sleep?.deepMinutes),
                        .optional(day.sleep?.remMinutes), .optional(day.sleep?.coreMinutes), .optional(day.sleep?.awakeMinutes),
                        .text(json), .text(nowIso), .bool(markDirty),
                    ]
                )
            }
        }
    }

    func listDailyMetrics(source: String = "apple_health", startDate: String? = nil) throws -> [HealthDailyUpload] {
        let db = try openIfNeeded()
        var sql = "SELECT metrics_json FROM health.daily_metrics WHERE source = ?"
        var params: [SQLValue] = [.text(source)]
        if let startDate {
            sql += " AND date >= ?"
            params.append(.text(startDate))
        }
        sql += " ORDER BY date ASC"
        return try db.query(sql, params).compactMap { row in
            row.requiredString("metrics_json").data(using: .utf8).flatMap { try? decoder.decode(HealthDailyUpload.self, from: $0) }
        }
    }

    func healthCounts(source: String = "apple_health") throws -> (workouts: Int, runs: Int, days: Int, earliest: String?, latestWorkout: String?, latestDay: String?) {
        let db = try openIfNeeded()
        let w = try db.queryOne(
            "SELECT COUNT(*) AS total, COALESCE(SUM(is_run), 0) AS runs, MIN(local_date) AS earliest, MAX(local_date) AS latest FROM health.activities WHERE source = ?",
            [.text(source)]
        )
        let d = try db.queryOne(
            "SELECT COUNT(*) AS total, MAX(date) AS latest FROM health.daily_metrics WHERE source = ?",
            [.text(source)]
        )
        return (
            workouts: w?.int("total") ?? 0,
            runs: w?.int("runs") ?? 0,
            days: d?.int("total") ?? 0,
            earliest: w?.string("earliest"),
            latestWorkout: w?.string("latest"),
            latestDay: d?.string("latest")
        )
    }

    /// Also from iCloud.
    func deleteHealthData(source: String = "apple_health") throws {
        let db = try openIfNeeded()
        try db.transaction {
            try queueHealthTombstones(source: source, deletedAt: Self.isoNow(), in: db)
            try db.run("DELETE FROM health.activity_series WHERE activity_id IN (SELECT id FROM health.activities WHERE source = ?)", [.text(source)])
            try db.run("DELETE FROM health.activities WHERE source = ?", [.text(source)])
            try db.run("DELETE FROM health.daily_metrics WHERE source = ?", [.text(source)])
            try db.run("DELETE FROM health.workout_matches")
        }
    }

    // MARK: - Derived Workout Matches

    func replaceWorkoutMatches(_ matches: [(plannedId: String, activityId: String, kind: String, matchedJSON: String)]) throws {
        let db = try openIfNeeded()
        let nowIso = Self.isoNow()
        try db.transaction {
            try db.run("DELETE FROM health.workout_matches")
            for item in matches {
                try db.run(
                    """
                    INSERT OR REPLACE INTO health.workout_matches (planned_workout_id, activity_id, match_kind, matched_json, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    [.text(item.plannedId), .text(item.activityId), .text(item.kind), .text(item.matchedJSON), .text(nowIso)]
                )
            }
        }
    }

    func loadWorkoutMatches() throws -> (runs: [String: [MatchedSyncedRun]], strength: [String: MatchedHealthStrength]) {
        let rows = try openIfNeeded().query("SELECT planned_workout_id, match_kind, matched_json FROM health.workout_matches")
        var runsByWorkout: [String: [MatchedSyncedRun]] = [:]
        var strengthByWorkout: [String: MatchedHealthStrength] = [:]
        for row in rows {
            let pid = row.requiredString("planned_workout_id")
            let kind = row.requiredString("match_kind")
            guard let data = row.requiredString("matched_json").data(using: .utf8) else { continue }
            if kind == "run", let m = try? decoder.decode(MatchedSyncedRun.self, from: data) {
                runsByWorkout[pid, default: []].append(m)
            } else if kind == "strength", let s = try? decoder.decode(MatchedHealthStrength.self, from: data) {
                strengthByWorkout[pid] = s
            }
        }
        for key in runsByWorkout.keys {
            runsByWorkout[key]?.sort { $0.startDate < $1.startDate }
        }
        return (runsByWorkout, strengthByWorkout)
    }

    // MARK: - Tier 3: Cached Coach Artifacts

    func listWeeklyReviews(dataSource: String? = nil) throws -> [SyncWeeklyReview] {
        let db = try openIfNeeded()
        let rows: [SQLRow] = if let dataSource {
            if dataSource == "demo" {
                try db.query("SELECT review_json FROM weekly_reviews WHERE data_source = 'demo' ORDER BY created_at DESC")
            } else {
                try db.query("SELECT review_json FROM weekly_reviews WHERE data_source != 'demo' ORDER BY created_at DESC")
            }
        } else {
            try db.query("SELECT review_json FROM weekly_reviews ORDER BY created_at DESC")
        }
        return rows.compactMap { row in
            row.requiredString("review_json").data(using: .utf8).flatMap { try? decoder.decode(SyncWeeklyReview.self, from: $0) }
        }
    }

    func saveWeeklyReview(_ review: SyncWeeklyReview) throws {
        let json = try encodeJSON(review)
        try openIfNeeded().run(
            """
            INSERT INTO weekly_reviews (id, data_source, week_start_date, plan_start_date, plan_end_date, created_at, unread, review_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                data_source = excluded.data_source,
                week_start_date = excluded.week_start_date,
                plan_start_date = excluded.plan_start_date,
                plan_end_date = excluded.plan_end_date,
                unread = excluded.unread,
                review_json = excluded.review_json
            """,
            [
                .text(review.id), .text(review.dataSource), .text(review.weekStartDate),
                .text(review.planStartDate), .text(review.planEndDate), .text(review.createdAt),
                .bool(review.unread), .text(json),
            ]
        )
    }

    func clearWeeklyTargets(reviewIDs: Set<String>) throws {
        for var review in try listWeeklyReviews() where reviewIDs.contains(review.id) {
            (review.nextWeekTargetMinutes, review.nextWeekTargetDistanceKm) = (nil, nil)
            try saveWeeklyReview(review)
        }
    }

    func deleteWeeklyReview(id: String) throws {
        try openIfNeeded().run("DELETE FROM weekly_reviews WHERE id = ?", [.text(id)])
    }

    func listAssessments() throws -> [SyncAssessmentRecord] {
        let rows = try openIfNeeded().query("SELECT assessment_json FROM assessments ORDER BY created_at DESC")
        return rows.compactMap { row in
            row.requiredString("assessment_json").data(using: .utf8).flatMap { try? decoder.decode(SyncAssessmentRecord.self, from: $0) }
        }
    }

    func saveAssessment(_ item: SyncAssessmentRecord) throws {
        let json = try encodeJSON(item)
        try openIfNeeded().run(
            """
            INSERT INTO assessments (id, data_source, created_at, unread, assessment_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET unread = excluded.unread, assessment_json = excluded.assessment_json
            """,
            [.text(item.id), .text(item.dataSource ?? "apple_health"), .text(item.createdAt), .bool(item.unread == true), .text(json)]
        )
    }

    func deleteAssessment(id: String) throws {
        try openIfNeeded().run("DELETE FROM assessments WHERE id = ?", [.text(id)])
    }

    func listRoadmaps() throws -> [MacrocycleRoadmap] {
        let rows = try openIfNeeded().query("SELECT roadmap_json FROM roadmaps ORDER BY end_date DESC, created_at DESC")
        return rows.compactMap { row in
            row.requiredString("roadmap_json").data(using: .utf8).flatMap { try? decoder.decode(MacrocycleRoadmap.self, from: $0) }
        }
    }

    func saveRoadmap(_ item: MacrocycleRoadmap) throws {
        let json = try encodeJSON(item)
        try openIfNeeded().run(
            """
            INSERT INTO roadmaps (id, data_source, end_date, created_at, roadmap_json)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET end_date = excluded.end_date, roadmap_json = excluded.roadmap_json
            """,
            [.text(item.id), .text(item.dataSource ?? "apple_health"), .text(item.endDate), .text(item.createdAt), .text(json)]
        )
    }

    func deleteRoadmap(id: String) throws {
        try openIfNeeded().run("DELETE FROM roadmaps WHERE id = ?", [.text(id)])
    }

    func listCoachMemories() throws -> [CoachMemory] {
        let rows = try openIfNeeded().query("SELECT memory_json FROM coach_memories ORDER BY updated_at DESC")
        return rows.compactMap { row in
            row.requiredString("memory_json").data(using: .utf8).flatMap { try? decoder.decode(CoachMemory.self, from: $0) }
        }
    }

    func saveCoachMemory(_ item: CoachMemory) throws {
        let json = try encodeJSON(item)
        try openIfNeeded().run(
            """
            INSERT INTO coach_memories (id, retired_at, updated_at, memory_json)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET retired_at = excluded.retired_at, updated_at = excluded.updated_at, memory_json = excluded.memory_json
            """,
            [.text(item.id), .optional(item.retiredAt), .text(item.updatedAt), .text(json)]
        )
    }

    func deleteCoachMemory(id: String) throws {
        try openIfNeeded().run("DELETE FROM coach_memories WHERE id = ?", [.text(id)])
    }

    func listCoachChatSessions() throws -> [CoachChatSession] {
        let rows = try openIfNeeded().query("SELECT session_json FROM coach_chat_sessions ORDER BY updated_at DESC")
        return rows.compactMap { row in
            row.requiredString("session_json").data(using: .utf8).flatMap { try? decoder.decode(CoachChatSession.self, from: $0) }
        }
    }

    func saveCoachChatSession(_ item: CoachChatSession) throws {
        let json = try encodeJSON(item)
        try openIfNeeded().run(
            """
            INSERT INTO coach_chat_sessions (id, updated_at, unread, session_json)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at, unread = excluded.unread, session_json = excluded.session_json
            """,
            [.text(item.id), .text(item.updatedAt), .bool(item.unread == true), .text(json)]
        )
    }

    func deleteCoachChatSession(id: String) throws {
        let db = try openIfNeeded()
        try db.transaction {
            try db.run("DELETE FROM coach_chat_messages WHERE session_id = ?", [.text(id)])
            try db.run("DELETE FROM coach_chat_sessions WHERE id = ?", [.text(id)])
        }
    }

    func listCoachChatMessages(sessionId: String) throws -> [CoachChatMessage] {
        let rows = try openIfNeeded().query(
            "SELECT message_json FROM coach_chat_messages WHERE session_id = ? ORDER BY created_at ASC",
            [.text(sessionId)]
        )
        return rows.compactMap { row in
            row.requiredString("message_json").data(using: .utf8).flatMap { try? decoder.decode(CoachChatMessage.self, from: $0) }
        }
    }

    func saveCoachChatMessage(_ item: CoachChatMessage) throws {
        let json = try encodeJSON(item)
        try openIfNeeded().run(
            """
            INSERT INTO coach_chat_messages (id, session_id, created_at, message_json)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET message_json = excluded.message_json
            """,
            [.text(item.id), .text(item.sessionId ?? ""), .text(item.createdAt), .text(json)]
        )
    }

    func deleteCoachChatMessage(id: String) throws {
        try openIfNeeded().run("DELETE FROM coach_chat_messages WHERE id = ?", [.text(id)])
    }

    // MARK: - Sync Outbox (Collect Dirty Tier 1 + Tier 2 Changes & Apply Remote Deltas)

    func collectDirtyMutations(includeAllAsInitialSync: Bool = false) throws -> SyncMutationBatch {
        let db = try openIfNeeded()
        let filter = includeAllAsInitialSync ? "" : "WHERE dirty = 1"

        let planned = try db.query("SELECT * FROM planned_workouts \(filter)").compactMap(decodePlannedWorkoutRow)
        let saved = try db.query("SELECT * FROM saved_workouts \(filter)").compactMap { row -> SavedWorkout? in
            guard let data = row.requiredString("workout_json").data(using: .utf8),
                  let w = try? decoder.decode(WorkoutTemplate.self, from: data) else { return nil }
            return SavedWorkout(
                id: row.requiredString("id"),
                workout: w,
                createdAt: row.requiredString("created_at"),
                updatedAt: row.requiredString("updated_at"),
                lastUsedAt: row.string("last_used_at")
            )
        }
        let shoes = try db.query("SELECT * FROM shoes \(filter)").map(rowToShoeRecord)
        let courses = try db.query("SELECT course_json FROM courses \(filter)").compactMap { row in
            row.requiredString("course_json").data(using: .utf8).flatMap { try? decoder.decode(MeasuredCourse.self, from: $0) }
        }
        let races = try db.query("SELECT * FROM races \(filter)").map { row in
            RaceEvent(
                id: row.requiredString("id"),
                name: row.requiredString("name"),
                date: row.requiredString("date"),
                distance: row.requiredString("distance"),
                goalTime: row.string("goal_time"),
                finishTime: row.string("finish_time"),
                finishRunId: row.string("finish_run_id"),
                notes: row.string("notes"),
                createdAt: row.requiredString("created_at"),
                updatedAt: row.string("updated_at")
            )
        }
        let vdot = try db.query("SELECT * FROM vdot_entries \(filter)").map { row in
            VdotHistoryEntry(
                id: row.requiredString("id"),
                recordedAt: row.requiredString("recorded_at"),
                setBy: row.requiredString("set_by"),
                value: row.double("value"),
                source: row.string("source"),
                detail: row.string("detail"),
                effortDate: row.string("effort_date"),
                runId: row.string("run_id")
            )
        }
        let runShoes = try db.query("SELECT run_id, shoe_id, assigned_at FROM run_shoes \(filter)").map { row in
            SyncRunShoeAssignment(
                runId: row.requiredString("run_id"),
                shoeId: row.requiredString("shoe_id"),
                assignedAt: row.requiredString("assigned_at")
            )
        }
        let runNotes = try db.query("SELECT * FROM run_notes \(filter)").map { row in
            RunNote(
                id: row.requiredString("id"),
                runId: row.requiredString("run_id"),
                content: row.requiredString("content"),
                source: row.requiredString("source"),
                sessionId: row.string("session_id"),
                createdAt: row.requiredString("created_at"),
                updatedAt: row.requiredString("updated_at")
            )
        }
        let runCorrections = try db.query("SELECT correction_json FROM run_corrections \(filter)").compactMap { row in
            row.requiredString("correction_json").data(using: .utf8).flatMap { try? decoder.decode(SyncRunCorrection.self, from: $0) }
        }
        let tombstones = try db.query("SELECT entity_type, entity_id, deleted_at FROM pending_tombstones").compactMap { row -> SyncTombstone? in
            guard let type = SyncEntityType(rawValue: row.requiredString("entity_type")) else { return nil }
            return SyncTombstone(entityType: type, entityId: row.requiredString("entity_id"), deletedAt: row.requiredString("deleted_at"))
        }

        let dirtySettingRows = try db.query("SELECT key, value_json, updated_at FROM athlete_settings \(filter)")
        var settings = SyncedSettingsPayload()
        for row in dirtySettingRows {
            let key = row.requiredString("key")
            let updatedAt = row.requiredString("updated_at")
            guard let data = row.requiredString("value_json").data(using: .utf8) else { continue }
            switch key {
            case "athlete":
                if let v = try? decoder.decode(AthleteProfile.self, from: data) { settings.athlete = .init(value: v, updatedAt: updatedAt) }
            case "schedule":
                if let v = try? decoder.decode(ScheduleConfig.self, from: data) { settings.schedule = .init(value: v, updatedAt: updatedAt) }
            case "defaultWorkoutTimes":
                if let v = try? decoder.decode([String: String].self, from: data) { settings.defaultWorkoutTimes = .init(value: v, updatedAt: updatedAt) }
            case "notifications":
                if let v = try? decoder.decode(PushNotificationConfig.self, from: data) { settings.notifications = .init(value: v, updatedAt: updatedAt) }
            case "themeColor":
                if let v = try? decoder.decode(ThemeColorID.self, from: data) { settings.themeColor = .init(value: v, updatedAt: updatedAt) }
            case "themeMode":
                if let v = try? decoder.decode(String.self, from: data) { settings.themeMode = .init(value: v, updatedAt: updatedAt) }
            case "heartRateZones":
                if let v = try? decoder.decode([Int].self, from: data) { settings.heartRateZones = .init(value: v, updatedAt: updatedAt) }
            default: break
            }
        }

        return SyncMutationBatch(
            plannedWorkouts: planned.isEmpty ? nil : planned,
            savedWorkouts: saved.isEmpty ? nil : saved,
            shoes: shoes.isEmpty ? nil : shoes,
            courses: courses.isEmpty ? nil : courses,
            races: races.isEmpty ? nil : races,
            vdotEntries: vdot.isEmpty ? nil : vdot,
            runShoes: runShoes.isEmpty ? nil : runShoes,
            runNotes: runNotes.isEmpty ? nil : runNotes,
            runCorrections: runCorrections.isEmpty ? nil : runCorrections,
            settings: settings.isEmpty ? nil : settings,
            tombstones: tombstones.isEmpty ? nil : tombstones
        )
    }

    /// One activity or day as iCloud keeps it, with when it was written here.
    func telemetryRun(id: String) throws -> (run: SyncedRun, updatedAt: String)? {
        guard let row = try openIfNeeded().queryOne("SELECT run_json, updated_at FROM health.activities WHERE id = ? AND is_run = 1", [.text(id)]),
              let run = row.string("run_json").flatMap({ try? decoder.decode(SyncedRun.self, from: Data($0.utf8)) }) else { return nil }
        return (run, row.requiredString("updated_at"))
    }

    func telemetryOther(id: String) throws -> SyncOtherActivityRecord? {
        guard let row = try openIfNeeded().queryOne(
            "SELECT source, workout_summary_json, updated_at FROM health.activities WHERE id = ? AND is_run = 0", [.text(id)]
        ), let workout = try? decoder.decode(HealthWorkoutUpload.self, from: Data(row.requiredString("workout_summary_json").utf8)) else { return nil }
        return SyncOtherActivityRecord(source: row.requiredString("source"), workout: workout, updatedAt: row.requiredString("updated_at"))
    }

    func telemetryDay(source: String, date: String) throws -> SyncDailyMetricsRecord? {
        guard let row = try openIfNeeded().queryOne(
            "SELECT metrics_json, updated_at FROM health.daily_metrics WHERE source = ? AND date = ?", [.text(source), .text(date)]
        ), let day = try? decoder.decode(HealthDailyUpload.self, from: Data(row.requiredString("metrics_json").utf8)) else { return nil }
        return SyncDailyMetricsRecord(source: source, metrics: day, updatedAt: row.requiredString("updated_at"))
    }

    /// Collects dirty lightweight Tier 2 telemetry summaries for CloudKit `TelemetryZone` push.
    func collectDirtyTelemetry(includeAll: Bool = false) throws -> (
        runs: [SyncedRun],
        others: [SyncOtherActivityRecord],
        daily: [SyncDailyMetricsRecord]
    ) {
        let db = try openIfNeeded()
        let filter = includeAll ? "" : "AND dirty = 1"
        let runRows = try db.query("SELECT run_json FROM health.activities WHERE is_run = 1 AND run_json IS NOT NULL \(filter)")
        let runs = runRows.compactMap { row in
            row.requiredString("run_json").data(using: .utf8).flatMap { try? decoder.decode(SyncedRun.self, from: $0) }
        }
        let otherRows = try db.query("SELECT source, workout_summary_json, updated_at FROM health.activities WHERE is_run = 0 \(filter)")
        let others = otherRows.compactMap { row -> SyncOtherActivityRecord? in
            guard let data = row.requiredString("workout_summary_json").data(using: .utf8),
                  let w = try? decoder.decode(HealthWorkoutUpload.self, from: data) else { return nil }
            return SyncOtherActivityRecord(source: row.requiredString("source"), workout: w, updatedAt: row.requiredString("updated_at"))
        }
        let dayFilter = includeAll ? "" : "WHERE dirty = 1"
        let dayRows = try db.query("SELECT source, metrics_json, updated_at FROM health.daily_metrics \(dayFilter)")
        let daily = dayRows.compactMap { row -> SyncDailyMetricsRecord? in
            guard let data = row.requiredString("metrics_json").data(using: .utf8),
                  let m = try? decoder.decode(HealthDailyUpload.self, from: data) else { return nil }
            return SyncDailyMetricsRecord(source: row.requiredString("source"), metrics: m, updatedAt: row.requiredString("updated_at"))
        }
        return (runs, others, daily)
    }

    /// iCloud has this version of an activity or day. One written since still has to go.
    func markTelemetrySent(_ type: SyncEntityType, id: String, updatedAt: String) throws {
        let db = try openIfNeeded()
        if type == .dailyMetrics {
            let parts = id.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return }
            try db.run(
                "UPDATE health.daily_metrics SET dirty = 0 WHERE source = ? AND date = ? AND updated_at = ?",
                [.text(parts[0]), .text(parts[1]), .text(updatedAt)]
            )
        } else {
            try db.run("UPDATE health.activities SET dirty = 0 WHERE id = ? AND updated_at = ?", [.text(id), .text(updatedAt)])
        }
    }

    /// The other side has these versions. What the athlete changed while they were on their way still has to go.
    func markSent(_ batch: SyncMutationBatch) throws {
        let db = try openIfNeeded()
        func clean(_ table: String, _ key: String, _ id: String, _ column: String, _ version: String) throws {
            try db.run("UPDATE \(table) SET dirty = 0 WHERE \(key) = ? AND \(column) = ?", [.text(id), .text(version)])
        }
        try db.transaction {
            for item in batch.plannedWorkouts ?? [] { try clean("planned_workouts", "id", item.id, "updated_at", item.updatedAt) }
            for item in batch.savedWorkouts ?? [] {
                try db.run(
                    "UPDATE saved_workouts SET dirty = 0 WHERE id = ? AND updated_at = ? AND last_used_at IS ?",
                    [.text(item.id), .text(item.updatedAt), .optional(item.lastUsedAt)]
                )
            }
            for item in batch.shoes ?? [] { try clean("shoes", "id", item.id, "updated_at", item.updatedAt) }
            for item in batch.courses ?? [] { try clean("courses", "id", item.id, "updated_at", item.updatedAt) }
            for item in batch.races ?? [] { try clean("races", "id", item.id, "updated_at", item.updatedAt ?? item.createdAt) }
            for item in batch.vdotEntries ?? [] { try clean("vdot_entries", "id", item.id, "recorded_at", item.recordedAt) }
            for item in batch.runShoes ?? [] { try clean("run_shoes", "run_id", item.runId, "assigned_at", item.assignedAt) }
            for item in batch.runNotes ?? [] { try clean("run_notes", "id", item.id, "updated_at", item.updatedAt) }
            for item in batch.runCorrections ?? [] { try clean("run_corrections", "run_id", item.runId, "updated_at", item.updatedAt) }
            for (key, version) in batch.settings?.versions ?? [] { try clean("athlete_settings", "key", key, "updated_at", version) }
            for item in batch.tombstones ?? [] {
                try db.run(
                    "DELETE FROM pending_tombstones WHERE entity_type = ? AND entity_id = ? AND deleted_at = ?",
                    [.text(item.entityType.rawValue), .text(item.entityId), .text(item.deletedAt)]
                )
            }
        }
    }

    /// iCloud no longer has it.
    func markDeletionSent(_ type: SyncEntityType, id: String) throws {
        let db = try openIfNeeded()
        try clearTombstone(entityType: type, entityId: id, in: db)
        if type == .activityRun || type == .activityOther {
            // iCloud knows them without the source.
            try db.run(
                "DELETE FROM pending_tombstones WHERE entity_type = ? AND substr(entity_id, instr(entity_id, ':') + 1) = ?",
                [.text(type.rawValue), .text(id)]
            )
        }
    }

    /// Marks every Tier 1 row dirty so a freshly switched transport (e.g. CloudKit -> Server or vice versa) reconciles cleanly.
    func markAllTier1Dirty() throws {
        let db = try openIfNeeded()
        try db.transaction {
            for table in [
                "planned_workouts", "saved_workouts", "shoes", "courses", "races",
                "vdot_entries", "run_shoes", "run_notes", "run_corrections", "athlete_settings",
            ] {
                try db.run("UPDATE \(table) SET dirty = 1")
            }
        }
    }

    /// Atomically applies a pulled remote sync batch (from either Server `/api/sync` or CloudKit).
    ///
    /// A deletion leaves what was edited here after it, or would be sent after it. `resetFirst` drops what the server
    /// gave before, and `isNewServer` what the coach on another one wrote.
    func applyRemoteSync(
        upserts: SyncEntityBatch, tombstones: [SyncTombstone], resetFirst: Bool = false, isNewServer: Bool = false
    ) throws {
        let db = try openIfNeeded()
        try db.transaction {
            if resetFirst {
                try clearServerCopies(in: db)
            } else if isNewServer {
                try clearCoachCopies(in: db)
            }
            // Tier 1
            for item in upserts.plannedWorkouts { try savePlannedWorkout(item, markDirty: false) }
            for item in upserts.savedWorkouts { try saveSavedWorkout(item, markDirty: false) }
            for item in upserts.shoes { try saveShoeRecord(item, markDirty: false) }
            for item in upserts.courses { try saveCourse(item, markDirty: false) }
            for item in upserts.races { try saveRace(item, markDirty: false) }
            for item in upserts.vdotEntries { try saveVdotEntry(item, markDirty: false) }
            for item in upserts.runShoes { try setRunShoe(runId: item.runId, shoeId: item.shoeId, assignedAt: item.assignedAt, markDirty: false) }
            for item in upserts.runNotes { try saveRunNote(item, markDirty: false) }
            for item in upserts.runCorrections { try saveRunCorrection(item, markDirty: false) }
            if let settings = upserts.settings {
                if let s = settings.athlete { try saveSetting("athlete", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
                if let s = settings.schedule { try saveSetting("schedule", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
                if let s = settings.defaultWorkoutTimes { try saveSetting("defaultWorkoutTimes", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
                if let s = settings.notifications { try saveSetting("notifications", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
                if let s = settings.themeColor { try saveSetting("themeColor", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
                if let s = settings.themeMode { try saveSetting("themeMode", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
                if let s = settings.heartRateZones { try saveSetting("heartRateZones", value: s.value, updatedAt: s.updatedAt, markDirty: false) }
            }
            // Tier 2
            let tz = TimeZone.current
            for run in upserts.activityRuns where try !isDeletedHere(.activityRun, id: "\(run.source):\(run.id)", in: db) {
                try upsertActivityRun(run, localDate: run.localDay(in: tz), markDirty: false)
            }
            for other in upserts.activityOthers where try !isDeletedHere(.activityOther, id: "\(other.source):\(other.workout.id)", in: db) {
                let day = String(other.workout.startDate.prefix(10))
                try upsertOtherActivity(other.workout, source: other.source, localDate: day, markDirty: false)
            }
            let groupedDaily = Dictionary(grouping: upserts.dailyMetrics, by: \.source)
            for (source, records) in groupedDaily {
                let days = try records.map(\.metrics).filter { try !isDeletedHere(.dailyMetrics, id: "\(source):\($0.date)", in: db) }
                try upsertDailyMetrics(days, source: source, markDirty: false)
            }
            // Tier 3
            for rev in upserts.weeklyReviews { try saveWeeklyReview(rev) }
            for a in upserts.assessments { try saveAssessment(a) }
            for r in upserts.roadmaps { try saveRoadmap(r) }
            for m in upserts.coachMemories { try saveCoachMemory(m) }
            for s in upserts.coachChatSessions { try saveCoachChatSession(s) }
            for msg in upserts.coachChatMessages { try saveCoachChatMessage(msg) }

            // Tombstones
            for tomb in tombstones where try !hasEdit(tomb.entityType, id: tomb.entityId, after: tomb.deletedAt, in: db) {
                switch tomb.entityType {
                case .plannedWorkout: try deletePlannedWorkout(id: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .savedWorkout: try deleteSavedWorkout(id: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .shoe: try deleteShoe(id: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .course: try deleteCourse(id: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .race: try deleteRace(id: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .runShoe: try setRunShoe(runId: tomb.entityId, shoeId: nil, assignedAt: tomb.deletedAt, markDirty: false)
                case .runNote: try deleteRunNote(id: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .runCorrection: try deleteRunCorrection(runId: tomb.entityId, deletedAt: tomb.deletedAt, recordTombstone: false)
                case .weeklyReview: try deleteWeeklyReview(id: tomb.entityId)
                case .assessment: try deleteAssessment(id: tomb.entityId)
                case .roadmap: try deleteRoadmap(id: tomb.entityId)
                case .coachMemory: try deleteCoachMemory(id: tomb.entityId)
                case .coachChatSession: try deleteCoachChatSession(id: tomb.entityId)
                case .coachChatMessage: try deleteCoachChatMessage(id: tomb.entityId)
                case .activityRun, .activityOther:
                    let parts = tomb.entityId.split(separator: ":", maxSplits: 1).map(String.init)
                    if parts.count == 2 {
                        try deleteActivities(ids: [parts[1]], source: parts[0])
                    } else {
                        try deleteActivities(ids: [tomb.entityId])
                    }
                case .dailyMetrics:
                    let parts = tomb.entityId.split(separator: ":", maxSplits: 1).map(String.init)
                    if parts.count == 2 {
                        try db.run("DELETE FROM health.daily_metrics WHERE source = ? AND date = ?", [.text(parts[0]), .text(parts[1])])
                    }
                case .vdotEntry: try db.run("DELETE FROM vdot_entries WHERE id = ?", [.text(tomb.entityId)])
                case .athleteSettings: break
                }
            }
        }
    }

    // MARK: - Helpers

    private static func syncedTable(_ type: SyncEntityType) -> (table: String, key: String, version: String)? {
        syncedTables.first { $0.type == type }.map {
            ($0.table, $0.key, type == .runShoe ? "assigned_at" : type == .vdotEntry ? "recorded_at" : "updated_at")
        }
    }

    /// Whether what's here is newer than a version from elsewhere, or was deleted since.
    private func keepsLocal(_ type: SyncEntityType, id: String, over version: String, in db: SQLiteConnection) throws -> Bool {
        guard let (table, key, column) = Self.syncedTable(type) else { return false }
        if try db.queryOne("SELECT 1 FROM \(table) WHERE \(key) = ? AND \(column) > ?", [.text(id), .text(version)]) != nil { return true }
        return try db.queryOne(
            "SELECT 1 FROM pending_tombstones WHERE entity_type = ? AND entity_id = ? AND deleted_at >= ?",
            [.text(type.rawValue), .text(id), .text(version)]
        ) != nil
    }

    private func isDeletedHere(_ type: SyncEntityType, id: String, in db: SQLiteConnection) throws -> Bool {
        try db.queryOne(
            "SELECT 1 FROM pending_tombstones WHERE entity_type = ? AND entity_id = ?", [.text(type.rawValue), .text(id)]
        ) != nil
    }

    /// Whether an edit made here after `deletedAt` still has to be sent.
    private func hasEdit(_ type: SyncEntityType, id: String, after deletedAt: String, in db: SQLiteConnection) throws -> Bool {
        guard let (table, key, column) = Self.syncedTable(type) else { return false }
        return try db.queryOne(
            "SELECT 1 FROM \(table) WHERE \(key) = ? AND dirty = 1 AND \(column) > ?", [.text(id), .text(deletedAt)]
        ) != nil
    }

    /// Queues the deletion of every ID that `select` gives.
    private func queueTombstones(_ type: SyncEntityType, _ select: String, _ params: [SQLValue] = [], deletedAt: String, in db: SQLiteConnection) throws {
        try db.run(
            "INSERT OR REPLACE INTO pending_tombstones (entity_type, entity_id, deleted_at) SELECT ?, id, ? FROM (\(select))",
            [.text(type.rawValue), .text(deletedAt)] + params
        )
    }

    /// For the activities and days of one source, or of all.
    private func queueHealthTombstones(source: String? = nil, deletedAt: String, in db: SQLiteConnection) throws {
        let filter = source == nil ? "" : " AND source = ?"
        let params = source.map { [SQLValue.text($0)] } ?? []
        for (type, isRun) in [(SyncEntityType.activityRun, 1), (.activityOther, 0)] {
            try queueTombstones(
                type, "SELECT source || ':' || id AS id FROM health.activities WHERE is_run = \(isRun)\(filter)", params, deletedAt: deletedAt, in: db
            )
        }
        try queueTombstones(
            .dailyMetrics, "SELECT source || ':' || date AS id FROM health.daily_metrics WHERE 1\(filter)", params, deletedAt: deletedAt, in: db
        )
    }

    private func queueTombstone(entityType: SyncEntityType, entityId: String, deletedAt: String, in db: SQLiteConnection) throws {
        try db.run(
            """
            INSERT INTO pending_tombstones (entity_type, entity_id, deleted_at) VALUES (?, ?, ?)
            ON CONFLICT(entity_type, entity_id) DO UPDATE SET deleted_at = excluded.deleted_at
            """,
            [.text(entityType.rawValue), .text(entityId), .text(deletedAt)]
        )
    }

    private func clearTombstone(entityType: SyncEntityType, entityId: String, in db: SQLiteConnection) throws {
        try db.run(
            "DELETE FROM pending_tombstones WHERE entity_type = ? AND entity_id = ?",
            [.text(entityType.rawValue), .text(entityId)]
        )
    }

    private func encodeJSON<T: Encodable>(_ value: T) throws -> String {
        String(decoding: try encoder.encode(value), as: UTF8.self)
    }

    nonisolated static func isoNow(_ date: Date = .now) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    }
}
