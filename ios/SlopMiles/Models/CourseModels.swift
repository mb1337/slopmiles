import Foundation

/// A course as the server has it. Mirrors `MeasuredCourse` in shared/types.ts.
nonisolated struct MeasuredCourse: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var name: String
    /// A 400 m track, with its 200 m line as the only split.
    var track: Bool?
    var distanceMeters: Double
    var start: Coordinate
    var end: Coordinate
    var splits: [Course.Split]
    var notes: String?
    var createdAt: String
    var updatedAt: String

    var course: Course {
        Course(id: id, name: name, distanceMeters: distanceMeters, start: start, end: end, splits: splits)
    }

    var isTrack: Bool { track == true }

    /// As the watch uses it. Nil for a course.
    var savedTrack: Track? {
        guard isTrack, let id = UUID(uuidString: id), let half = splits.first?.point else { return nil }
        return Track(id: id, name: name, start: start, half: half)
    }

    /// "1 mi loop · 3 splits" or "400 m track".
    func summary(units: UnitPreference) -> String {
        isTrack ? String(localized: "400 m track") : course.summary(units: units)
    }
}

/// Body for `POST /api/courses` and `PUT /api/courses/:id`, which check it.
nonisolated struct CourseDraft: Codable, Sendable, Hashable {
    var name: String
    var track: Bool?
    var distanceMeters: Double
    var start: Coordinate
    var end: Coordinate
    var splits: [Course.Split]
    var notes: String
}

nonisolated extension CourseDraft {
    init(track: Track, notes: String = "") {
        self.init(
            name: track.name, track: true, distanceMeters: 400, start: track.start, end: track.start,
            splits: [Course.Split(meters: 200, latitude: track.half.latitude, longitude: track.half.longitude)], notes: notes
        )
    }
}

nonisolated struct CoursesResponse: Codable, Sendable {
    var courses: [MeasuredCourse]
}

nonisolated extension Course {
    /// "1 mi loop · 3 splits". Mirrors `describeCourse` in shared/courses.ts.
    func summary(units: UnitPreference) -> String {
        // A course measured in miles reads as "0.75 mi", not "1207 m".
        let miles = (distanceMeters / 16.09344).rounded() / 100
        let length = units == .mi && abs(miles * 1609.344 - distanceMeters) <= 1
            ? "\(miles.formatted(.number.precision(.fractionLength(0...2)))) mi"
            : UnitFormatter(units: units).goal(of: WorkoutStep(distanceMeters: distanceMeters.rounded())) ?? ""
        let shape = isLoop ? String(localized: "\(length) loop") : String(localized: "\(length) one way")
        guard !splits.isEmpty else { return shape }
        return shape + " · " + (splits.count == 1 ? String(localized: "1 split") : String(localized: "\(splits.count) splits"))
    }
}

nonisolated extension Coordinate {
    /// Reads "41.88032, -87.62345" or "41.88032° N, 87.62345° W", as copied from a map.
    init?(text: String) {
        let pattern = /^\s*\(?\s*([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*([NnSs])?\s*[,\s]\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EeWw])?\s*\)?\s*$/
        guard let match = text.firstMatch(of: pattern) else { return nil }
        let (latRaw, latHem, lonRaw, lonHem) = (match.1, match.2, match.3, match.4)
        if (latHem != nil && (latRaw.hasPrefix("+") || latRaw.hasPrefix("-")))
            || (lonHem != nil && (lonRaw.hasPrefix("+") || lonRaw.hasPrefix("-"))) { return nil }
        guard var lat = Double(latRaw), var lon = Double(lonRaw) else { return nil }
        if latHem?.uppercased() == "S" { lat = -lat }
        if lonHem?.uppercased() == "W" { lon = -lon }
        guard abs(lat) <= 90, abs(lon) <= 180 else { return nil }
        self.init(latitude: lat, longitude: lon)
    }

    var text: String { String(format: "%.6f, %.6f", locale: Locale(identifier: "en_US_POSIX"), latitude, longitude) }
}
