import Foundation
import OSLog

/// Shared storage locations inside the App Group container so the iOS app, Widgets, Siri Intents,
/// and background HealthKit observers read and write the exact same local SQLite databases.
nonisolated enum AppGroupContainer {
    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "storage")

    /// App Group identifier from `Info.plist` (`SlopMilesAppGroup`).
    static var groupIdentifier: String? {
        (Bundle.main.object(forInfoDictionaryKey: "SlopMilesAppGroup") as? String)
            .flatMap { value in
                let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
                return trimmed.isEmpty || trimmed.contains("$(") ? nil : trimmed
            }
    }

    /// CloudKit container identifier matching `iCloud.$(SLOPMILES_BUNDLE_ID)`.
    static var cloudKitContainerIdentifier: String {
        let bundleID = Bundle.main.bundleIdentifier ?? "app.slopmiles.ios"
        // Strip extension suffixes if called from a widget or intent extension.
        let baseID = bundleID
            .replacingOccurrences(of: ".widget", with: "")
            .replacingOccurrences(of: ".watchkitapp", with: "")
        return "iCloud.\(baseID)"
    }

    /// Base folder for SlopMiles' local-first database, health cache, and content-addressed blobs.
    /// Prefers the shared App Group container; falls back to Application Support in tests/simulators
    /// without an App Group provisioning profile.
    static var databaseFolder: URL {
        if let groupID = groupIdentifier,
           let container = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID) {
            return container.appending(path: "Database", directoryHint: .isDirectory)
        }
        return URL.applicationSupportDirectory.appending(path: "SlopMilesDB", directoryHint: .isDirectory)
    }

    static func mainDatabaseURL(in folder: URL) -> URL {
        folder.appending(path: "slopmiles.db")
    }

    static func healthFolderURL(in folder: URL) -> URL {
        folder.appending(path: "health", directoryHint: .isDirectory)
    }

    static func healthDatabaseURL(in folder: URL) -> URL {
        healthFolderURL(in: folder).appending(path: "health_cache.db")
    }

    static func blobsFolderURL(in folder: URL) -> URL {
        folder.appending(path: "blobs", directoryHint: .isDirectory)
    }

    /// Ensures the folder hierarchy exists and excludes `health/` from iOS device/iCloud backups
    /// since HealthKit/Garmin can always rebuild it.
    static func prepareDirectories(in folder: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        var healthDir = healthFolderURL(in: folder)
        try fm.createDirectory(at: healthDir, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        do {
            try healthDir.setResourceValues(values)
        } catch {
            log.warning("Could not exclude health cache folder from backup: \(error.localizedDescription)")
        }
        try fm.createDirectory(at: blobsFolderURL(in: folder), withIntermediateDirectories: true)
    }
}
