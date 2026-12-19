import SwiftUI

/// A chip that shows a task's model (and effort) and picks another from a menu: the model
/// inline, the effort as a submenu, and a refresh. Used by the chat box and by Settings.
struct ProviderModelMenu: View {
    let settings: AppSettings
    let task: ProviderModelSlot.Task
    /// Whether the CLI is installed, when the caller knows better than `settings`.
    var cliAvailable: Bool?

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @State private var isSaving = false
    @State private var error: ErrorMessage?

    var body: some View {
        let slot = ProviderModelSlot(settings: settings, task: task)
        let store = session.providerModels
        let models = store.models(for: slot.provider)
        let label = slot.activeLabel(models)
        let request = ProviderModelStore.Request(provider: slot.provider, cliAvailable: cliAvailable ?? slot.cliAvailable)
        Menu {
            Picker(Self.title(task), selection: binding(slot.model) { slot.fields(selecting: $0, from: models) }) {
                if slot.allowsDefaultModel {
                    Text(slot.defaultModelLabel(models)).tag("")
                }
                ForEach(slot.modelOptions(models)) { model in
                    Text(model.label).tag(model.id)
                }
            }
            .pickerStyle(.inline)
            let effortLevels = slot.effortLevels(models)
            if let effort = slot.effort, !effortLevels.isEmpty {
                Picker(effort.label, selection: binding(effort.value) { [effort.key: $0] }) {
                    Text(task == .summary ? "Lowest" : "Default").tag("")
                    ForEach(effortLevels, id: \.self) { level in
                        Text(ProviderModelSlot.effortLabel(level)).tag(level)
                    }
                }
                .pickerStyle(.menu)
            }
            Section {
                Button {
                    Task { await store.load(request) }
                } label: {
                    Label(store.isLoading(slot.provider) ? "Refreshing Models…" : "Refresh Models", systemImage: "arrow.clockwise")
                }
                .disabled(store.isLoading(slot.provider))
                .menuActionDismissBehavior(.disabled)
            } header: {
                if store.entries[slot.provider]?.error != nil {
                    Text("Couldn't list live \(slot.provider.cliName) models")
                }
            }
        } label: {
            HStack(spacing: 6) {
                Text(label)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Image(systemName: "chevron.down")
                    .font(.system(size: 10, weight: .bold))
                    .foregroundStyle(SlopTheme.muted)
            }
            .bodyFont(12, weight: .semibold)
            .foregroundStyle(SlopTheme.body)
            .padding(.horizontal, 12)
            .frame(minHeight: 36)
            .background(theme.ground, in: .capsule)
            .overlay(Capsule().strokeBorder(SlopTheme.borderStrong))
            .contentShape(.capsule)
        }
        .menuOrder(.fixed)
        .disabled(isSaving)
        .opacity(isSaving ? 0.6 : 1)
        .accessibilityLabel("\(Self.title(task)): \(label)")
        .task(id: request) { await store.load(request) }
        .errorAlert($error)
    }

    static func title(_ task: ProviderModelSlot.Task) -> String {
        switch task {
        case .review: String(localized: "Weekly Review Model")
        case .chat: String(localized: "Chat Model")
        case .summary: String(localized: "Titles & Summaries Model")
        }
    }

    private func binding(_ value: String, fields: @escaping (String) -> [String: String]) -> Binding<String> {
        Binding(get: { value }, set: { newValue in
            guard newValue != value else { return }
            Task {
                isSaving = true
                defer { isSaving = false }
                await $error.capture("Couldn't change the model") {
                    try await session.updateSettings(SettingsPatch(providerFields: fields(newValue)))
                }
            }
        })
    }
}
