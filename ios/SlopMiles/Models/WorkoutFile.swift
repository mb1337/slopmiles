import CoreTransferable
import Foundation
import UniformTypeIdentifiers

/// A workout as a JSON file, to send to someone else. It has only what a workout is made of: no IDs, days,
/// results or notes, and no course, whose GPS positions can give a home away.
nonisolated struct WorkoutFile: Codable, Sendable, Equatable {
    static let format = "slopmiles"
    static let version = 1
    /// Far more than the longest workout needs.
    static let maxBytes = 256 * 1024

    enum Problem: LocalizedError, Equatable {
        case tooLarge, notAWorkout, newer
        case invalid(String)

        var errorDescription: String? {
            switch self {
            case .tooLarge: String(localized: "This file is too large to be a workout.")
            case .notAWorkout: String(localized: "This file isn't a SlopMiles workout.")
            case .newer: String(localized: "This workout was made with a newer version of SlopMiles. Update the app to open it.")
            case .invalid(let reason): reason
            }
        }
    }

    private struct Header: Decodable {
        var format: String
        var version: Int
        var kind: String
    }

    var format = Self.format
    var version = Self.version
    var kind = "workout"
    var workout: WorkoutTemplate

    init(_ workout: WorkoutTemplate) {
        self.workout = workout
        self.workout.courseId = nil
    }

    init(data: Data) throws {
        guard data.count <= Self.maxBytes else { throw Problem.tooLarge }
        guard let header = try? JSONDecoder().decode(Header.self, from: data), header.format == Self.format else {
            throw Problem.notAWorkout
        }
        guard header.version <= Self.version else { throw Problem.newer }
        guard header.kind == "workout", let file = try? JSONDecoder().decode(WorkoutFile.self, from: data) else {
            throw Problem.notAWorkout
        }
        do {
            self.init(try file.workout.validated())
        } catch {
            throw Problem.invalid(error.localizedDescription)
        }
    }

    /// Reads a file picked in Files or opened from Messages or Mail.
    @concurrent static func read(_ url: URL) async throws -> WorkoutFile {
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
        // Before loading it all.
        if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > maxBytes { throw Problem.tooLarge }
        return try WorkoutFile(data: Data(contentsOf: url))
    }

    func encoded() throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(self)
    }

    /// The title without what a file name can't have.
    var fileName: String {
        let name = workout.title.map { $0.isLetter || $0.isNumber || " -×".contains($0) ? $0 : "-" }
        return (String(name).nonEmpty ?? String(localized: "Workout")) + ".json"
    }
}

nonisolated extension WorkoutFile: Transferable {
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .json) { try $0.encoded() }
            .suggestedFileName { $0.fileName }
    }
}
