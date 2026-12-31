import CloudKit
import Foundation
import OSLog
import UIKit

/// Private CloudKit sync backend powered by Apple's `CKSyncEngine` for seamless iPhone <-> iPad sync
/// without requiring a self-hosted server.
///
/// Architecture:
/// - `TrainingZone` (bidirectional): Tier 1 user-authored training records (`PlannedWorkout`,
///   `SavedWorkout`, `Shoe` + `CKAsset` photo, `Course`, `Race`, `VdotEntry`, `RunShoe`, `RunNote`,
///   `RunCorrection`, `AthleteSettings`) plus `SyncNotice` (notifies iPad if iPhone moved to a server).
/// - `TelemetryZone` (single-writer: iPhone -> iPad): lightweight `ActivityRun`, `ActivityOther`, and
///   `DailyMetrics` summaries (~300 KB total for years of history; GPS routes & 1 Hz series stay
///   strictly in Apple Health).
actor CloudKitSyncBackend {
    static let trainingZoneID = CKRecordZone.ID(zoneName: "TrainingZone", ownerName: CKCurrentUserDefaultName)
    static let telemetryZoneID = CKRecordZone.ID(zoneName: "TelemetryZone", ownerName: CKCurrentUserDefaultName)
    static let syncNoticeRecordName = "moved-to-server"

    private static let log = Logger(subsystem: "app.slopmiles.ios", category: "cloudkit")
    private static let stateMetaKey = "cloudkit_engine_state_v1"

    private let store: LocalTrainingStore
    private let db: LocalDatabase
    private let containerID: String
    private var engine: CKSyncEngine?
    /// The start that's under way, which everyone else who wants one waits for.
    private var starting: Task<Void, any Error>?
    /// Counts the stops, so a start that was under way then doesn't finish.
    private var stops = 0
    private var delegateProxy: DelegateProxy?
    private var onRemoteChangesApplied: (@Sendable () -> Void)?
    private var onMovedToServerNotice: (@Sendable (SyncMovedToServerNotice?) -> Void)?

    private let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return e
    }()
    private let decoder = JSONDecoder()

    init(
        store: LocalTrainingStore = .shared,
        containerID: String = AppGroupContainer.cloudKitContainerIdentifier
    ) {
        self.store = store
        self.db = store.db
        self.containerID = containerID
    }

    func setCallbacks(
        onRemoteChangesApplied: (@Sendable () -> Void)?,
        onMovedToServerNotice: (@Sendable (SyncMovedToServerNotice?) -> Void)?
    ) {
        self.onRemoteChangesApplied = onRemoteChangesApplied
        self.onMovedToServerNotice = onMovedToServerNotice
    }

    /// True if iCloud account is available on this device.
    func isAccountAvailable() async -> Bool {
        let container = CKContainer(identifier: containerID)
        let status = (try? await container.accountStatus()) ?? .noAccount
        return status == .available
    }

    /// Whether there's an iCloud account to sync with.
    var isRunning: Bool { engine != nil }

    /// Without an iCloud account it stays stopped, which isn't an error.
    func start() async throws {
        guard engine == nil else { return }
        if let starting { return try await starting.value }
        let stopsBefore = stops
        let task = Task { try await launch(unlessStoppedSince: stopsBefore) }
        starting = task
        defer { if stops == stopsBefore { starting = nil } }
        try await task.value
    }

    private func launch(unlessStoppedSince stopsBefore: Int) async throws {
        guard await isAccountAvailable() else {
            Self.log.notice("iCloud account unavailable; CloudKit sync idle.")
            return
        }
        let container = CKContainer(identifier: containerID)
        let database = container.privateCloudDatabase
        let savedState: CKSyncEngine.State.Serialization? = try await {
            guard let data = try await db.syncMetaBlob(Self.stateMetaKey) else { return nil }
            return try? JSONDecoder().decode(CKSyncEngine.State.Serialization.self, from: data)
        }()
        guard stops == stopsBefore, engine == nil else { return }

        let proxy = DelegateProxy(backend: self)
        self.delegateProxy = proxy
        let config = CKSyncEngine.Configuration(
            database: database,
            stateSerialization: savedState,
            delegate: proxy
        )
        let syncEngine = CKSyncEngine(config)
        self.engine = syncEngine

        enqueueZones()
        await enqueueDirtyChanges(includeAll: savedState == nil)
    }

    /// Ensures both custom zones exist on the private database.
    private func enqueueZones() {
        engine?.state.add(pendingDatabaseChanges: [
            .saveZone(CKRecordZone(zoneID: Self.trainingZoneID)),
            .saveZone(CKRecordZone(zoneID: Self.telemetryZoneID)),
        ])
    }

    func stop() {
        stops += 1
        starting = nil
        engine = nil
        delegateProxy = nil
    }

    /// Enqueues local dirty Tier 1 changes (and Tier 2 summaries on the HealthKit writer device)
    /// into `CKSyncEngine`'s pending change queue.
    func enqueueDirtyChanges(includeAll: Bool = false) async {
        guard let engine else { return }
        do {
            let batch = try await db.collectDirtyMutations(includeAllAsInitialSync: includeAll)
            var pending: [CKSyncEngine.PendingRecordZoneChange] = []

            for item in batch.plannedWorkouts ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .plannedWorkout, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.savedWorkouts ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .savedWorkout, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.shoes ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .shoe, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.courses ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .course, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.races ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .race, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.vdotEntries ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .vdotEntry, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.runShoes ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .runShoe, id: item.runId, zone: Self.trainingZoneID)))
            }
            for item in batch.runNotes ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .runNote, id: item.id, zone: Self.trainingZoneID)))
            }
            for item in batch.runCorrections ?? [] {
                pending.append(.saveRecord(Self.recordID(type: .runCorrection, id: item.runId, zone: Self.trainingZoneID)))
            }
            if let settings = batch.settings, !settings.isEmpty {
                pending.append(.saveRecord(Self.recordID(type: .athleteSettings, id: "default", zone: Self.trainingZoneID)))
            }
            for tomb in batch.tombstones ?? [] {
                pending.append(.deleteRecord(Self.recordID(forDeleted: tomb)))
            }

            // Single-writer TelemetryZone: only the primary HealthKit device (iPhone, or iPad if sole device) pushes lightweight summaries.
            if await isTelemetryWriter() {
                let telemetry = try await db.collectDirtyTelemetry(includeAll: includeAll)
                for run in telemetry.runs {
                    pending.append(.saveRecord(Self.recordID(type: .activityRun, id: run.id, zone: Self.telemetryZoneID)))
                }
                for other in telemetry.others {
                    pending.append(.saveRecord(Self.recordID(type: .activityOther, id: other.workout.id, zone: Self.telemetryZoneID)))
                }
                for day in telemetry.daily {
                    pending.append(.saveRecord(Self.recordID(type: .dailyMetrics, id: "\(day.source):\(day.metrics.date)", zone: Self.telemetryZoneID)))
                }
            }

            if !pending.isEmpty {
                engine.state.add(pendingRecordZoneChanges: pending)
            }
        } catch {
            Self.log.error("Failed collecting dirty CloudKit changes: \(error.localizedDescription)")
        }
    }

    /// False when there's no iCloud account to sync with.
    func syncNow() async throws -> Bool {
        if engine == nil { try await start() }
        guard let engine else { return false }
        await enqueueDirtyChanges(includeAll: false)
        try await engine.sendChanges()
        try await engine.fetchChanges()
        return true
    }

    /// For coming back from a server, before the next start.
    func queueMissedDeletions() async throws {
        try await db.queueDeletionsICloudMissed(includingHealth: await isTelemetryWriter())
    }

    /// Writes a small notice record to `TrainingZone` when this device connects to a self-hosted server,
    /// so an iPad on iCloud prompts the user to pair instead of silently diverging.
    func publishMovedToServerNotice(host: String, deviceName: String) async {
        guard await isAccountAvailable() else { return }
        let container = CKContainer(identifier: containerID)
        let database = container.privateCloudDatabase
        let recordID = CKRecord.ID(recordName: Self.syncNoticeRecordName, zoneID: Self.trainingZoneID)
        let notice = SyncMovedToServerNotice(host: host, deviceName: deviceName, movedAt: LocalDatabase.isoNow())
        do {
            let zone = CKRecordZone(zoneID: Self.trainingZoneID)
            _ = try? await database.save(zone)
            let record = (try? await database.record(for: recordID)) ?? CKRecord(recordType: "SyncNotice", recordID: recordID)
            if let data = try? encoder.encode(notice) {
                record["payload"] = String(decoding: data, as: UTF8.self)
            }
            record["updatedAt"] = notice.movedAt
            _ = try await database.save(record)
        } catch {
            Self.log.warning("Could not write server handoff notice to CloudKit: \(error.localizedDescription)")
        }
    }

    /// Clears the server handoff notice if the user returns to iCloud sync.
    func clearMovedToServerNotice() async {
        guard await isAccountAvailable() else { return }
        let recordID = CKRecord.ID(recordName: Self.syncNoticeRecordName, zoneID: Self.trainingZoneID)
        _ = try? await CKContainer(identifier: containerID).privateCloudDatabase.deleteRecord(withID: recordID)
        try? await db.setSyncMetaString("moved_to_server_json", nil)
        onMovedToServerNotice?(nil)
    }

    // MARK: - Single-Writer Telemetry Ownership

    private func isTelemetryWriter() async -> Bool {
        let isPhone = await MainActor.run { UIDevice.current.userInterfaceIdiom == .phone }
        if isPhone { return true }
        // On iPad, only write telemetry if no iPhone has written to TelemetryZone.
        return (try? await db.syncMetaString("telemetry_writer_is_phone")) != "1"
    }

    // MARK: - CKSyncEngine Event Handling

    fileprivate func handle(event: CKSyncEngine.Event) async {
        switch event {
        case .stateUpdate(let update):
            if let data = try? JSONEncoder().encode(update.stateSerialization) {
                try? await db.setSyncMetaBlob(Self.stateMetaKey, data)
            }

        case .accountChange(let change):
            switch change.changeType {
            case .signOut:
                try? await db.setSyncMetaBlob(Self.stateMetaKey, nil)
                Self.log.notice("Signed out of iCloud; reset CloudKit sync token.")
            case .switchAccounts:
                // Training belongs to the device's athlete, so the new account gets all of it.
                try? await db.setSyncMetaBlob(Self.stateMetaKey, nil)
                try? await db.forgetCloudKitRecords()
                onMovedToServerNotice?(nil)
                enqueueZones()
                await enqueueDirtyChanges(includeAll: true)
                Self.log.notice("iCloud account switched; sending everything to the new one.")
            case .signIn:
                await enqueueDirtyChanges(includeAll: true)
            @unknown default:
                break
            }

        case .fetchedRecordZoneChanges(let fetched):
            await applyFetchedChanges(fetched)

        case .sentRecordZoneChanges(let sent):
            await handleSentChanges(sent)

        case .fetchedDatabaseChanges(let dbChanges):
            for deletion in dbChanges.deletions where deletion.zoneID == Self.trainingZoneID || deletion.zoneID == Self.telemetryZoneID {
                Self.log.notice("CloudKit zone deleted remotely: \(deletion.zoneID.zoneName)")
            }

        case .willFetchChanges, .didFetchChanges, .willSendChanges, .didSendChanges,
             .sentDatabaseChanges, .willFetchRecordZoneChanges, .didFetchRecordZoneChanges:
            break

        @unknown default:
            break
        }
    }

    fileprivate func nextBatch(context: CKSyncEngine.SendChangesContext) async -> CKSyncEngine.RecordZoneChangeBatch? {
        guard let engine else { return nil }
        let scope = context.options.scope
        let pending = engine.state.pendingRecordZoneChanges.filter { scope.contains($0) }
        guard !pending.isEmpty else { return nil }

        return await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: pending) { recordID in
            if let record = await self.buildRecord(for: recordID) { return record }
            // Deleted here since. If it only couldn't be read, it's still marked as not sent, and queued again.
            engine.state.remove(pendingRecordZoneChanges: [.saveRecord(recordID)])
            return nil
        }
    }

    // MARK: - Record Building & Applying

    private func buildRecord(for recordID: CKRecord.ID) async -> CKRecord? {
        guard let (entityType, entityID) = Self.parseRecordID(recordID) else { return nil }
        let recordType = Self.ckRecordType(for: entityType)
        let record = await baseRecord(zone: recordID.zoneID.zoneName, recordType: recordType, recordID: recordID)

        do {
            switch entityType {
            case .plannedWorkout:
                guard let item = try await db.plannedWorkout(id: entityID) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt

            case .savedWorkout:
                guard let item = try await db.listSavedWorkouts().first(where: { $0.id == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt

            case .shoe:
                guard let item = try await db.shoeRecord(id: entityID) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt
                if let hash = item.imageHash, let fileURL = await db.blobURL(hash: hash) {
                    record["photoAsset"] = CKAsset(fileURL: fileURL)
                    record["imageHash"] = hash
                } else {
                    record["photoAsset"] = nil
                    record["imageHash"] = nil
                }

            case .course:
                guard let item = try await db.listCourses().first(where: { $0.id == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt

            case .race:
                guard let item = try await db.listRaces().first(where: { $0.id == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt ?? item.createdAt

            case .vdotEntry:
                guard let item = try await db.listVdotEntries(limit: 500).first(where: { $0.id == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.recordedAt

            case .runShoe:
                guard let item = try await db.listRunShoes().first(where: { $0.runId == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.assignedAt

            case .runNote:
                guard let item = try await db.listRunNotes().first(where: { $0.id == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt

            case .runCorrection:
                guard let item = try await db.listRunCorrections().first(where: { $0.runId == entityID }) else { return nil }
                record["payload"] = try encodeString(item)
                record["updatedAt"] = item.updatedAt

            case .athleteSettings:
                let settings = try await db.loadSyncedSettings()
                guard !settings.isEmpty else { return nil }
                record["payload"] = try encodeString(settings)
                record["updatedAt"] = LocalDatabase.isoNow()

            case .activityRun:
                guard let (run, updatedAt) = try await db.telemetryRun(id: entityID) else { return nil }
                record["payload"] = try encodeString(run)
                record["writerIsPhone"] = (await MainActor.run { UIDevice.current.userInterfaceIdiom == .phone }) ? 1 : 0
                record["updatedAt"] = updatedAt

            case .activityOther:
                guard let rec = try await db.telemetryOther(id: entityID) else { return nil }
                record["payload"] = try encodeString(rec)
                record["updatedAt"] = rec.updatedAt

            case .dailyMetrics:
                let parts = entityID.split(separator: ":", maxSplits: 1).map(String.init)
                guard parts.count == 2 else { return nil }
                guard let rec = try await db.telemetryDay(source: parts[0], date: parts[1]) else { return nil }
                record["payload"] = try encodeString(rec)
                record["updatedAt"] = rec.updatedAt

            default:
                return nil
            }
            return record
        } catch {
            Self.log.error("Failed building CKRecord \(recordID.recordName): \(error.localizedDescription)")
            return nil
        }
    }

    private func applyFetchedChanges(_ fetched: CKSyncEngine.Event.FetchedRecordZoneChanges) async {
        var batch = SyncEntityBatch()
        var tombstones: [SyncTombstone] = []
        var anyApplied = false

        for mod in fetched.modifications {
            let record = mod.record
            if record.recordType == "SyncNotice", record.recordID.recordName == Self.syncNoticeRecordName {
                if let json = record["payload"] as? String,
                   let data = json.data(using: .utf8),
                   let notice = try? decoder.decode(SyncMovedToServerNotice.self, from: data) {
                    try? await db.setSyncMetaString("moved_to_server_json", json)
                    onMovedToServerNotice?(notice)
                }
                continue
            }

            // Persist encoded CKRecord system fields for conflict resolution.
            await saveSystemFields(of: record)

            if await read(record, into: &batch) { anyApplied = true }
        }

        for del in fetched.deletions {
            if del.recordID.recordName == Self.syncNoticeRecordName {
                try? await db.setSyncMetaString("moved_to_server_json", nil)
                onMovedToServerNotice?(nil)
                continue
            }
            if let (entityType, entityID) = Self.parseRecordID(del.recordID) {
                // iCloud doesn't say when it was deleted. An edit that still has to be sent wins, and any other row goes.
                tombstones.append(SyncTombstone(entityType: entityType, entityId: entityID, deletedAt: ""))
                await forgetSystemFields(of: del.recordID, type: del.recordType)
                anyApplied = true
            }
        }

        if anyApplied {
            do {
                try await db.applyRemoteSync(upserts: batch, tombstones: tombstones, resetFirst: false)
                try await store.recomputeWorkoutMatches()
                onRemoteChangesApplied?()
            } catch {
                Self.log.error("Failed applying CloudKit batch locally: \(error.localizedDescription)")
            }
        }
    }

    /// Adds what a record holds. False when there's nothing in it that this version reads.
    private func read(_ record: CKRecord, into batch: inout SyncEntityBatch) async -> Bool {
        guard let (entityType, _) = Self.parseRecordID(record.recordID),
              let json = record["payload"] as? String,
              let data = json.data(using: .utf8) else { return false }

        switch entityType {
        case .plannedWorkout:
            if let item = try? decoder.decode(SyncPlannedWorkout.self, from: data) { batch.plannedWorkouts.append(item); return true }
        case .savedWorkout:
            if let item = try? decoder.decode(SavedWorkout.self, from: data) { batch.savedWorkouts.append(item); return true }
        case .shoe:
            if let item = try? decoder.decode(SyncShoeRecord.self, from: data) {
                if let asset = record["photoAsset"] as? CKAsset, let url = asset.fileURL, let bytes = try? Data(contentsOf: url) {
                    _ = try? await db.saveBlob(bytes)
                }
                batch.shoes.append(item)
                return true
            }
        case .course:
            if let item = try? decoder.decode(MeasuredCourse.self, from: data) { batch.courses.append(item); return true }
        case .race:
            if let item = try? decoder.decode(RaceEvent.self, from: data) { batch.races.append(item); return true }
        case .vdotEntry:
            if let item = try? decoder.decode(VdotHistoryEntry.self, from: data) { batch.vdotEntries.append(item); return true }
        case .runShoe:
            if let item = try? decoder.decode(SyncRunShoeAssignment.self, from: data) { batch.runShoes.append(item); return true }
        case .runNote:
            if let item = try? decoder.decode(RunNote.self, from: data) { batch.runNotes.append(item); return true }
        case .runCorrection:
            if let item = try? decoder.decode(SyncRunCorrection.self, from: data) { batch.runCorrections.append(item); return true }
        case .athleteSettings:
            if let settings = try? decoder.decode(SyncedSettingsPayload.self, from: data) { batch.settings = settings; return true }
        case .activityRun:
            if (record["writerIsPhone"] as? Int) == 1 {
                try? await db.setSyncMetaString("telemetry_writer_is_phone", "1")
            }
            if let run = try? decoder.decode(SyncedRun.self, from: data) { batch.activityRuns.append(run); return true }
        case .activityOther:
            if let other = try? decoder.decode(SyncOtherActivityRecord.self, from: data) { batch.activityOthers.append(other); return true }
        case .dailyMetrics:
            if let day = try? decoder.decode(SyncDailyMetricsRecord.self, from: data) { batch.dailyMetrics.append(day); return true }
        default:
            break
        }
        return false
    }

    /// Only what iCloud confirmed is clean, and only in the version it got. The rest goes with a later sync.
    private func handleSentChanges(_ sent: CKSyncEngine.Event.SentRecordZoneChanges) async {
        for saved in sent.savedRecords {
            await saveSystemFields(of: saved)
            guard let (entityType, entityID) = Self.parseRecordID(saved.recordID) else { continue }
            if saved.recordID.zoneID == Self.telemetryZoneID {
                try? await db.markTelemetrySent(entityType, id: entityID, updatedAt: saved["updatedAt"] as? String ?? "")
            } else {
                var batch = SyncEntityBatch()
                guard await read(saved, into: &batch) else { continue }
                try? await db.markSent(SyncMutationBatch(batch))
            }
        }

        for recordID in sent.deletedRecordIDs { await finishDeletion(recordID) }
        for (recordID, error) in sent.failedRecordDeletes {
            // It was never there, or another device deleted it.
            if error.code == .unknownItem || error.code == .zoneNotFound {
                await finishDeletion(recordID)
            } else {
                Self.log.error("CloudKit record deletion failed (\(recordID.recordName)): \(error.localizedDescription)")
            }
        }

        for failed in sent.failedRecordSaves {
            let recordID = failed.record.recordID
            switch failed.error.code {
            case .serverRecordChanged:
                guard let serverRecord = failed.error.serverRecord else { continue }
                await saveSystemFields(of: serverRecord)
                if Self.parseRecordID(recordID)?.0 == .athleteSettings {
                    // One record has all settings, each with its own time: merge them before sending it again.
                    var batch = SyncEntityBatch()
                    if await read(serverRecord, into: &batch) {
                        try? await db.applyRemoteSync(upserts: batch, tombstones: [])
                        onRemoteChangesApplied?()
                    }
                } else if (failed.record["updatedAt"] as? String ?? "") <= (serverRecord["updatedAt"] as? String ?? "") {
                    // The other device's edit is newer, and is fetched next.
                    continue
                }
                engine?.state.add(pendingRecordZoneChanges: [.saveRecord(recordID)])
            case .unknownItem:
                // Deleted on another device, but edited here since: it's a new record.
                await forgetSystemFields(of: recordID, type: failed.record.recordType)
                engine?.state.add(pendingRecordZoneChanges: [.saveRecord(recordID)])
            case .zoneNotFound, .userDeletedZone:
                await forgetSystemFields(of: recordID, type: failed.record.recordType)
                engine?.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: recordID.zoneID))])
                engine?.state.add(pendingRecordZoneChanges: [.saveRecord(recordID)])
            default:
                Self.log.error("CloudKit record save failed (\(recordID.recordName)): \(failed.error.localizedDescription)")
            }
        }
    }

    private func finishDeletion(_ recordID: CKRecord.ID) async {
        guard let (entityType, entityID) = Self.parseRecordID(recordID) else { return }
        await forgetSystemFields(of: recordID, type: Self.ckRecordType(for: entityType))
        try? await db.markDeletionSent(entityType, id: entityID)
    }

    /// CloudKit compares these to notice that another device changed the record.
    private func saveSystemFields(of record: CKRecord) async {
        guard let data = Self.encodeSystemFields(of: record) else { return }
        try? await db.saveCloudKitSystemFields(
            zone: record.recordID.zoneID.zoneName, recordType: record.recordType, recordName: record.recordID.recordName, data: data
        )
    }

    private func forgetSystemFields(of recordID: CKRecord.ID, type: String) async {
        try? await db.deleteCloudKitSystemFields(zone: recordID.zoneID.zoneName, recordType: type, recordName: recordID.recordName)
    }

    // MARK: - Helpers

    private func baseRecord(zone: String, recordType: String, recordID: CKRecord.ID) async -> CKRecord {
        if let meta = try? await db.cloudKitSystemFields(zone: zone, recordType: recordType, recordName: recordID.recordName),
           let coder = try? NSKeyedUnarchiver(forReadingFrom: meta) {
            coder.requiresSecureCoding = true
            defer { coder.finishDecoding() }
            if let restored = CKRecord(coder: coder) { return restored }
        }
        return CKRecord(recordType: recordType, recordID: recordID)
    }

    private static func encodeSystemFields(of record: CKRecord) -> Data? {
        let archiver = NSKeyedArchiver(requiringSecureCoding: true)
        record.encodeSystemFields(with: archiver)
        archiver.finishEncoding()
        return archiver.encodedData
    }

    private static func recordID(type: SyncEntityType, id: String, zone: CKRecordZone.ID) -> CKRecord.ID {
        CKRecord.ID(recordName: "\(type.rawValue)|\(id)", zoneID: zone)
    }

    /// Activities are in their own zone, by an ID without the source that their tombstone has.
    private static func recordID(forDeleted tomb: SyncTombstone) -> CKRecord.ID {
        switch tomb.entityType {
        case .activityRun, .activityOther:
            let id = tomb.entityId.split(separator: ":", maxSplits: 1).last.map(String.init) ?? tomb.entityId
            return recordID(type: tomb.entityType, id: id, zone: telemetryZoneID)
        case .dailyMetrics: return recordID(type: tomb.entityType, id: tomb.entityId, zone: telemetryZoneID)
        default: return recordID(type: tomb.entityType, id: tomb.entityId, zone: trainingZoneID)
        }
    }

    private static func parseRecordID(_ recordID: CKRecord.ID) -> (SyncEntityType, String)? {
        let parts = recordID.recordName.split(separator: "|", maxSplits: 1).map(String.init)
        guard parts.count == 2, let type = SyncEntityType(rawValue: parts[0]) else { return nil }
        return (type, parts[1])
    }

    private static func ckRecordType(for entityType: SyncEntityType) -> String {
        switch entityType {
        case .plannedWorkout: "PlannedWorkout"
        case .savedWorkout: "SavedWorkout"
        case .shoe: "Shoe"
        case .course: "Course"
        case .race: "Race"
        case .vdotEntry: "VdotEntry"
        case .runShoe: "RunShoe"
        case .runNote: "RunNote"
        case .runCorrection: "RunCorrection"
        case .athleteSettings: "AthleteSettings"
        case .activityRun: "ActivityRun"
        case .activityOther: "ActivityOther"
        case .dailyMetrics: "DailyMetrics"
        default: "SyncRecord"
        }
    }

    private func encodeString<T: Encodable>(_ value: T) throws -> String {
        String(decoding: try encoder.encode(value), as: UTF8.self)
    }

    private final class DelegateProxy: NSObject, CKSyncEngineDelegate, @unchecked Sendable {
        weak var backend: CloudKitSyncBackend?
        init(backend: CloudKitSyncBackend) { self.backend = backend }

        func handleEvent(_ event: CKSyncEngine.Event, syncEngine: CKSyncEngine) async {
            await backend?.handle(event: event)
        }

        func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext, syncEngine: CKSyncEngine) async -> CKSyncEngine.RecordZoneChangeBatch? {
            await backend?.nextBatch(context: context)
        }
    }
}
