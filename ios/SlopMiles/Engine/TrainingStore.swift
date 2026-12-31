import Foundation
import JavaScriptCore
import OSLog
import SQLite3

/// The files behind `TrainingEngine`: its SQLite database, the copy of Apple Health, and shoe photos.
/// Implements `Native` in server/phone/native.ts.
nonisolated final class TrainingStore {
    /// The database couldn't be read, and was kept under another name.
    private(set) var wasSetAside = false
    /// Apple Health's copy isn't in backups, so on a restored phone it starts empty.
    var healthIsNew = false
    /// SQLite came across a damaged page after the files were opened.
    private(set) var foundDamage = false

    private let database: OpaquePointer
    private var statements: [OpaquePointer] = []
    private let photos: URL

    /// SQLite copies the text before the call returns.
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    /// With `checksHealth`, all of Apple Health's copy is checked, and starts over if it's damaged. It can be
    /// large, so that's only for when something was wrong with it.
    init(folder: URL, checksHealth: Bool = false) throws {
        let files = FileManager.default
        photos = Self.photoFolder(in: folder)
        var health = Self.healthFolder(in: folder)
        try files.createDirectory(at: photos, withIntermediateDirectories: true)
        try files.createDirectory(at: health, withIntermediateDirectories: true)
        // HealthKit has all of it, and gives it again.
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try health.setResourceValues(values)

        let main = Self.databaseFile(in: folder)
        let healthFile = health.appending(path: "health.db")
        do {
            database = try Self.open(main)
        } catch let error as SQLiteError where error.isDamaged {
            Logger.training.fault("The training database is damaged: \(error.message)")
            try Self.setAside(main)
            wasSetAside = true
            database = try Self.open(main)
        }
        healthIsNew = !files.fileExists(atPath: healthFile.path)
        do {
            try attach(healthFile, checksAll: checksHealth)
        } catch let error as SQLiteError where error.isDamaged {
            Logger.training.error("The Apple Health copy is damaged and starts over: \(error.message)")
            try? run("DETACH health")
            for file in Self.parts(of: healthFile) { try? files.removeItem(at: file) }
            healthIsNew = true
            try attach(healthFile, checksAll: false)
        }
    }

    deinit {
        for statement in statements { sqlite3_finalize(statement) }
        sqlite3_close_v2(database)
    }

    // MARK: Files

    private static func databaseFile(in folder: URL) -> URL { folder.appending(path: "training.db") }
    private static func photoFolder(in folder: URL) -> URL { folder.appending(path: "shoe-photos", directoryHint: .isDirectory) }
    private static func healthFolder(in folder: URL) -> URL { folder.appending(path: "health", directoryHint: .isDirectory) }

    /// Only while no store has the files open. A database that was set aside stays.
    static func erase(_ folder: URL) throws {
        let files = FileManager.default
        for file in parts(of: databaseFile(in: folder)) + [healthFolder(in: folder), photoFolder(in: folder)]
        where files.fileExists(atPath: file.path) {
            try files.removeItem(at: file)
        }
    }

    private struct SQLiteError: Error {
        var code: Int32
        var message: String
        var isDamaged: Bool { [SQLITE_CORRUPT, SQLITE_NOTADB].contains(code & 0xFF) }
    }

    /// SQLite keeps recent changes in files next to the database.
    private static func parts(of file: URL) -> [URL] {
        ["", "-wal", "-shm"].map { URL(filePath: file.path + $0) }
    }

    private static func setAside(_ file: URL) throws {
        let name = "training-unreadable-\(Int(Date.now.timeIntervalSince1970)).db"
        let kept = file.deletingLastPathComponent().appending(path: name)
        for (part, target) in zip(parts(of: file), parts(of: kept)) where FileManager.default.fileExists(atPath: part.path) {
            try FileManager.default.moveItem(at: part, to: target)
        }
    }

    private static func open(_ file: URL) throws -> OpaquePointer {
        var handle: OpaquePointer?
        let flags = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX
        let code = sqlite3_open_v2(file.path, &handle, flags, nil)
        guard code == SQLITE_OK, let handle else {
            let message = handle.map { String(cString: sqlite3_errmsg($0)) } ?? "SQLite couldn't open the file."
            sqlite3_close_v2(handle)
            throw SQLiteError(code: code, message: message)
        }
        do {
            try check(handle, schema: "main")
        } catch {
            sqlite3_close_v2(handle)
            throw error
        }
        return handle
    }

    private static func check(_ handle: OpaquePointer, schema: String) throws {
        var statement: OpaquePointer?
        defer { sqlite3_finalize(statement) }
        var code = sqlite3_prepare_v2(handle, "PRAGMA \(schema).quick_check(1)", -1, &statement, nil)
        if code == SQLITE_OK { code = sqlite3_step(statement) }
        guard code == SQLITE_ROW else { throw SQLiteError(code: code, message: String(cString: sqlite3_errmsg(handle))) }
        let result = sqlite3_column_text(statement, 0).map { String(cString: $0) } ?? ""
        if result != "ok" { throw SQLiteError(code: SQLITE_CORRUPT, message: result) }
    }

    private static func checkSchema(_ handle: OpaquePointer, schema: String) throws {
        var statement: OpaquePointer?
        defer { sqlite3_finalize(statement) }
        var code = sqlite3_prepare_v2(handle, "SELECT count(*) FROM \(schema).sqlite_master", -1, &statement, nil)
        if code == SQLITE_OK { code = sqlite3_step(statement) }
        guard code == SQLITE_ROW else { throw SQLiteError(code: code, message: String(cString: sqlite3_errmsg(handle))) }
    }

    private func attach(_ file: URL, checksAll: Bool) throws {
        try run("ATTACH '\(file.path.replacing("'", with: "''"))' AS health")
        if checksAll { try Self.check(database, schema: "health") } else { try Self.checkSchema(database, schema: "health") }
        try run("PRAGMA health.journal_mode = WAL")
    }

    private func run(_ sql: String) throws {
        let code = sqlite3_exec(database, sql, nil, nil, nil)
        guard code == SQLITE_OK else { throw SQLiteError(code: code, message: String(cString: sqlite3_errmsg(database))) }
    }

    // MARK: Shoe photos

    /// Names come from the database, and are only ever a file in the photo folder.
    private func photoFile(_ name: String) -> URL? {
        name.wholeMatch(of: /[A-Za-z0-9_-]{1,80}\.jpg/) == nil ? nil : photos.appending(path: name)
    }

    func photo(named name: String) -> Data? {
        photoFile(name).flatMap { try? Data(contentsOf: $0) }
    }

    /// The app only makes JPEGs.
    private func savePhoto(shoe: String, dataURL: String) throws -> [String] {
        let prefix = "data:image/jpeg;base64,"
        guard dataURL.hasPrefix(prefix), let data = Data(base64Encoded: String(dataURL.dropFirst(prefix.count))),
              !data.isEmpty, let file = photoFile("\(shoe).jpg")
        else { throw TrainingStoreError(message: String(localized: "The photo couldn't be read.")) }
        try data.write(to: file, options: .atomic)
        return [file.lastPathComponent, "image/jpeg"]
    }

    private func removePhoto(_ name: String) {
        if name == "*" {
            let all = try? FileManager.default.contentsOfDirectory(at: photos, includingPropertiesForKeys: nil)
            for file in all ?? [] { try? FileManager.default.removeItem(at: file) }
        } else if let file = photoFile(name) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    // MARK: What the script can call

    func install(in context: JSContext) {
        let native = JSValue(newObjectIn: context)
        func add(_ name: String, _ block: Any) { native?.setObject(block, forKeyedSubscript: name as NSString) }

        let log: @convention(block) (String) -> Void = { Logger.training.notice("\($0)") }
        let uuid: @convention(block) () -> String = { UUID().uuidString.lowercased() }
        let exec: @convention(block) (String) -> Void = { [unowned self] sql in
            if sqlite3_exec(database, sql, nil, nil, nil) != SQLITE_OK { fail() }
        }
        let prepare: @convention(block) (String) -> Int = { [unowned self] sql in
            // The script prepares the same statements again for every request.
            if let known = prepared[sql] { return known }
            var statement: OpaquePointer?
            let flags = sql.contains(" IN (") ? UInt32(0) : UInt32(SQLITE_PREPARE_PERSISTENT)
            guard sqlite3_prepare_v3(database, sql, -1, flags, &statement, nil) == SQLITE_OK,
                  let statement
            else {
                fail()
                return -1
            }
            statements.append(statement)
            prepared[sql] = statements.count - 1
            return statements.count - 1
        }
        let columns: @convention(block) (Int) -> [String] = { [unowned self] id in
            (0..<sqlite3_column_count(statements[id])).map { String(cString: sqlite3_column_name(statements[id], $0)) }
        }
        let step: @convention(block) (Int, JSValue, Int) -> [[Any]] = { [unowned self] id, values, limit in
            rows(of: statements[id], values: values, limit: limit)
        }
        let changes: @convention(block) () -> Int = { [unowned self] in Int(sqlite3_changes(database)) }
        let saveShoePhoto: @convention(block) (String, String) -> [String] = { [unowned self] shoe, dataURL in
            do {
                return try savePhoto(shoe: shoe, dataURL: dataURL)
            } catch {
                fail(error.localizedDescription)
                return []
            }
        }
        let removeShoePhoto: @convention(block) (String) -> Void = { [unowned self] in removePhoto($0) }

        add("log", log)
        add("uuid", uuid)
        add("exec", exec)
        add("prepare", prepare)
        add("columns", columns)
        add("step", step)
        add("changes", changes)
        add("saveShoePhoto", saveShoePhoto)
        add("removeShoePhoto", removeShoePhoto)
        context.setObject(native, forKeyedSubscript: "slopmilesNative" as NSString)
    }

    private var prepared: [String: Int] = [:]

    /// Throws in the script.
    private func fail(_ message: String? = nil) {
        if message == nil, [SQLITE_CORRUPT, SQLITE_NOTADB].contains(sqlite3_errcode(database) & 0xFF) { foundDamage = true }
        guard let context = JSContext.current() else { return }
        context.exception = JSValue(newErrorFromMessage: message ?? String(cString: sqlite3_errmsg(database)), in: context)
    }

    private func rows(of statement: OpaquePointer, values: JSValue, limit: Int) -> [[Any]] {
        sqlite3_reset(statement)
        sqlite3_clear_bindings(statement)
        defer { sqlite3_reset(statement) }
        for index in 0..<Int32(values.forProperty("length").toInt32()) {
            guard let value = values.atIndex(Int(index)), !value.isNull, !value.isUndefined else { continue }
            if value.isNumber {
                let number = value.toDouble()
                if let whole = Int64(exactly: number) {
                    sqlite3_bind_int64(statement, index + 1, whole)
                } else {
                    sqlite3_bind_double(statement, index + 1, number)
                }
            } else {
                let text = value.toString() ?? ""
                sqlite3_bind_text(statement, index + 1, text, Int32(text.utf8.count), Self.transient)
            }
        }
        var rows: [[Any]] = []
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW:
                guard limit != 0 else { continue }
                rows.append((0..<sqlite3_column_count(statement)).map { column in
                    switch sqlite3_column_type(statement, column) {
                    case SQLITE_INTEGER, SQLITE_FLOAT: sqlite3_column_double(statement, column)
                    case SQLITE_NULL: NSNull()
                    default: sqlite3_column_text(statement, column).map { String(cString: $0) } ?? ""
                    }
                })
                if rows.count == limit { return rows }
            case SQLITE_DONE:
                return rows
            default:
                fail()
                return []
            }
        }
    }
}
