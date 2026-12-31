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
    /// False while iCloud is the transport and there's no account to sync with.
    private(set) var isICloudAvailable = true
    /// Set on iPad when iCloud receives notice that another device (e.g. iPhone) switched to a server.
    private(set) var movedToServerNotice: SyncMovedToServerNotice?

    @ObservationIgnored private let store: LocalTrainingStore
    @ObservationIgnored private let cloudKit: CloudKitSyncBackend
    @ObservationIgnored private let server: ServerSyncBackend
    @ObservationIgnored private var serverClient: APIClient?
    /// Something changed during a sync, which may have missed it.
    @ObservationIgnored private var needsAnotherSync = false
    /// Distinguishes overlapping sync attempts when a transport switch interrupts an in-flight sync.
    @ObservationIgnored private var activeSyncID = 0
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
        // What synced with a server says nothing about iCloud.
        if transport != self.transport { lastSyncedAt = nil }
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
                isICloudAvailable = await cloudKit.isRunning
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

    /// Whether this device last synced with that server.
    func knowsServer(_ client: APIClient) async -> Bool { await server.isKnown(client) }

    /// Transitions to a paired server without erasing local SQLite, and posts a handoff notice to CloudKit so an iPad
    /// knows to pair with the server too. When the first sync fails, everything stays as it was.
    func transitionToServer(client: APIClient) async throws {
        let previous = transport
        let previousClient = serverClient
        let previousSync = lastSyncedAt
        activeSyncID += 1
        let syncID = activeSyncID
        isSyncing = true
        await configure(transport: .server(client.baseURL), serverClient: client)
        do {
            let deviceId = UIDevice.current.identifierForVendor?.uuidString
            try await server.sync(client: client, deviceId: deviceId, initialMerge: true)
        } catch {
            await configure(transport: previous, serverClient: previousClient)
            lastSyncedAt = previousSync
            finishSyncing(syncID)
            throw error
        }
        finishSyncing(syncID)
        lastSyncedAt = .now
        WidgetCenter.shared.reloadAllTimelines()
        await cloudKit.publishMovedToServerNotice(
            host: client.baseURL.host() ?? client.baseURL.absoluteString, deviceName: UIDevice.current.name
        )
    }

    private func finishSyncing(_ syncID: Int) {
        guard syncID == activeSyncID else { return }
        isSyncing = false
        guard needsAnotherSync else { return }
        needsAnotherSync = false
        scheduleDebouncedPush()
    }

    /// Transitions from a server back to local + iCloud, keeping all local data intact.
    func transitionBackToICloud() async {
        self.serverClient = nil
        do {
            try await server.forgetServer()
            try await store.db.markAllTier1Dirty()
            try await cloudKit.queueMissedDeletions()
        } catch {
            Self.log.error("Couldn't prepare for iCloud: \(error.localizedDescription)")
        }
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
        guard !isSyncing else {
            needsAnotherSync = true
            return nil
        }
        switch transport {
        case .none:
            return nil

        case .icloud:
            activeSyncID += 1
            let syncID = activeSyncID
            isSyncing = true
            defer { finishSyncing(syncID) }
            do {
                isICloudAvailable = try await cloudKit.syncNow()
                lastError = nil
                guard isICloudAvailable else { return nil }
                lastSyncedAt = .now
                WidgetCenter.shared.reloadAllTimelines()
            } catch {
                lastError = error.localizedDescription
                Self.log.error("iCloud sync failed: \(error.localizedDescription)")
            }
            return nil

        case .server:
            guard let client = serverClient else { return nil }
            activeSyncID += 1
            let syncID = activeSyncID
            isSyncing = true
            defer { finishSyncing(syncID) }
            do {
                let deviceId = UIDevice.current.identifierForVendor?.uuidString
                let response = try await server.sync(client: client, deviceId: deviceId, initialMerge: false)
                lastSyncedAt = .now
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
