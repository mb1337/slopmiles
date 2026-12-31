import AppIntents
import Foundation
import Observation

/// Owns the connection to a SlopMiles server and coordinates the active sync transport
/// (mutually exclusive: iCloud `CKSyncEngine` when local, or Server `/api/sync` when paired).
///
/// The local App Group SQLite database (`LocalDatabase.shared`) is ALWAYS active — pairing merges
/// with the server without erasing local storage, and disconnecting keeps everything on this device.
@Observable
final class AppModel {
    enum Phase {
        /// No server: local SQLite synced across iPhone & iPad via iCloud CloudKit.
        case local(AppSession)
        /// Signed out of a server (and chose not to continue locally), or sign-in expired.
        case onboarding
        /// Paired with a self-hosted server: local SQLite synced bidirectionally with the server.
        case signedIn(AppSession)
    }

    private(set) var phase: Phase
    /// Server the app last paired with; prefilled when pairing again.
    private(set) var lastServerURL: URL?
    /// Why the app returned to pairing (e.g. a revoked token), shown on the connect screen.
    var signedOutReason: String?
    /// The athlete's own workouts, backed directly by `LocalDatabase` SQLite.
    let library: WorkoutLibrary
    /// Active sync coordinator (`iCloud` vs `Server`).
    let sync: SyncCoordinator
    /// Shows pairing over the app that runs without a server.
    var showsConnect = false
    /// A workout file that was opened from outside the app, or picked in it.
    var openedFile: URL?
    /// A server that accepted auth and has a dry-run sync preview ready for user confirmation.
    private(set) var pendingMove: PendingMove?
    /// Sync merge or disconnect transition is in progress.
    private(set) var isMoving = false
    /// Redeeming a login code or running dry-run sync check.
    private(set) var isPairing = false
    /// True while ConnectView is signing in or merging data and shouldn't be dismissed.
    var isConnectBusy: Bool { isMoving || isPairing }
    /// Pairing link received via `slopmiles://pair?...` deep link, consumed by `ConnectView`.
    var pendingPairing: PairingPayload?

    struct PendingMove {
        fileprivate var client: APIClient
        var host: String { client.baseURL.host() ?? client.baseURL.absoluteString }
        var plannedWorkouts: Int
        var savedWorkouts: Int
        var races: Int
        var shoes: Int
        var courses: Int
        var notesAndCorrections: Int
        var hasVdot: Bool
        var conflicts: [SyncConflict]

        var isEmpty: Bool {
            plannedWorkouts == 0 && savedWorkouts == 0 && races == 0 && shoes == 0
                && courses == 0 && notesAndCorrections == 0 && !hasVdot
        }
    }

    private enum Keys {
        static let serverURL = "serverURL"
        static let authDisabled = "serverAuthDisabled"
    }

    private let defaults: UserDefaults
    private let localStore: LocalTrainingStore
    private let phone: APIClient

    /// Whichever session is active: local (+ iCloud) or paired (+ server).
    var session: AppSession? {
        switch phase {
        case .local(let session), .signedIn(let session): session
        case .onboarding: nil
        }
    }

    init(
        defaults: UserDefaults = .standard,
        library: WorkoutLibrary? = nil,
        localStore: LocalTrainingStore = .shared,
        sync: SyncCoordinator = .shared
    ) {
        self.defaults = defaults
        self.localStore = localStore
        self.phone = APIClient.onThisPhone(localStore)
        self.library = library ?? WorkoutLibrary(db: localStore.db)
        self.sync = sync
        phase = .onboarding

        guard let stored = defaults.string(forKey: Keys.serverURL), let url = URL(string: stored) else {
            let localSession = makeSession(client: phone)
            phase = .local(localSession)
            Task { await sync.configure(transport: .icloud) }
            return
        }
        lastServerURL = url
        let token = Keychain.token(for: url)
        if token != nil || defaults.bool(forKey: Keys.authDisabled) {
            let serverClient = APIClient(baseURL: url, token: token)
            let signedInSession = makeSession(client: serverClient)
            phase = .signedIn(signedInSession)
            Task { await sync.configure(transport: .server(url), serverClient: serverClient) }
        }
    }

    // MARK: Pairing

    /// Step 1: `GET /api/meta` to confirm the address is a compatible SlopMiles server.
    func discover(_ input: String) async throws -> (URL, ServerMeta) {
        guard let url = APIClient.normalizeServerURL(input) else { throw APIError.invalidServerURL }
        let meta = try await APIClient(baseURL: url, token: nil).meta()
        try APIClient.validate(meta)
        return (url, meta)
    }

    /// The code itself, or the `code` parameter of a pasted login link (`extractCodeFromInput`).
    nonisolated static func loginCode(from input: String) -> String {
        let trimmed = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.lowercased().hasPrefix("http") || trimmed.contains("code="),
           let components = URLComponents(string: trimmed.contains("://") || trimmed.hasPrefix("/") || trimmed.hasPrefix("?") ? trimmed : "?" + trimmed),
           let param = components.queryItems?.first(where: { $0.name == "code" })?.value?
               .trimmingCharacters(in: .whitespacesAndNewlines),
           !param.isEmpty {
            return param
        }
        return trimmed
    }

    /// Step 2: redeem a one-time login code (`npm run auth:link`) for a bearer token.
    /// If local SQLite already has training data, previews the merge via `POST /api/sync { check: true }`
    /// before switching transports from iCloud to the server (never erasing local SQLite).
    func pair(serverURL: URL, meta: ServerMeta, code: String, deviceName: String) async throws {
        guard !isPairing, !isMoving else { return }
        cancelMove()
        isPairing = true
        defer { isPairing = false }
        var token: String?
        if meta.authRequired {
            let trimmed = Self.loginCode(from: code)
            guard !trimmed.isEmpty else {
                throw APIError.server(status: 400, message: String(localized: "Enter the login code printed by `npm run auth:link`."))
            }
            let response = try await APIClient(baseURL: serverURL, token: nil)
                .redeemToken(code: trimmed, deviceName: deviceName)
            token = response.token
        }

        let client = APIClient(baseURL: serverURL, token: token)
        // Back to the server this device last synced with: only the changes go back and forth.
        var isLocal = false
        if case .local = phase { isLocal = true }
        if !isLocal, await sync.knowsServer(client) {
            do {
                try await finishPairing(with: client, initialMerge: false)
            } catch {
                if token != nil { try? await client.logout() }
                throw error
            }
            return
        }
        /// The athlete closed the connect screen while this was on its way.
        var wasDismissed: Bool { isLocal && !showsConnect }

        do {
            let localBatch = try await localStore.db.collectDirtyMutations(includeAllAsInitialSync: true)
            let preview = PendingMove(
                client: client,
                plannedWorkouts: localBatch.plannedWorkouts?.count ?? 0,
                savedWorkouts: localBatch.savedWorkouts?.count ?? 0,
                races: localBatch.races?.count ?? 0,
                shoes: localBatch.shoes?.count ?? 0,
                courses: localBatch.courses?.count ?? 0,
                notesAndCorrections: (localBatch.runNotes?.count ?? 0) + (localBatch.runCorrections?.count ?? 0),
                hasVdot: !(localBatch.vdotEntries?.isEmpty ?? true),
                conflicts: try await sync.previewServerPair(client: client).conflicts
            )
            if !preview.isEmpty {
                guard !wasDismissed else {
                    if token != nil { try? await client.logout() }
                    return
                }
                pendingMove = preview
                return
            }
        } catch {
            if token != nil { try? await client.logout() }
            throw error
        }

        guard !wasDismissed else {
            if token != nil { try? await client.logout() }
            return
        }
        do {
            try await finishPairing(with: client, initialMerge: true)
        } catch {
            if token != nil { try? await client.logout() }
            throw error
        }
    }

    /// Step 3: confirms merging local SQLite with the server and switching transport from iCloud -> Server.
    func confirmMove() async throws {
        guard let move = pendingMove, !isMoving else { return }
        isMoving = true
        defer { isMoving = false }
        try await finishPairing(with: move.client, initialMerge: true)
        pendingMove = nil
    }

    /// Stays on local SQLite + iCloud, and revokes the temporary server token.
    func cancelMove() {
        guard let move = pendingMove, !isMoving else { return }
        pendingMove = nil
        if move.client.token != nil { Task { try? await move.client.logout() } }
    }

    private func finishPairing(with client: APIClient, initialMerge: Bool) async throws {
        if let token = client.token {
            guard Keychain.setToken(token, for: client.baseURL) else {
                throw APIError.server(status: 0, message: String(localized: "Couldn't save the token to the Keychain."))
            }
        }
        if initialMerge {
            do {
                try await sync.transitionToServer(client: client)
            } catch {
                // Still on what it was, so the athlete can try again.
                Keychain.deleteToken(for: client.baseURL)
                throw error
            }
        } else {
            await sync.configure(transport: .server(client.baseURL), serverClient: client)
            _ = await sync.syncNow()
        }
        defaults.set(client.baseURL.absoluteString, forKey: Keys.serverURL)
        defaults.set(client.token == nil, forKey: Keys.authDisabled)
        lastServerURL = client.baseURL
        signedOutReason = nil
        showsConnect = false
        if case .local(let session) = phase {
            let keepHealthDelivery = session.health.isEnabled
            session.stop(keepHealthBackgroundDelivery: keepHealthDelivery)
            await session.watch.finishUpdates()
            HealthSyncController.carryOver(from: phone.baseURL, to: client.baseURL, defaults: defaults)
            WatchWorkoutController.carryOver(from: phone.baseURL, to: client.baseURL, defaults: defaults)
            // The server sends APNs reminders from here on.
            await LocalReminders.replace(with: [])
        }
        phase = .signedIn(makeSession(client: client))
    }

    /// Goes on with local SQLite + iCloud from the connect screen.
    func useWithoutServer() {
        guard case .onboarding = phase else { return }
        defaults.removeObject(forKey: Keys.serverURL)
        signedOutReason = nil
        if let lastServerURL {
            HealthSyncController.carryOver(from: lastServerURL, to: phone.baseURL, defaults: defaults)
            WatchWorkoutController.carryOver(from: lastServerURL, to: phone.baseURL, defaults: defaults)
        }
        phase = .local(makeSession(client: phone))
        // iCloud hasn't seen what changed while there was a server.
        Task { await sync.transitionBackToICloud() }
    }

    // MARK: Sign-out

    /// Revokes the token on the server (best effort) and forgets credentials.
    func signOut(clearLocalData: Bool = false) async {
        await leaveServer()
        if clearLocalData {
            try? await localStore.db.eraseAllData(preserveSettings: false)
            await library.reloadFromDatabase()
        }
        await sync.configure(transport: .none)
        forgetCredentials()
        phase = .onboarding
        signedOutReason = nil
    }

    /// Disconnects from the server while keeping the local SQLite database intact and switching back to iCloud sync.
    /// Instant and works even if the server is currently unreachable.
    func signOutKeepingCopy() async throws {
        guard case .signedIn(let session) = phase, !isMoving else { return }
        isMoving = true
        defer { isMoving = false }
        // Best-effort final sync before leaving the server.
        _ = await sync.syncNow()
        let keepHealthDelivery = session.health.isEnabled
        await leaveServer(keepHealthBackgroundDelivery: keepHealthDelivery)
        HealthSyncController.carryOver(from: session.client.baseURL, to: phone.baseURL, defaults: defaults)
        WatchWorkoutController.carryOver(from: session.client.baseURL, to: phone.baseURL, defaults: defaults)
        forgetCredentials()
        defaults.removeObject(forKey: Keys.serverURL)
        signedOutReason = nil
        await sync.transitionBackToICloud()
        phase = .local(makeSession(client: phone))
    }

    private func leaveServer(keepHealthBackgroundDelivery: Bool = false) async {
        guard case .signedIn(let session) = phase else { return }
        session.stop(keepHealthBackgroundDelivery: keepHealthBackgroundDelivery)
        await session.watch.finishUpdates()
        await session.push.unregisterForSignOut()
        if session.client.token != nil { try? await session.client.logout() }
    }

    /// Signs out of the current server and hands a scanned pairing link to `ConnectView`.
    func signOutAndPair(_ payload: PairingPayload) async {
        await signOut()
        pendingPairing = payload
    }

    private func handleAuthLost() {
        if case .signedIn(let session) = phase {
            session.stop()
            session.push.forgetRegistration()
        }
        Task { await sync.configure(transport: .none) }
        forgetCredentials()
        phase = .onboarding
        signedOutReason = APIError.authRequired.errorDescription
    }

    private func forgetCredentials() {
        if let url = lastServerURL { Keychain.deleteToken(for: url) }
        defaults.removeObject(forKey: Keys.authDisabled)
        WidgetSync.clear()
        SlopMilesShortcuts.updateAppShortcutParameters()
    }

    private func makeSession(client: APIClient) -> AppSession {
        let session = AppSession(client: client, library: library, localStore: localStore, sync: sync) { [weak self] in
            self?.handleAuthLost()
        }
        if session.isLocal {
            Task { await session.startHealth() }
        } else {
            session.health.start()
        }
        return session
    }
}
