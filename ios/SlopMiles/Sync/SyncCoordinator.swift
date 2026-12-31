import Foundation
import Observation
import OSLog
import UIKit
import WidgetKit

/// Orchestrates local-first sync across a single active transport at a time:
/// - `.icloud` (default without a server): iPhone <-> iPad via CloudKit `CKSyncEngine`
/// - `.server(URL)` (when paired): iPhone/iPad <-> Self-Hosted SlopMiles Server via `POST /api/sync`
/// - `.none`: offline-only
///
/// Guarantees iCloud and Server sync never run simultaneously on the same active dataset.
@Observable
final class SyncCoordinator {
    static let shared = SyncCoordinator()

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "sync")

    private(set) var transport: SyncTransport = .none
    private(set) var isSyncing = false
    private(set) var lastSyncedAt: Date?
    private(set) var lastError: String?
    private(set) var lastConflicts: [SyncConflict] = []
    /// Set on iPad when iCloud receives notice that another device (e.g. iPhone) switched to a server.
    private(set) var movedToServerNotice: SyncMovedToServerNotice?

    @ObservationIgnored private let store: LocalTrainingStore
    @ObservationIgnored private let cloudKit: CloudKitSyncBackend
    @ObservationIgnored private let server: ServerSyncBackend
    @ObservationIgnored private var serverClient: APIClient?
    @ObservationIgnored private var debouncedPushTask: Task<Void, Never>?
    @ObservationIgnored var onDidApplyRemoteChanges: (@MainActor () async -> Void)?

    init(store: LocalTrainingStore = .shared) {
        self.store = store
        self.cloudKit = CloudKitSyncBackend(store: store)
        self.server = ServerSyncBackend(store: store)
    }

    /// Configures the mutually exclusive active sync transport.
    func configure(transport: SyncTransport, serverClient: APIClient? = nil) async {
        debouncedPushTask?.cancel()
        debouncedPushTask = nil
        self.transport = transport
        self.serverClient = serverClient
        self.lastError = nil

        await store.setMutationHandler { [weak self] in
            Task { @MainActor [weak self] in
                self?.scheduleDebouncedPush()
            }
        }

        switch transport {
        case .icloud:
            // Load any cached handoff notice first.
            if let json = try? await store.db.syncMetaString("moved_to_server_json"),
               let data = json.data(using: .utf8),
               let notice = try? JSONDecoder().decode(SyncMovedToServerNotice.self, from: data) {
                movedToServerNotice = notice
            }
            await cloudKit.setCallbacks(
                onRemoteChangesApplied: { [weak self] in
                    Task { @MainActor [weak self] in
                        self?.lastSyncedAt = .now
                        WidgetCenter.shared.reloadAllTimelines()
                        await self?.onDidApplyRemoteChanges?()
                    }
                },
                onMovedToServerNotice: { [weak self] notice in
                    Task { @MainActor [weak self] in
                        self?.movedToServerNotice = notice
                    }
                }
            )
            do {
                try await cloudKit.start()
            } catch {
                lastError = error.localizedDescription
                Self.log.error("CloudKit start failed: \(error.localizedDescription)")
            }

        case .server:
            // Immediately stop CloudKit so the two transports never overlap.
            await cloudKit.stop()
            movedToServerNotice = nil

        case .none:
            await cloudKit.stop()
        }
    }

    /// Dry-run conflict preview before connecting a device with local training to a server.
    func previewServerPair(client: APIClient) async throws -> SyncResponse {
        let deviceId = UIDevice.current.identifierForVendor?.uuidString
        return try await server.previewInitialSync(client: client, deviceId: deviceId)
    }

    /// Transitions from iCloud to a paired server without erasing local SQLite, and posts a handoff
    /// notice to CloudKit so an iPad knows to pair with the server too.
    @discardableResult
    func transitionToServer(client: APIClient) async throws -> SyncResponse {
        let host = client.baseURL.host() ?? client.baseURL.absoluteString
        let deviceName = UIDevice.current.name
        await cloudKit.stop()
        await cloudKit.publishMovedToServerNotice(host: host, deviceName: deviceName)
        await configure(transport: .server(client.baseURL), serverClient: client)
        let deviceId = UIDevice.current.identifierForVendor?.uuidString
        isSyncing = true
        defer { isSyncing = false }
        let res = try await server.sync(client: client, deviceId: deviceId, initialMerge: true)
        lastSyncedAt = .now
        lastConflicts = res.conflicts
        lastError = nil
        WidgetCenter.shared.reloadAllTimelines()
        return res
    }

    /// Transitions from a server back to local + iCloud, keeping all local data intact.
    func transitionBackToICloud() async {
        self.serverClient = nil
        try? await store.db.setServerCursor(0)
        try? await store.db.markAllTier1Dirty()
        await cloudKit.clearMovedToServerNotice()
        await configure(transport: .icloud, serverClient: nil)
        await syncNow()
    }

    func dismissMovedToServerNotice() {
        movedToServerNotice = nil
        Task {
            try? await store.db.setSyncMetaString("moved_to_server_json", nil)
        }
    }

    /// Schedules a debounced push after local mutations so rapid edits batch into one sync round-trip.
    func scheduleDebouncedPush() {
        debouncedPushTask?.cancel()
        debouncedPushTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(750))
            guard !Task.isCancelled else { return }
            await self?.syncNow()
        }
    }

    /// Runs an immediate sync round-trip on the active transport.
    @discardableResult
    func syncNow() async -> SyncResponse? {
        guard !isSyncing else { return nil }
        switch transport {
        case .none:
            return nil

        case .icloud:
            isSyncing = true
            defer { isSyncing = false }
            do {
                try await cloudKit.syncNow()
                lastSyncedAt = .now
                lastError = nil
                WidgetCenter.shared.reloadAllTimelines()
            } catch {
                lastError = error.localizedDescription
                Self.log.error("iCloud sync failed: \(error.localizedDescription)")
            }
            return nil

        case .server:
            guard let client = serverClient else { return nil }
            isSyncing = true
            defer { isSyncing = false }
            do {
                let deviceId = UIDevice.current.identifierForVendor?.uuidString
                let response = try await server.sync(client: client, deviceId: deviceId, initialMerge: false)
                lastSyncedAt = .now
                lastConflicts = response.conflicts
                lastError = nil
                WidgetCenter.shared.reloadAllTimelines()
                await onDidApplyRemoteChanges?()
                return response
            } catch {
                // Offline errors are non-fatal in local-first mode: local edits stay queued until reachable.
                lastError = error.localizedDescription
                Self.log.notice("Server sync deferred: \(error.localizedDescription)")
                return nil
            }
        }
    }

    /// Called by `AppDelegate` when a silent remote push arrives (e.g. CloudKit change from iPhone/iPad).
    func handleRemoteNotification() async -> Bool {
        guard case .icloud = transport else { return false }
        await syncNow()
        return true
    }
}
