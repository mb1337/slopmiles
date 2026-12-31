import Foundation
import OSLog

/// Self-hosted server delta sync backend (`POST /api/sync` + `GET/PUT /api/blobs/:hash`).
///
/// Unlike the old wholesale export/import/erase flow, this keeps the iPhone/iPad's local SQLite
/// database always active and offline-capable, exchanging only incremental mutations and
/// content-addressed shoe photo blobs.
actor ServerSyncBackend {
    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "server-sync")

    private let store: LocalTrainingStore
    private let db: LocalDatabase

    init(store: LocalTrainingStore = .shared) {
        self.store = store
        self.db = store.db
    }

    /// Dry-run sync preview before pairing a device that already has local training data.
    func previewInitialSync(client: APIClient, deviceId: String?) async throws -> SyncResponse {
        let mutations = try await db.collectDirtyMutations(includeAllAsInitialSync: true)
        let req = SyncRequest(cursor: 0, deviceId: deviceId, check: true, includeHealth: false, changes: mutations)
        return try await client.deltaSync(req)
    }

    /// Runs one full push + pull delta sync round-trip against the paired SlopMiles server.
    @discardableResult
    func sync(client: APIClient, deviceId: String?, initialMerge: Bool = false) async throws -> SyncResponse {
        let cursor = initialMerge ? 0 : (try await db.serverCursor())
        let mutations = try await db.collectDirtyMutations(includeAllAsInitialSync: initialMerge)

        // 1. Push any local shoe photo blobs referenced by outgoing shoes before/alongside delta sync.
        for shoe in mutations.shoes ?? [] {
            if let hash = shoe.imageHash, let data = await db.readBlob(hash: hash) {
                do {
                    _ = try await client.uploadBlob(hash: hash, data: data)
                } catch {
                    Self.log.warning("Could not upload blob \(hash): \(error.localizedDescription)")
                }
            }
        }

        // 2. Execute atomic server delta sync.
        let req = SyncRequest(
            cursor: cursor,
            deviceId: deviceId,
            check: false,
            includeHealth: true,
            changes: mutations
        )
        let response = try await client.deltaSync(req)

        // 3. Apply incoming Tier 1 + Tier 2 + Tier 3 upserts & tombstones locally.
        try await db.applyRemoteSync(
            upserts: response.upserts,
            tombstones: response.tombstones,
            resetFirst: response.resetRequired == true
        )
        try await db.clearAllDirtyFlagsAndTombstones()
        try await db.setServerCursor(response.cursor)
        try await db.setSyncMetaString("coach_enabled", response.serverState.coachEnabled ? "1" : "0")
        try await db.setSyncMetaString("data_source", response.serverState.dataSource)
        try await db.setSyncMetaString("onboarding_completed", response.serverState.onboardingCompleted ? "1" : "0")

        // 4. Download any missing shoe photo blobs lazily by SHA-256 hash.
        for shoe in response.upserts.shoes where shoe.hasImage {
            if let hash = shoe.imageHash, await db.blobURL(hash: hash) == nil {
                if let data = try? await client.downloadBlob(hash: hash) {
                    _ = try? await db.saveBlob(data)
                }
            }
        }

        // 5. Recompute derived workout_matches locally.
        try await store.recomputeWorkoutMatches()
        return response
    }
}
