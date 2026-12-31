import SwiftUI

/// Pairing, styled like the web's LoginView: scan a pairing QR code (or open a `slopmiles://pair`
/// link), or enter the server address manually, confirm it via `GET /api/meta`, and redeem a
/// one-time login code for a bearer token (MOBILE_API.md §1–2).
struct ConnectView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.slop) private var theme

    @State private var address = ""
    @State private var code = ""
    @State private var deviceName = String(localized: "SlopMiles for iOS")
    @State private var server: (url: URL, meta: ServerMeta)?
    @State private var isWorking = false
    @State private var statusMessage: String?
    @State private var errorText: String?
    @State private var copied: String?
    @State private var showingScanner = false
    @State private var confirmingLocal = false

    @FocusState private var focus: Field?
    private enum Field { case address, code, device }

    var body: some View {
        ScrollView {
            VStack(spacing: 32) {
                header
                if let move = model.pendingMove {
                    MoveTrainingView(move: move)
                        .padding(.top, 24)
                        .overlay(alignment: .top) { Hairline() }
                } else {
                    form
                }
            }
            .frame(maxWidth: 448)
            .padding(.horizontal, 16)
            .padding(.vertical, 40)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if model.pendingMove == nil {
                VStack(spacing: 0) {
                    Hairline()
                    submitButton
                        .frame(maxWidth: 448)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .frame(maxWidth: .infinity)
                }
                .background(theme.ground)
            }
        }
        .slopScreenBackground()
        .fullScreenCover(isPresented: $showingScanner) {
            QRScannerSheet { payload in
                Task { await pairFromPayload(payload) }
            }
        }
        .onAppear {
            if address.isEmpty, let last = model.lastServerURL { address = last.absoluteString }
        }
        // The code was used up, also when the athlete didn't connect after all.
        .onChange(of: model.pendingMove == nil) { code = "" }
        .onChange(of: model.pendingPairing, initial: true) { _, payload in
            guard let payload else { return }
            model.pendingPairing = nil
            Task { await pairFromPayload(payload) }
        }
    }

    // MARK: Pieces

    private var form: some View {
        VStack(alignment: .leading, spacing: 24) {
            if let reason = model.signedOutReason {
                callout(reason, hue: .amber)
            }
            if let errorText {
                callout(errorText, hue: .rose)
            }
            scanQRSection
            sectionDivider(String(localized: "or enter manually"))
            addressField
            if let server {
                if server.meta.authRequired {
                    commands
                    sectionDivider(String(localized: "Then paste the code"))
                    codeFields
                } else {
                    Label("This server has sign-in turned off, so no code is needed.", systemImage: "lock.open")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(13)
                        .foregroundStyle(SlopTheme.secondary)
                }
            }
            if case .onboarding = model.phase {
                Button("Use Without a Server") { confirmingLocal = true }
                    .buttonStyle(GhostButtonStyle(color: SlopTheme.muted))
                    .frame(maxWidth: .infinity)
                    .disabled(isWorking)
                    .confirmationDialog(
                        "Start without your training?", isPresented: $confirmingLocal, titleVisibility: .visible
                    ) {
                        Button("Use Without a Server") { model.useWithoutServer() }
                    } message: {
                        Text("Your plans, races and shoes stay on \(model.lastServerURL?.host() ?? String(localized: "the server")). To have them here, sign in again. To take them along, choose Keep a Copy when you sign out.")
                    }
            }
        }
        .padding(.top, 24)
        .overlay(alignment: .top) { Hairline() }
    }

    private var header: some View {
        VStack(spacing: 0) {
            MascotTile(size: 64)
                .padding(.bottom, 12)
            Text("Slop\(Text("Miles").foregroundStyle(theme.accent))")
                .displayFont(26)
            Text(server?.meta.authRequired == true
                 ? "Sign in with a one-time code from your server terminal."
                 : "Your weekly plan, runs, and AI coach — from your own server.")
                .bodyFont(14)
                .foregroundStyle(SlopTheme.secondary)
                .multilineTextAlignment(.center)
                .padding(.top, 4)
        }
    }

    private var scanQRSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                focus = nil
                showingScanner = true
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.system(size: 16, weight: .semibold))
                    Text("Scan QR Code")
                }
            }
            .buttonStyle(AccentButtonStyle())
            .disabled(isWorking)

            Text("Open Settings → Connection → Pair Mobile App in your browser, or run `npm run auth:link` on your server.")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.muted)
        }
    }

    private var addressField: some View {
        FieldLabel(String(localized: "Server Address")) {
            TextField("http://192.168.1.50:3001", text: $address)
                .textContentType(.URL)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .focused($focus, equals: .address)
                .submitLabel(.next)
                .onSubmit { Task { await discover() } }
                .onChange(of: address) { oldValue, newValue in
                    // Pair straight away only when a whole link arrives at once (a paste). A link
                    // typed by hand would otherwise fire a doomed attempt on every keystroke after
                    // `code=`; it is still handled when the user submits (see `discover()`).
                    if newValue.count - oldValue.count > 1, let payload = PairingPayload.parse(newValue) {
                        Task { await pairFromPayload(payload) }
                        return
                    }
                    if server?.url.absoluteString != address { server = nil }
                }
                .disabled(isWorking)
                .slopField(focused: focus == .address)
            if let server {
                Label("Found SlopMiles · API v\(server.meta.apiVersion)", systemImage: "checkmark.circle.fill")
                    .labelStyle(TightLabelStyle())
                    .bodyFont(12, weight: .semibold)
                    .foregroundStyle(Hue.emerald.strongText)
            } else {
                Text("Your server's LAN address, .local name, or Tailscale name, including the port.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
    }

    private var commands: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Generate a One-Time Login Code", systemImage: "terminal")
                .labelStyle(TightLabelStyle(iconColor: theme.accent))
                .bodyFont(12, weight: .bold)
                .textCase(.uppercase)
                .tracking(0.6)
                .foregroundStyle(SlopTheme.secondary)
            Text("Run this on your SlopMiles host and enter the Manual Code it prints:")
                .bodyFont(12)
                .foregroundStyle(SlopTheme.secondary)
            VStack(spacing: 0) {
                commandRow(label: "Docker", command: "docker compose exec slopmiles npm run auth:link")
                Hairline()
                commandRow(label: "Local", command: "npm run auth:link")
            }
            .background(theme.panel, in: .rect(cornerRadius: 12))
            .slopOutlined()
        }
    }

    private func commandRow(label: String, command: String) -> some View {
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                EyebrowText(label)
                Text(command)
                    .monoFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.ink)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                UIPasteboard.general.string = command
                copied = label
            } label: {
                Image(systemName: copied == label ? "checkmark" : "doc.on.doc")
                    .font(.system(size: 13))
                    .foregroundStyle(copied == label ? Hue.emerald.strongText : SlopTheme.secondary)
                    .frame(width: 36, height: 36)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Copy \(label) command")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private func sectionDivider(_ label: String) -> some View {
        HStack(spacing: 12) {
            Hairline()
            Text(label)
                .bodyFont(11, weight: .bold)
                .textCase(.uppercase)
                .tracking(0.6)
                .foregroundStyle(SlopTheme.secondary)
                .fixedSize()
            Hairline()
        }
    }

    private var codeFields: some View {
        VStack(alignment: .leading, spacing: 12) {
            FieldLabel(String(localized: "One-Time Code or Login URL")) {
                TextField("Paste code or full magic link...", text: $code)
                    .textContentType(.oneTimeCode)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .monoFont(16, weight: .regular)
                    .focused($focus, equals: .code)
                    .submitLabel(.go)
                    .onSubmit { Task { await pair() } }
                    .slopField(focused: focus == .code)
            }
            FieldLabel(String(localized: "Device Name")) {
                TextField("SlopMiles for iOS", text: $deviceName)
                    .focused($focus, equals: .device)
                    .slopField(focused: focus == .device)
            }
        }
    }

    private var submitButton: some View {
        Button {
            Task { server == nil ? await discover() : await pair() }
        } label: {
            HStack(spacing: 6) {
                if isWorking {
                    ProgressView().tint(server == nil ? theme.accent : .white)
                    Text(statusMessage ?? (server == nil ? "Connecting..." : "Signing in..."))
                } else {
                    Image(systemName: server == nil ? "network" : "arrow.right.circle")
                    Text(server == nil ? "Connect" : "Sign In")
                }
            }
            .frame(maxWidth: .infinity)
        }
        .modifier(ConnectSubmitStyle(prominent: server != nil))
        .disabled(isWorking || address.trimmingCharacters(in: .whitespaces).isEmpty)
    }

    private func callout(_ text: String, hue: Hue) -> some View {
        Text(text)
            .bodyFont(12, weight: .semibold)
            .foregroundStyle(Color(light: hue.c900, dark: hue.c100))
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(light: hue.c50, dark: hue.c900, lightAlpha: 0.8, darkAlpha: 0.5), in: .rect(cornerRadius: 12))
            .overlay(alignment: .leading) {
                UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: 12)
                    .fill(Color(light: hue.c500, dark: hue.c400))
                    .frame(width: 3)
            }
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color(light: hue.c300, dark: hue.c500, lightAlpha: 1, darkAlpha: 0.25)))
            .clipShape(.rect(cornerRadius: 12))
            .accessibilityAddTraits(.isStaticText)
    }

    // MARK: Actions

    private func pairFromPayload(_ payload: PairingPayload) async {
        guard !isWorking else { return }
        isWorking = true
        statusMessage = String(localized: "Pairing...")
        errorText = nil
        address = payload.serverURL.absoluteString
        code = payload.code ?? ""
        focus = nil
        defer {
            isWorking = false
            statusMessage = nil
        }
        do {
            let result = try await model.discover(payload.serverURL.absoluteString)
            address = result.0.absoluteString
            server = result
            if !result.1.authRequired || payload.code != nil {
                try await model.pair(
                    serverURL: result.0,
                    meta: result.1,
                    code: payload.code ?? "",
                    deviceName: deviceName
                )
            } else {
                focus = .code
            }
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func discover() async {
        if let payload = PairingPayload.parse(address) {
            await pairFromPayload(payload)
            return
        }
        isWorking = true
        statusMessage = String(localized: "Connecting...")
        errorText = nil
        defer {
            isWorking = false
            statusMessage = nil
        }
        do {
            let result = try await model.discover(address)
            address = result.0.absoluteString
            server = result
            if result.1.authRequired { focus = .code }
        } catch {
            errorText = error.localizedDescription
        }
    }

    private func pair() async {
        guard let server else { return }
        isWorking = true
        statusMessage = String(localized: "Signing in...")
        errorText = nil
        defer {
            isWorking = false
            statusMessage = nil
        }
        do {
            try await model.pair(serverURL: server.url, meta: server.meta, code: code, deviceName: deviceName)
        } catch {
            errorText = error.localizedDescription
        }
    }
}

private struct ConnectSubmitStyle: ViewModifier {
    let prominent: Bool

    func body(content: Content) -> some View {
        if prominent {
            content.buttonStyle(AccentButtonStyle())
        } else {
            content.buttonStyle(OutlineButtonStyle())
        }
    }
}

#Preview {
    ConnectView()
        .environment(AppModel(defaults: UserDefaults(suiteName: "preview")!))
}
