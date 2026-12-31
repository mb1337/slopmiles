import Foundation
import OSLog

/// Self-hosted server delta sync backend (`POST /api/sync` + `GET/PUT /api/blobs/:hash`).
///
/// Unlike the old wholesale export/import/erase flow, this keeps the iPhone/iPad's local SQLite
/// database always active and offline-capable, exchanging only incremental mutations and
/// content-addressed shoe photo blobs.
actor ServerSyncBackend {
    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "server-sync")

    private static let serverKey = "server_url"

    private let store: LocalTrainingStore
    private let db: LocalDatabase

    init(store: LocalTrainingStore = .shared) {
        self.store = store
        self.db = store.db
    }

    /// Whether this is the server that this device last synced with, so only changes need to go back and forth.
    func isKnown(_ client: APIClient) async -> Bool {
        (try? await db.syncMetaString(Self.serverKey)) == client.baseURL.absoluteString
    }

    /// The next sync with any server goes through everything.
    func forgetServer() async throws {
        try await db.setServerCursor(0)
        try await db.setSyncMetaString(Self.serverKey, nil)
    }

    /// Dry-run sync preview before pairing a device that already has local training data.
    func previewInitialSync(client: APIClient, deviceId: String?) async throws -> SyncResponse {
        var mutations = try await db.collectDirtyMutations(includeAllAsInitialSync: true)
        mutations.tombstones = nil
        let req = SyncRequest(cursor: 0, deviceId: deviceId, check: true, includeHealth: false, changes: mutations)
        return try await client.deltaSync(req)
    }

    /// Runs one full push + pull delta sync round-trip against the paired SlopMiles server. With a server that this
    /// device doesn't know, both sides send everything they have.
    @discardableResult
    func sync(client: APIClient, deviceId: String?, initialMerge: Bool = false) async throws -> SyncResponse {
        let isNewServer = !(await isKnown(client))
        let isFullMerge = initialMerge || isNewServer
        let cursor = isFullMerge ? 0 : (try await db.serverCursor())
        let mutations = try await db.collectDirtyMutations(includeAllAsInitialSync: cursor == 0)

        // 1. Photos first, so the server has them when it reads the shoes. If one doesn't arrive, all of it waits for
        // the next sync, unless the server won't ever take that photo.
        for shoe in mutations.shoes ?? [] {
            guard let hash = shoe.imageHash, let data = await db.readBlob(hash: hash) else { continue }
            do {
                _ = try await client.uploadBlob(hash: hash, data: data)
            } catch APIError.server(let status, let message) where [400, 413, 415, 422].contains(status) {
                Self.log.error("The server refused the photo \(hash): \(message)")
            }
        }

        // 2. Execute atomic server delta sync.
        var changes = mutations
        // What was deleted while there was no server, or another one, stays on this one: losing it would be worse.
        // Health data has its own way there.
        changes.tombstones = isFullMerge ? nil : mutations.tombstones?.filter {
            ![.activityRun, .activityOther, .dailyMetrics].contains($0.entityType)
        }
        let response = try await client.deltaSync(SyncRequest(
            cursor: cursor, deviceId: deviceId, check: false, includeHealth: true, changes: changes
        ))
        if response.cursor < cursor, response.resetRequired != true {
            // Another database is behind this address now.
            try await forgetServer()
            return try await sync(client: client, deviceId: deviceId, initialMerge: true)
        }

        // 3. Apply incoming Tier 1 + Tier 2 + Tier 3 upserts & tombstones locally. What changed here meanwhile stays,
        // and goes with the next sync.
        try await db.markSent(mutations)
        try await db.applyRemoteSync(
            upserts: response.upserts,
            tombstones: response.tombstones,
            resetFirst: response.resetRequired == true,
            isNewServer: isFullMerge
        )
        try await db.setServerCursor(response.cursor)
        try await db.setSyncMetaString(Self.serverKey, client.baseURL.absoluteString)
        try await db.setSyncMetaString("coach_enabled", response.serverState.coachEnabled ? "1" : "0")
        try await db.setSyncMetaString("data_source", response.serverState.dataSource)
        try await db.setSyncMetaString("onboarding_completed", response.serverState.onboardingCompleted ? "1" : "0")

        // 4. Download any missing shoe photo blobs by SHA-256 hash, also ones that didn't arrive last time.
        for shoe in try await db.listShoeRecords() {
            if let hash = shoe.imageHash, await db.blobURL(hash: hash) == nil, let data = try? await client.downloadBlob(hash: hash) {
                _ = try? await db.saveBlob(data)
            }
        }

        // 5. Recompute derived workout_matches locally.
        try await store.recomputeWorkoutMatches()
        return response
    }
}
