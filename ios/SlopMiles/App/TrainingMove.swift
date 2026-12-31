import Foundation
import OSLog

/// What `GET /api/export` gave. It goes on as it is: only the two ends know what's in it.
nonisolated struct TrainingExport: Sendable {
    var data: Data
    /// How many of each there are: `weeks`, `races`, `shoes`, …
    var counts: [String: Int]

    var isEmpty: Bool { counts.values.allSatisfy { $0 == 0 } }
}

/// The answer of `POST /api/import`.
nonisolated struct TrainingImportResult: Codable, Sendable, Hashable {
    /// How many of each were sent and are there now.
    var counts: [String: Int]
    /// How many of those stayed in a version the server has of its own.
    var kept: [String: Int]
    /// Plan start dates of the weeks that the server has another plan for.
    var keptWeeks: [String]
}

extension APIClient {
    @concurrent
    func exportTraining() async throws -> TrainingExport {
        struct Counts: Decodable { var counts: [String: Int] }
        let data = try await Self.movingTraining { try await sendRaw(.get, "api/export", timeout: 120) }
        do {
            return TrainingExport(data: data, counts: try JSONDecoder().decode(Counts.self, from: data).counts)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    /// All of it is stored, or nothing. With `check`, nothing is, and the answer is what would happen.
    @concurrent
    func importTraining(_ export: TrainingExport, check: Bool = false) async throws -> TrainingImportResult {
        let data = try await Self.movingTraining {
            try await sendBinary(
                .post, "api/import", query: check ? [URLQueryItem(name: "check", value: "1")] : [],
                data: export.data, contentType: "application/json", timeout: 120
            )
        }
        do {
            return try JSONDecoder().decode(TrainingImportResult.self, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }

    private static func movingTraining(_ request: () async throws -> Data) async throws -> Data {
        do {
            return try await request()
        } catch APIError.server(status: 404, _) {
            throw APIError.server(
                status: 404, message: String(localized: "This server is too old to move your training. Update it, then try again.")
            )
        }
    }
}

/// Copies training from this phone to a server or back. Doing it again is safe: everything keeps its ID.
nonisolated enum TrainingMove {
    /// Returns once the other end has said that it stored everything.
    @concurrent
    static func copy(from source: APIClient, to target: APIClient) async throws {
        let export = try await source.exportTraining()
        let result = try await target.importTraining(export)
        guard export.counts.allSatisfy({ $0.value == 0 || result.counts[$0.key] == $0.value }) else {
            throw APIError.server(status: 0, message: String(localized: "Not all of your training arrived. Nothing was removed. Try again."))
        }
        let photos = try await source.shoes().filter(\.hasImage)
        guard !photos.isEmpty else { return }
        let there = Set(try await target.shoes().filter(\.hasImage).map(\.id))
        for shoe in photos where !there.contains(shoe.id) {
            guard let photo = try await photo(of: shoe, from: source) else {
                Logger.training.error("Shoe \(shoe.id) moves without its photo, which can't be read.")
                continue
            }
            // Throws, so nothing is removed before the other end has the photo.
            _ = try await target.uploadShoeImage(id: shoe.id, imageData: photo)
        }
    }

    /// Nil when the photo is missing or damaged, which trying again wouldn't change.
    private static func photo(of shoe: Shoe, from source: APIClient) async throws -> Data? {
        do {
            let photo = try await source.shoeImageData(id: shoe.id, version: shoe.imageUpdatedAt)
            // The web app also sends other formats, which this phone doesn't keep.
            return photo.starts(with: [0xFF, 0xD8]) ? photo : try? ShoeImageProcessor.prepareUpload(from: photo).jpegData
        } catch APIError.server(status: 404, _) {
            return nil
        }
    }
}
