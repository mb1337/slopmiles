import Foundation

/// A string-backed enum that decodes values it doesn't know into a fallback case instead of
/// failing the whole response. The server can add workout types, themes, etc. without
/// breaking older app builds (additive changes don't bump `API_VERSION`).
nonisolated protocol LenientStringEnum: RawRepresentable, Codable, Sendable, Hashable where RawValue == String {
    static var unknownCase: Self { get }
}

nonisolated extension LenientStringEnum {
    init(from decoder: any Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = Self(rawValue: raw) ?? Self.unknownCase
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(rawValue)
    }
}
