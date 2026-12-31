import Foundation

nonisolated struct RaceEvent: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var name: String
    /// Local `YYYY-MM-DD`.
    var date: String
    /// e.g. "5K", "Half Marathon", or free text.
    var distance: String
    var goalTime: String?
    /// The official result, once raced.
    var finishTime: String?
    /// The synced run the result came from.
    var finishRunId: String?
    var notes: String?
    var createdAt: String
    var updatedAt: String?
}

/// Body for `POST /api/races` and `PUT /api/races/:id`. Blank times and notes clear them.
nonisolated struct RaceDraft: Codable, Sendable, Hashable {
    var name: String
    var date: String
    var distance: String
    var goalTime: String
    var finishTime: String
    var finishRunId: String?
    var notes: String

    init(
        name: String = "", date: String, distance: String = "5K", goalTime: String = "",
        finishTime: String = "", finishRunId: String? = nil, notes: String = ""
    ) {
        self.name = name
        self.date = date
        self.distance = distance
        self.goalTime = goalTime
        self.finishTime = finishTime
        self.finishRunId = finishRunId
        self.notes = notes
    }

    init(_ race: RaceEvent) {
        self.init(
            name: race.name,
            date: race.date,
            distance: race.distance,
            goalTime: race.goalTime ?? "",
            finishTime: race.finishTime ?? "",
            finishRunId: race.finishRunId,
            notes: race.notes ?? ""
        )
    }

    /// `DISTANCE_PRESETS` in src/components/RaceFormDialog.tsx.
    static let commonDistances = ["5K", "10K", "10 Mi", "Half Marathon", "Marathon", "50K", "Trail"]
}

nonisolated struct RacesResponse: Codable, Sendable {
    var races: [RaceEvent]
}
