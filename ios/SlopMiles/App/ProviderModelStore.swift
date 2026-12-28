import Foundation
import Observation

/// The models each AI CLI on the server offers, shared by every model picker so they refresh
/// together (useProviderModels.ts).
@Observable
final class ProviderModelStore {
    struct Entry: Equatable {
        /// The last models the CLI listed itself, or the built-in list until it does.
        var models: [AiModelInfo]
        /// The CLI answered and is signed in.
        var isLive: Bool
        /// Why the CLI couldn't list its models.
        var error: String?
    }

    /// What a picker's load depends on: installing the CLI means asking it again.
    nonisolated struct Request: Hashable, Sendable {
        var provider: AIProvider
        var cliAvailable: Bool
    }

    private(set) var entries: [AIProvider: Entry] = [:]
    private var running: [AIProvider: (request: Request, task: Task<Void, Never>)] = [:]
    @ObservationIgnored private let fetch: (AIProvider) async throws -> ProviderModelsResponse

    init(fetch: @escaping (AIProvider) async throws -> ProviderModelsResponse) {
        self.fetch = fetch
    }

    func models(for provider: AIProvider) -> [AiModelInfo] {
        entries[provider]?.models ?? provider.fallbackModels
    }

    func isLoading(_ provider: AIProvider) -> Bool { running[provider] != nil }

    /// Asks the CLI for its models. Callers with the same request share one fetch, and a view
    /// going away doesn't cancel it for the others.
    func load(_ request: Request) async {
        let provider = request.provider
        while let current = running[provider] {
            await current.task.value
            if current.request == request { return }
        }
        let task = Task {
            await refresh(request)
            running[provider] = nil
        }
        running[provider] = (request, task)
        await task.value
    }

    /// Loads the models, then again every so often until the view goes away or the app does, so new
    /// models, or a sign-in finished on the server, show up on their own (`useProviderModels`).
    func keepCurrent(_ request: Request) async {
        while !Task.isCancelled {
            await load(request)
            let isLive = entries[request.provider]?.isLive == true
            try? await Task.sleep(for: isLive ? .seconds(600) : .seconds(60))
        }
    }

    private func refresh(_ request: Request) async {
        let provider = request.provider
        // A failed refresh keeps the models the CLI listed before, unless the CLI is gone.
        let known = request.cliAvailable ? models(for: provider) : provider.fallbackModels
        do {
            let response = try await fetch(provider)
            // The server sends its built-in list when the CLI doesn't answer, even if signed in.
            let isStandIn = response.models.isEmpty
                || Set(response.models.map(\.id)) == Set(provider.fallbackModels.map(\.id))
            entries[provider] = Entry(
                models: isStandIn ? known : response.models,
                isLive: response.live != false,
                error: response.live == false ? response.error : nil
            )
        } catch {
            entries[provider] = Entry(models: known, isLive: false, error: error.localizedDescription)
        }
    }
}
