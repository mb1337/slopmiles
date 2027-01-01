import Foundation

/// Who uploads go to. Kept in the Keychain, on this iPhone only.
nonisolated struct StravaAccount: Codable, Sendable, Equatable {
    var accessToken: String
    var refreshToken: String
    var expiresAt: Date
    var athleteID: String?
    var athleteName: String?
}

nonisolated enum StravaError: LocalizedError, Equatable {
    /// The athlete removed SlopMiles on Strava, or the tokens are no longer good.
    case signedOut
    case denied
    case noUploadPermission
    case rateLimited
    case unavailable
    /// Strava won't take this workout.
    case refused(String)

    var errorDescription: String? {
        switch self {
        case .signedOut: String(localized: "Strava is no longer connected. Connect it again to go on uploading.")
        case .denied: String(localized: "SlopMiles wasn't allowed to connect to Strava.")
        case .noUploadPermission: String(localized: "SlopMiles needs permission to upload activities. Connect again and leave that box checked.")
        case .rateLimited: String(localized: "Strava is taking no more uploads from SlopMiles for now. It tries again later.")
        case .unavailable: String(localized: "Strava isn't available right now. SlopMiles tries again later.")
        case .refused(let message): message
        }
    }
}

/// Uploads to Strava, and signs in through the service that holds the app's client secret (`strava-auth/`).
/// It only ever asks to write: nothing of the athlete's is read from Strava.
nonisolated struct StravaAPI: Sendable {
    static let scope = "activity:write"
    static let callbackScheme = "slopmiles"

    /// The sign-in service's host, over HTTPS. Also the callback domain of the Strava app.
    let authHost: String
    var session: URLSession = .shared

    /// `SlopMilesStravaAuthHost` in Info.plist. Nil in a build without one, which then has no Strava.
    static var configuredHost: String? {
        (Bundle.main.object(forInfoDictionaryKey: "SlopMilesStravaAuthHost") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty
    }

    // MARK: Signing in

    private struct Config: Decodable { var clientId: String }

    private struct Tokens: Decodable {
        struct Athlete: Decodable {
            var id: String
            var name: String
        }

        var accessToken: String
        var refreshToken: String
        var expiresAt: Double
        var athlete: Athlete?
    }

    /// Strava's sign-in page. `state` comes back with the answer, so that it's known to be for this request.
    func signInURL(state: String) async throws -> URL {
        let config = try JSONDecoder().decode(Config.self, from: try await auth("config", body: nil))
        var components = URLComponents(string: "https://www.strava.com/oauth/mobile/authorize")!
        components.queryItems = [
            .init(name: "client_id", value: config.clientId),
            .init(name: "redirect_uri", value: "\(Self.callbackScheme)://\(authHost)/strava"),
            .init(name: "response_type", value: "code"),
            .init(name: "approval_prompt", value: "auto"),
            .init(name: "scope", value: Self.scope),
            .init(name: "state", value: state),
        ]
        return components.url!
    }

    /// The one-time code in what Strava sent back.
    static func code(from callback: URL, state: String) throws -> String {
        let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        guard value("state") == state, value("error") == nil, let code = value("code")?.nonEmpty else { throw StravaError.denied }
        // The athlete can uncheck what an app asks for.
        let granted = (value("scope") ?? "").split { $0 == "," || $0 == " " || $0 == "+" }
        guard granted.contains(Substring(scope)) else { throw StravaError.noUploadPermission }
        return code
    }

    func account(code: String) async throws -> StravaAccount { try await tokens(["code": code], for: nil) }

    func refreshed(_ account: StravaAccount) async throws -> StravaAccount {
        try await tokens(["refreshToken": account.refreshToken], for: account)
    }

    func revoke(_ account: StravaAccount) async throws { _ = try await auth("revoke", body: ["token": account.refreshToken]) }

    private func tokens(_ body: [String: String], for account: StravaAccount?) async throws -> StravaAccount {
        let tokens = try JSONDecoder().decode(Tokens.self, from: try await auth("token", body: body))
        return StravaAccount(
            accessToken: tokens.accessToken, refreshToken: tokens.refreshToken,
            expiresAt: Date(timeIntervalSince1970: tokens.expiresAt),
            athleteID: tokens.athlete?.id ?? account?.athleteID,
            athleteName: tokens.athlete?.name.nonEmpty ?? account?.athleteName
        )
    }

    private func auth(_ path: String, body: [String: String]?) async throws -> Data {
        var request = URLRequest(url: URL(string: "https://\(authHost)/\(path)")!)
        if let body {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, status) = try await send(request)
        switch status {
        case 200: return data
        case 401: throw StravaError.signedOut
        case 429: throw StravaError.rateLimited
        default: throw StravaError.unavailable
        }
    }

    // MARK: Uploading

    /// Where an upload is. Strava takes a few seconds to turn one into an activity.
    enum Progress: Sendable, Equatable {
        case processing(uploadID: String)
        /// The activity isn't known when Strava had it already without saying which, or it was deleted there since.
        case done(activityID: String?)
    }

    private struct Upload: Decodable {
        var id_str: String?
        var activity_id: Int64?
        var error: String?
        var status: String?
        /// In place of the rest when the request itself was wrong.
        var message: String?
    }

    func upload(_ recording: WatchRecording, token: String) async throws -> Progress {
        var fields = [
            "data_type": "tcx",
            "sport_type": recording.isRun ? "Run" : "WeightTraining",
            "external_id": recording.fileName,
        ]
        // Without a name Strava makes one from the time of day.
        fields["name"] = recording.title
        fields["description"] = recording.doneSteps
        if recording.isRun, recording.isIndoor { fields["trainer"] = "1" }

        let boundary = "slopmiles-\(UUID().uuidString)"
        var body = Data()
        for (name, value) in fields {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
        }
        body.append(Data("""
        --\(boundary)\r\nContent-Disposition: form-data; name="file"; filename="\(recording.fileName)"\r\n\
        Content-Type: application/vnd.garmin.tcx+xml\r\n\r\n
        """.utf8))
        body.append(recording.tcx())
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))

        var request = URLRequest(url: URL(string: "https://www.strava.com/api/v3/uploads")!)
        request.httpMethod = "POST"
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        return try await progress(request, token: token)
    }

    /// Nil when Strava no longer knows the upload.
    func progress(ofUpload id: String, token: String) async throws -> Progress? {
        let request = URLRequest(url: URL(string: "https://www.strava.com/api/v3/uploads/\(id)")!)
        do {
            return try await progress(request, token: token)
        } catch UploadGone.gone {
            return nil
        }
    }

    private enum UploadGone: Error { case gone }

    private func progress(_ request: URLRequest, token: String) async throws -> Progress {
        var request = request
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, status) = try await send(request)
        switch status {
        case 200, 201, 400: break
        case 401: throw StravaError.signedOut
        // SlopMiles itself isn't allowed for now, as when its Strava app has all the athletes it may have.
        case 403: throw StravaError.unavailable
        case 404: throw UploadGone.gone
        case 429: throw StravaError.rateLimited
        case 402..<500: throw StravaError.refused(String(localized: "Strava didn't accept this workout (error \(status))."))
        default: throw StravaError.unavailable
        }
        guard let upload = try? JSONDecoder().decode(Upload.self, from: data) else { throw StravaError.unavailable }
        if let activity = upload.activity_id { return .done(activityID: String(activity)) }
        if let error = upload.error?.nonEmpty {
            // It's there already: an earlier try got through without the answer coming back.
            if let duplicate = error.firstMatch(of: /duplicate of\D*(\d+)?/) { return .done(activityID: duplicate.1.map(String.init)) }
            throw StravaError.refused(error.replacing(/<[^>]+>/, with: ""))
        }
        if status == 400 { throw StravaError.refused(upload.message?.nonEmpty ?? String(localized: "Strava didn't accept this workout.")) }
        if upload.status?.contains("deleted") == true { return .done(activityID: nil) }
        guard let id = upload.id_str?.nonEmpty else { throw StravaError.unavailable }
        return .processing(uploadID: id)
    }

    private func send(_ request: URLRequest) async throws -> (Data, Int) {
        do {
            let (data, response) = try await session.data(for: request)
            return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
        } catch where error.isCancellation {
            throw CancellationError()
        } catch {
            throw StravaError.unavailable
        }
    }
}
