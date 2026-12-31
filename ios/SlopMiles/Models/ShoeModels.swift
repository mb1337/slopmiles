import Foundation

/// A running shoe with computed mileage stats (`ShoeWithStats` in shared/types.ts).
nonisolated struct Shoe: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var name: String
    var brand: String?
    var initialDistanceMeters: Double
    var maxDistanceMeters: Double?
    /// "Primary" shoes are gone; servers send `false`. Kept so the shoe still decodes.
    var isDefault: Bool
    var retired: Bool
    var retiredAt: String?
    var hasImage: Bool
    var imageUpdatedAt: String?
    /// SHA-256 hex digest of the shoe photo for content-addressed blob & CloudKit asset sync.
    var imageHash: String?
    var notes: String?
    /// The shoe's own color, `#rrggbb`; missing from older servers.
    var accentColor: String?
    /// The server is filling in blank details from the photo.
    var curationPending: Bool?
    /// Position in the athlete's rotation; missing from servers older than `PUT /api/shoes/order`.
    var sortOrder: Int?
    var createdAt: String
    var updatedAt: String
    var loggedDistanceMeters: Double
    var totalDistanceMeters: Double
    var runsCount: Int
    var lastUsedDate: String?

    var imageCacheKey: String {
        "\(id)|\(imageUpdatedAt ?? "")"
    }

    /// The name is optional: fall back to the brand, then a generic label.
    var displayName: String {
        name.nonEmpty ?? brand?.nonEmpty ?? String(localized: "Shoe")
    }

    var accentHex: UInt32? {
        guard let accentColor, accentColor.count == 7, accentColor.hasPrefix("#") else { return nil }
        return UInt32(accentColor.dropFirst(), radix: 16)
    }

    /// What Siri knows the shoe by, to tell when that changes.
    var spokenKey: String { "\(id)|\(brand ?? "")|\(name)|\(allColors.joined(separator: ","))|\(retired)" }
}

/// Request payload for `POST /api/shoes` and `PUT /api/shoes/:id`.
nonisolated struct ShoeDraft: Encodable, Sendable {
    /// Fields left `nil` keep their value when a shoe is updated.
    var name: String?
    var brand: String?
    var initialDistanceMeters: Double?
    var maxDistanceMeters: Double?
    /// When `true`, explicitly encodes `"maxDistanceMeters": null` to clear an existing limit.
    var clearMaxDistance: Bool = false
    /// When `true`, explicitly encodes `"brand": null` to clear an existing brand.
    var clearBrand: Bool = false
    /// When `true`, explicitly encodes `"notes": null` to clear existing notes.
    var clearNotes: Bool = false
    /// When `true`, explicitly encodes `"accentColor": null` to clear the color.
    var clearAccentColor: Bool = false
    var retired: Bool?
    var notes: String?
    var accentColor: String?
    var imageDataUrl: String?
    var removeImage: Bool?

    private enum CodingKeys: String, CodingKey {
        case name, brand, initialDistanceMeters, maxDistanceMeters, retired, notes, accentColor, imageDataUrl, removeImage
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encodeIfPresent(name, forKey: .name)
        if clearBrand {
            try container.encodeNil(forKey: .brand)
        } else {
            try container.encodeIfPresent(brand, forKey: .brand)
        }
        try container.encodeIfPresent(initialDistanceMeters, forKey: .initialDistanceMeters)
        if clearMaxDistance {
            try container.encodeNil(forKey: .maxDistanceMeters)
        } else {
            try container.encodeIfPresent(maxDistanceMeters, forKey: .maxDistanceMeters)
        }
        try container.encodeIfPresent(retired, forKey: .retired)
        if clearNotes {
            try container.encodeNil(forKey: .notes)
        } else {
            try container.encodeIfPresent(notes, forKey: .notes)
        }
        if clearAccentColor {
            try container.encodeNil(forKey: .accentColor)
        } else {
            try container.encodeIfPresent(accentColor, forKey: .accentColor)
        }
        try container.encodeIfPresent(imageDataUrl, forKey: .imageDataUrl)
        try container.encodeIfPresent(removeImage, forKey: .removeImage)
    }
}

/// `GET /api/shoes`
nonisolated struct ShoesResponse: Codable, Sendable {
    var shoes: [Shoe]
}

/// `POST /api/shoes`, `PUT /api/shoes/:id`, `PUT /api/shoes/:id/image`, `DELETE /api/shoes/:id/image`
nonisolated struct ShoeMutationResponse: Codable, Sendable {
    var shoe: Shoe?
    var shoes: [Shoe]
}

/// `PUT /api/runs/:runId/shoe`, `DELETE /api/runs/:runId/shoe`, `DELETE /api/shoes/:id`
nonisolated struct RunShoeResponse: Codable, Sendable {
    var ok: Bool
    var shoes: [Shoe]
    var runs: [SyncedRun]?
}

/// Pure mileage & sorting helper matching `shared/runShoes.ts` for instant optimistic updates.
nonisolated enum ShoeStatsCalculator {
    static func recompute(shoes: [Shoe], runs: [SyncedRun], timeZone: TimeZone = .current) -> [Shoe] {
        var loggedByShoe: [String: Double] = [:]
        var countByShoe: [String: Int] = [:]
        var lastUsedByShoe: [String: String] = [:]

        for run in runs {
            guard let shoeID = run.shoeId, !shoeID.isEmpty else { continue }
            let meters = run.distanceMeters.isFinite && run.distanceMeters > 0 ? run.distanceMeters : 0
            loggedByShoe[shoeID, default: 0] += meters
            countByShoe[shoeID, default: 0] += 1
            let day = run.localDay(in: timeZone)
            if !day.isEmpty, lastUsedByShoe[shoeID].map({ day > $0 }) ?? true {
                lastUsedByShoe[shoeID] = day
            }
        }

        let updated = shoes.map { shoe -> Shoe in
            var copy = shoe
            let logged = ((loggedByShoe[shoe.id] ?? 0) * 100).rounded() / 100
            let initial = shoe.initialDistanceMeters.isFinite && shoe.initialDistanceMeters > 0 ? shoe.initialDistanceMeters : 0
            copy.loggedDistanceMeters = logged
            copy.totalDistanceMeters = ((initial + logged) * 100).rounded() / 100
            copy.runsCount = countByShoe[shoe.id] ?? 0
            copy.lastUsedDate = lastUsedByShoe[shoe.id]
            return copy
        }

        return sortForDisplay(updated)
    }

    static func sortForDisplay(_ shoes: [Shoe]) -> [Shoe] {
        shoes.sorted { lhs, rhs in
            if lhs.retired != rhs.retired { return !lhs.retired }
            if lhs.retired {
                // Retired shoes: most recently retired first.
                let lhsDate = lhs.retiredAt ?? lhs.updatedAt, rhsDate = rhs.retiredAt ?? rhs.updatedAt
                if lhsDate != rhsDate { return lhsDate > rhsDate }
            } else {
                let lhsOrder = lhs.sortOrder ?? 0, rhsOrder = rhs.sortOrder ?? 0
                if lhsOrder != rhsOrder { return lhsOrder < rhsOrder }
            }
            return lhs.createdAt < rhs.createdAt
        }
    }
}
