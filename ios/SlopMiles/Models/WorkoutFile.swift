import CoreTransferable
import Foundation
import UniformTypeIdentifiers

/// A workout as a JSON file, to send to someone else. It has only what a workout is made of: no IDs, days,
/// results or notes, and no course, whose GPS positions can give a home away. A zone is the one of whoever opens it.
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
            case .notAWorkout: String(localized: "This file isn't a SlopMiles workout or week.")
            case .newer: String(localized: "This file was made with a newer version of SlopMiles. Update the app to open it.")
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
        self.workout = workout.withoutZoneRanges
        self.workout.courseId = nil
    }

    init(data: Data) throws {
        guard case .workout(let workout) = try Self.read(data) else { throw Problem.notAWorkout }
        self.init(workout)
    }

    /// A workout, or a week of them.
    static func read(_ data: Data) throws -> SharedFile {
        guard data.count <= Self.maxBytes else { throw Problem.tooLarge }
        guard let header = try? JSONDecoder().decode(Header.self, from: data), header.format == Self.format, header.version >= 1 else {
            throw Problem.notAWorkout
        }
        guard header.version <= Self.version else { throw Problem.newer }
        do {
            switch header.kind {
            case "workout":
                guard let file = try? JSONDecoder().decode(WorkoutFile.self, from: data) else { throw Problem.notAWorkout }
                return .workout(WorkoutFile(try file.workout.validated()).workout)
            case "week":
                guard let file = try? JSONDecoder().decode(WeekFile.self, from: data) else { throw Problem.notAWorkout }
                return .week(try file.validated())
            default: throw Problem.notAWorkout
            }
        } catch let problem as Problem {
            throw problem
        } catch {
            throw Problem.invalid(error.localizedDescription)
        }
    }

    /// Reads a file picked in Files or opened from Messages or Mail.
    @concurrent static func read(_ url: URL) async throws -> SharedFile {
        let isScoped = url.startAccessingSecurityScopedResource()
        defer { if isScoped { url.stopAccessingSecurityScopedResource() } }
        // Before loading it all.
        if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size > maxBytes { throw Problem.tooLarge }
        return try read(Data(contentsOf: url))
    }

    func encoded() throws -> Data { try Self.encode(self) }

    static func encode(_ file: some Encodable) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(file)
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
