import Foundation
import SQLite3

/// Typed SQLite parameter/column value for the zero-dependency `libsqlite3` wrapper.
nonisolated enum SQLValue: Sendable, Hashable {
    case null
    case int(Int64)
    case double(Double)
    case text(String)
    case blob(Data)

    static func int(_ value: Int) -> SQLValue { .int(Int64(value)) }
    static func bool(_ value: Bool) -> SQLValue { .int(value ? 1 : 0) }
    static func optional(_ value: String?) -> SQLValue { value.map(SQLValue.text) ?? .null }
    static func optional(_ value: Double?) -> SQLValue { value.map(SQLValue.double) ?? .null }
    static func optional(_ value: Int?) -> SQLValue { value.map { .int(Int64($0)) } ?? .null }
    static func optional(_ value: Int64?) -> SQLValue { value.map(SQLValue.int) ?? .null }
    static func optional(_ value: Bool?) -> SQLValue { value.map { .int($0 ? 1 : 0) } ?? .null }
    static func optional(_ value: Data?) -> SQLValue { value.map(SQLValue.blob) ?? .null }
}

/// One row returned from a SQLite query.
nonisolated struct SQLRow: Sendable {
    private let values: [SQLValue]
    private let columnIndex: [String: Int]

    init(values: [SQLValue], columnIndex: [String: Int]) {
        self.values = values
        self.columnIndex = columnIndex
    }

    init(values: [SQLValue], columns: [String]) {
        self.values = values
        var map: [String: Int] = [:]
        map.reserveCapacity(columns.count)
        for (i, name) in columns.enumerated() {
            map[name] = i
        }
        self.columnIndex = map
    }

    subscript(_ column: String) -> SQLValue {
        guard let index = columnIndex[column], index < values.count else { return .null }
        return values[index]
    }

    func string(_ column: String) -> String? {
        switch self[column] {
        case .text(let s): s
        case .int(let n): String(n)
        case .double(let d): String(d)
        default: nil
        }
    }

    func requiredString(_ column: String) -> String {
        string(column) ?? ""
    }

    func int(_ column: String) -> Int? {
        switch self[column] {
        case .int(let n): Int(n)
        case .double(let d): Int(d)
        default: nil
        }
    }

    func int64(_ column: String) -> Int64? {
        switch self[column] {
        case .int(let n): n
        case .double(let d): Int64(d)
        default: nil
        }
    }

    func double(_ column: String) -> Double? {
        switch self[column] {
        case .double(let d): d
        case .int(let n): Double(n)
        default: nil
        }
    }

    func bool(_ column: String) -> Bool {
        (int(column) ?? 0) != 0
    }

    func optionalBool(_ column: String) -> Bool? {
        int(column).map { $0 != 0 }
    }

    func data(_ column: String) -> Data? {
        if case .blob(let d) = self[column] { return d }
        return nil
    }
}

nonisolated struct SQLiteError: LocalizedError, Sendable {
    var code: Int32
    var message: String
    var sql: String?

    var isDamaged: Bool {
        let primary = code & 0xFF
        return primary == SQLITE_CORRUPT || primary == SQLITE_NOTADB
    }

    var errorDescription: String? {
        if let sql { return "SQLite error \(code): \(message) [\(sql)]" }
        return "SQLite error \(code): \(message)"
    }
}

/// Zero-dependency Swift wrapper around Apple's `libsqlite3` (WAL mode, busy timeout, prepared
/// statement cache, savepoint transactions, integrity checks, and backup-safe set-aside recovery).
nonisolated final class SQLiteConnection {
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private let handle: OpaquePointer
    private var statementCache: [String: OpaquePointer] = [:]
    private var savepointCounter = 0

    let url: URL

    init(url: URL, readOnly: Bool = false) throws {
        self.url = url
        var ptr: OpaquePointer?
        let flags: Int32 = readOnly
            ? (SQLITE_OPEN_READONLY | SQLITE_OPEN_FULLMUTEX)
            : (SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX)
        let code = sqlite3_open_v2(url.path, &ptr, flags, nil)
        guard code == SQLITE_OK, let ptr else {
            let msg = ptr.map { String(cString: sqlite3_errmsg($0)) } ?? "Could not open SQLite database."
            sqlite3_close_v2(ptr)
            throw SQLiteError(code: code, message: msg, sql: nil)
        }
        self.handle = ptr
        sqlite3_busy_timeout(ptr, 5_000)
        if !readOnly {
            try execute("PRAGMA journal_mode = WAL")
            try execute("PRAGMA foreign_keys = ON")
            try execute("PRAGMA synchronous = NORMAL")
        }
    }

    deinit {
        for stmt in statementCache.values {
            sqlite3_finalize(stmt)
        }
        sqlite3_close_v2(handle)
    }

    func quickCheck(schema: String = "main") throws {
        let rows = try query("PRAGMA \(schema).quick_check(1)")
        let result = rows.first?.string("quick_check") ?? rows.first?.string("quick_check(1)") ?? ""
        if result.lowercased() != "ok" {
            throw SQLiteError(code: SQLITE_CORRUPT, message: result.isEmpty ? "Database integrity check failed." : result, sql: nil)
        }
    }

    /// O(1) schema header readability check (detects corrupt or non-SQLite files without walking every page on cold launch).
    func verifyReadable(schema: String = "main") throws {
        _ = try queryOne("SELECT count(*) FROM \(schema).sqlite_master")
    }

    func attach(url: URL, as schema: String, readOnly: Bool = false) throws {
        let escaped = url.path.replacingOccurrences(of: "'", with: "''")
        try execute("ATTACH DATABASE '\(escaped)' AS \(schema)")
        if !readOnly {
            try execute("PRAGMA \(schema).journal_mode = WAL")
        }
    }

    func detach(_ schema: String) {
        _ = sqlite3_exec(handle, "DETACH DATABASE \(schema)", nil, nil, nil)
    }

    func userVersion(schema: String = "main") throws -> Int {
        let rows = try query("PRAGMA \(schema).user_version")
        return rows.first?.int("user_version") ?? 0
    }

    func setUserVersion(_ version: Int, schema: String = "main") throws {
        try execute("PRAGMA \(schema).user_version = \(version)")
    }

    /// Executes one or more semicolon-separated DDL/DML statements with no bound parameters.
    func execute(_ sql: String) throws {
        let code = sqlite3_exec(handle, sql, nil, nil, nil)
        guard code == SQLITE_OK else {
            throw SQLiteError(code: code, message: String(cString: sqlite3_errmsg(handle)), sql: sql)
        }
    }

    /// Runs a parameterized write statement and returns the number of affected rows.
    @discardableResult
    func run(_ sql: String, _ params: [SQLValue] = []) throws -> Int {
        try withStatement(sql) { stmt in
            try bind(params, to: stmt, sql: sql)
            while true {
                let step = sqlite3_step(stmt)
                switch step {
                case SQLITE_DONE:
                    return Int(sqlite3_changes(handle))
                case SQLITE_ROW:
                    continue
                default:
                    throw SQLiteError(code: step, message: String(cString: sqlite3_errmsg(handle)), sql: sql)
                }
            }
        }
    }

    /// Runs a parameterized SELECT query and returns all rows.
    func query(_ sql: String, _ params: [SQLValue] = []) throws -> [SQLRow] {
        try withStatement(sql) { stmt in
            try bind(params, to: stmt, sql: sql)
            let colCount = sqlite3_column_count(stmt)
            var columnIndex: [String: Int] = [:]
            columnIndex.reserveCapacity(Int(colCount))
            for idx in 0..<colCount {
                let name = sqlite3_column_name(stmt, idx).map { String(cString: $0) } ?? "col_\(idx)"
                columnIndex[name] = Int(idx)
            }
            var rows: [SQLRow] = []
            while true {
                let step = sqlite3_step(stmt)
                switch step {
                case SQLITE_ROW:
                    var values: [SQLValue] = []
                    values.reserveCapacity(Int(colCount))
                    for idx in 0..<colCount {
                        switch sqlite3_column_type(stmt, idx) {
                        case SQLITE_NULL:
                            values.append(.null)
                        case SQLITE_INTEGER:
                            values.append(.int(sqlite3_column_int64(stmt, idx)))
                        case SQLITE_FLOAT:
                            values.append(.double(sqlite3_column_double(stmt, idx)))
                        case SQLITE_TEXT:
                            let text = sqlite3_column_text(stmt, idx).map { String(cString: $0) } ?? ""
                            values.append(.text(text))
                        case SQLITE_BLOB:
                            let length = Int(sqlite3_column_bytes(stmt, idx))
                            if length > 0, let ptr = sqlite3_column_blob(stmt, idx) {
                                values.append(.blob(Data(bytes: ptr, count: length)))
                            } else {
                                values.append(.blob(Data()))
                            }
                        default:
                            values.append(.null)
                        }
                    }
                    rows.append(SQLRow(values: values, columnIndex: columnIndex))
                case SQLITE_DONE:
                    return rows
                default:
                    throw SQLiteError(code: step, message: String(cString: sqlite3_errmsg(handle)), sql: sql)
                }
            }
        }
    }

    func queryOne(_ sql: String, _ params: [SQLValue] = []) throws -> SQLRow? {
        try query(sql, params).first
    }

    /// Runs `body` inside a nested-safe SQLite savepoint transaction.
    func transaction<T>(_ body: () throws -> T) throws -> T {
        savepointCounter += 1
        let sp = "sp_sm_\(savepointCounter)"
        try execute("SAVEPOINT \(sp)")
        do {
            let result = try body()
            try execute("RELEASE SAVEPOINT \(sp)")
            return result
        } catch {
            _ = try? execute("ROLLBACK TO SAVEPOINT \(sp); RELEASE SAVEPOINT \(sp)")
            throw error
        }
    }

    static func sqliteParts(of file: URL) -> [URL] {
        ["", "-wal", "-shm"].map { URL(filePath: file.path + $0) }
    }

    static func setAsideCorruptDatabase(_ file: URL) throws {
        let name = "\(file.deletingPathExtension().lastPathComponent)-unreadable-\(Int(Date.now.timeIntervalSince1970)).db"
        let target = file.deletingLastPathComponent().appending(path: name)
        let fm = FileManager.default
        for (src, dst) in zip(sqliteParts(of: file), sqliteParts(of: target)) where fm.fileExists(atPath: src.path) {
            try fm.moveItem(at: src, to: dst)
        }
    }

    static func removeDatabaseFiles(_ file: URL) {
        let fm = FileManager.default
        for part in sqliteParts(of: file) where fm.fileExists(atPath: part.path) {
            try? fm.removeItem(at: part)
        }
    }

    private func withStatement<T>(_ sql: String, _ body: (OpaquePointer) throws -> T) throws -> T {
        // Don't cache dynamic IN (...) statements; finalize them right after execution so they
        // never pollute or flush the persistent statement cache.
        let cacheable = !sql.contains(" IN (")
        if cacheable, let cached = statementCache[sql] {
            defer {
                sqlite3_reset(cached)
                sqlite3_clear_bindings(cached)
            }
            return try body(cached)
        }
        var stmt: OpaquePointer?
        let flags: UInt32 = cacheable ? UInt32(SQLITE_PREPARE_PERSISTENT) : 0
        let code = sqlite3_prepare_v3(handle, sql, -1, flags, &stmt, nil)
        guard code == SQLITE_OK, let stmt else {
            throw SQLiteError(code: code, message: String(cString: sqlite3_errmsg(handle)), sql: sql)
        }
        if cacheable {
            statementCache[sql] = stmt
            defer {
                sqlite3_reset(stmt)
                sqlite3_clear_bindings(stmt)
            }
            return try body(stmt)
        } else {
            defer { sqlite3_finalize(stmt) }
            return try body(stmt)
        }
    }

    private func bind(_ params: [SQLValue], to stmt: OpaquePointer, sql: String) throws {
        for (idx, param) in params.enumerated() {
            let pos = Int32(idx + 1)
            let code: Int32
            switch param {
            case .null:
                code = sqlite3_bind_null(stmt, pos)
            case .int(let value):
                code = sqlite3_bind_int64(stmt, pos, value)
            case .double(let value):
                code = sqlite3_bind_double(stmt, pos, value)
            case .text(let value):
                code = value.withCString { cstr in
                    sqlite3_bind_text(stmt, pos, cstr, -1, Self.transient)
                }
            case .blob(let data):
                if data.isEmpty {
                    code = sqlite3_bind_zeroblob(stmt, pos, 0)
                } else {
                    code = data.withUnsafeBytes { raw in
                        sqlite3_bind_blob(stmt, pos, raw.baseAddress, Int32(data.count), Self.transient)
                    }
                }
            }
            guard code == SQLITE_OK else {
                throw SQLiteError(code: code, message: String(cString: sqlite3_errmsg(handle)), sql: sql)
            }
        }
    }
}
