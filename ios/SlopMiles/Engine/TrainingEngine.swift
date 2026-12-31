import Foundation
import JavaScriptCore
import OSLog

/// The training API without a server. It runs the server's own code (`engine.js`, made by
/// `npm run engine:ios`) in JavaScriptCore, on a database on this phone with the same tables. So plans,
/// run matching and fitness work the same with and without a server.
///
/// Everything here runs on the actor's own queue: the first Apple Health import takes a while.
actor TrainingEngine {
    struct Answer: Sendable {
        var status: Int
        var body: Data
    }

    /// Stands in for a server's address, in requests and in what is kept for each server.
    nonisolated static let baseURL = URL(string: "slopmiles-phone://training")!
    static let shared = TrainingEngine()

    private nonisolated let queue = DispatchSerialQueue(label: "app.slopmiles.training", qos: .userInitiated)
    nonisolated var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    private let folder: URL
    private let script: URL?
    private var context: JSContext?
    private var store: TrainingStore?
    /// Apple Health's copy turned out to be damaged, so the next start checks all of it.
    private var checksHealth = false
    /// What went wrong with the data on this phone, in words for the athlete.
    private(set) var problem: String?

    init(
        folder: URL = .applicationSupportDirectory.appending(path: "Training", directoryHint: .isDirectory),
        script: URL? = Bundle.main.url(forResource: "engine", withExtension: "js")
    ) {
        (self.folder, self.script) = (folder, script)
    }

    /// Answers a request as a server would. `path` is percent-encoded.
    func answer(method: String, path: String, query: [String: String], body: Data?) throws -> Answer {
        let answer = Result { try respond(method: method, path: path, query: query, body: body) }
        guard store?.foundDamage == true else { return try answer.get() }
        Logger.training.error("The data on this phone is damaged, so it's checked and opened again.")
        (context, store, checksHealth) = (nil, nil, true)
        // A change could be halfway, so only reading is tried again.
        return method == "GET" ? try respond(method: method, path: path, query: query, body: body) : try answer.get()
    }

    private func respond(method: String, path: String, query: [String: String], body: Data?) throws -> Answer {
        let context = try running()
        if let shoe = path.wholeMatch(of: /\/api\/shoes\/([^\/]+)\/image/)?.1 {
            if method == "GET" { return try photo(ofShoe: String(shoe), in: context) }
            if method == "PUT", let body {
                // The API's other way to send a photo, inside the shoe's JSON.
                let photo = #"{"imageDataUrl":"data:image/jpeg;base64,\#(body.base64EncodedString())"}"#
                return try call(context, "PUT", "/api/shoes/\(shoe)", [:], photo)
            }
        }
        return try call(context, method, path, query, body.map { String(decoding: $0, as: UTF8.self) })
    }

    /// True once after Apple Health's copy had to start empty, as after restoring a backup.
    func takeLostHealthData() throws -> Bool {
        _ = try running()
        defer { store?.healthIsNew = false }
        return store?.healthIsNew ?? false
    }

    /// Deletes the training on this phone, once a server has it. The next request starts empty.
    func erase() throws {
        // Closes the database.
        context = nil
        store = nil
        problem = nil
        try TrainingStore.erase(folder)
    }

    private func call(
        _ context: JSContext, _ method: String, _ path: String, _ query: [String: String], _ body: String?
    ) throws -> Answer {
        var answer: Answer?
        let respond: @convention(block) (Int, Bool, String) -> Void = { status, _, body in
            answer = Answer(status: status, body: Data(body.utf8))
        }
        let queryJSON = String(decoding: try JSONEncoder().encode(query), as: UTF8.self)
        context.exception = nil
        context.objectForKeyedSubscript("SlopMilesEngine")?.invokeMethod("handle", withArguments: [
            method, path, queryJSON, body ?? NSNull(), respond,
        ])
        // It only ever waits for its own promises, which are done when the call returns.
        guard let answer else {
            throw TrainingStoreError(message: context.exception?.toString() ?? "The training engine gave no answer.")
        }
        return answer
    }

    private func photo(ofShoe id: String, in context: JSContext) throws -> Answer {
        struct PhotoFile: Decodable { var filename: String? }
        let answer = try call(context, "GET", "/api/shoes/\(id)/photo-file", [:], nil)
        guard let name = try JSONDecoder().decode(PhotoFile.self, from: answer.body).filename,
              let data = store?.photo(named: name)
        else { return Answer(status: 404, body: Data(#"{"error":"Shoe image not found"}"#.utf8)) }
        return Answer(status: 200, body: data)
    }

    // MARK: Starting

    /// Starts with the first request, so an app that has a server never does.
    /// Does not cache startup failures so transient I/O or lock errors can recover on retry.
    private func running() throws -> JSContext {
        if let context { return context }
        do {
            let started: JSContext
            do {
                started = try start()
            } catch where checksHealth {
                started = try start()
            }
            (context, checksHealth) = (started, false)
            return started
        } catch {
            Logger.training.fault("The training engine couldn't start: \(error)")
            throw error
        }
    }

    private func start() throws -> JSContext {
        guard let script, let source = try? String(contentsOf: script, encoding: .utf8), let context = JSContext() else {
            throw TrainingStoreError(message: "The training engine is missing from the app.")
        }
        let store = try TrainingStore(folder: folder, checksHealth: checksHealth)
        if store.wasSetAside {
            problem = String(localized: "Your training data couldn't be read, so SlopMiles started over. The unreadable file was kept, and nothing was overwritten.")
        }
        store.install(in: context)
        var failure: String?
        context.exceptionHandler = { context, exception in
            context?.exception = exception
            failure = exception?.toString()
        }
        context.evaluateScript(source, withSourceURL: script)
        if let failure {
            checksHealth = store.foundDamage
            throw TrainingStoreError(message: failure)
        }
        context.exceptionHandler = { context, exception in context?.exception = exception }
        self.store = store
        return context
    }
}

nonisolated struct TrainingStoreError: LocalizedError {
    var message: String
    var errorDescription: String? { message }
}

nonisolated extension Logger {
    static let training = Logger(subsystem: "app.slopmiles.ios", category: "training")
}
