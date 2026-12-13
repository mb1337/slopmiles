import Foundation

/// Parsed contents of a mobile pairing QR code or deep link (`slopmiles://pair?server=...&code=...`)
/// or a web magic login URL (`http(s)://<host>/auth/login?code=...`).
/// Mirrors `shared/pairing.ts` in the server repository.
nonisolated struct PairingPayload: Equatable, Sendable {
    static let scheme = "slopmiles"
    static let host = "pair"

    let serverURL: URL
    let code: String?

    static func parse(_ raw: String) -> PairingPayload? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let url = URL(string: trimmed) else { return nil }
        return parse(url: url)
    }

    static func parse(url: URL) -> PairingPayload? {
        guard let scheme = url.scheme?.lowercased(),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }

        if scheme == Self.scheme {
            let target = (components.host ?? components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))).lowercased()
            guard target == Self.host else { return nil }
            guard let rawServer = components.queryItems?.first(where: { $0.name == "server" })?.value,
                  let serverURL = APIClient.normalizeServerURL(rawServer)
            else { return nil }
            let rawCode = components.queryItems?.first(where: { $0.name == "code" })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let code = (rawCode?.isEmpty == false) ? rawCode : nil
            return PairingPayload(serverURL: serverURL, code: code)
        }

        if scheme == "http" || scheme == "https" {
            guard let rawCode = components.queryItems?.first(where: { $0.name == "code" })?.value?
                .trimmingCharacters(in: .whitespacesAndNewlines),
                  !rawCode.isEmpty
            else { return nil }
            var origin = URLComponents()
            origin.scheme = scheme
            origin.host = components.host
            origin.port = components.port
            guard let originString = origin.url?.absoluteString,
                  let serverURL = APIClient.normalizeServerURL(originString)
            else { return nil }
            return PairingPayload(serverURL: serverURL, code: rawCode)
        }

        return nil
    }
}
