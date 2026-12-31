import Foundation

/// The checks that the server makes of a race or course, for when there's no server. Its wording too.
nonisolated enum TrainingInputChecks {
    private static func refused(_ message: String) -> APIError { .server(status: 400, message: message) }

    // MARK: - Races

    /// Faster than any 1500 m or longer has been run. `MAX_RACE_SPEED_MPS` in shared/races.ts.
    private static let maxRaceSpeed = 7.5

    /// Seconds in a clock time: "22:31", "1:40:05". Mirrors `parseClockSeconds` in shared/races.ts.
    static func clockSeconds(_ text: String) -> Double? {
        guard let match = text.trimmingCharacters(in: .whitespacesAndNewlines)
            .wholeMatch(of: /(?:([0-9]{1,3}):)?([0-9]{1,3}):([0-5][0-9])(?:\.[0-9]+)?/),
            let minutes = Double(match.2), let seconds = Double(match.3) else { return nil }
        let hours = match.1.flatMap { Double($0) }
        if hours != nil, minutes > 59 { return nil }
        let total = (hours ?? 0) * 3600 + minutes * 60 + seconds
        return total > 0 ? total : nil
    }

    /// Checks a finish time and writes it one way ("3:29:41"). Mirrors `parseFinishTime` in shared/races.ts.
    static func finishTime(_ text: String, distance: String) throws -> String {
        guard let seconds = clockSeconds(text) else {
            throw refused(String(localized: "Enter the finish time as h:mm:ss or mm:ss, like 1:40:05 or 22:31."))
        }
        let time = LocalHealthAnalytics.formatFinishTime(seconds)
        if let meters = LocalHealthAnalytics.parseRaceDistanceMeters(distance), meters / seconds > maxRaceSpeed {
            throw refused(String(localized: "\(time) is too fast for \(distance). Enter hours, minutes and seconds, like 1:40:05."))
        }
        return time
    }

    /// The race as it's saved. Mirrors `POST /api/races` in server/trainingRoutes.ts.
    static func race(_ draft: RaceDraft, today: String) throws -> RaceDraft {
        var race = draft
        race.distance = draft.distance.trimmingCharacters(in: .whitespacesAndNewlines)
        race.name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines).nonEmpty ?? race.distance
        guard DateFormatting.parseDay(race.date) != nil else { throw refused(String(localized: "Choose the day of the race.")) }
        guard !race.distance.isEmpty else { throw refused(String(localized: "Race distance is required.")) }
        race.finishTime = draft.finishTime.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !race.finishTime.isEmpty else {
            race.finishRunId = nil
            return race
        }
        race.finishTime = try finishTime(race.finishTime, distance: race.distance)
        guard race.date <= today else { throw refused(String(localized: "A race that hasn't been run yet can't have a finish time.")) }
        return race
    }

    // MARK: - Courses

    private static let maxNameLength = 60
    private static let maxNotesLength = 500
    private static let maxSplits = 60
    private static let courseMeters = 100.0...50_000.0
    private static let minSplitGap = 50.0
    /// GPS can put both ends of a stretch this much too far apart in all.
    private static let gpsSlack = 30.0

    /// The course as it's saved. Mirrors `parseCourseFields` in shared/courses.ts.
    static func course(_ draft: CourseDraft) throws -> CourseDraft {
        let isTrack = draft.track == true
        var course = draft
        course.track = isTrack ? true : nil
        course.name = draft.name.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !course.name.isEmpty else {
            throw refused(isTrack ? String(localized: "Give the track a name.") : String(localized: "Give the course a name."))
        }
        guard course.name.utf16.count <= maxNameLength else {
            throw refused(String(localized: "Keep the name under \(maxNameLength + 1) characters."))
        }
        course.notes = draft.notes.trimmingCharacters(in: .whitespacesAndNewlines)
        guard course.notes.utf16.count <= maxNotesLength else {
            throw refused(String(localized: "Keep the notes under \(maxNotesLength + 1) characters."))
        }
        let length = isTrack ? 400 : draft.distanceMeters
        guard courseMeters.contains(length) else {
            throw refused(String(localized: "The measured distance must be from 100 m to 50 km."))
        }
        course.distanceMeters = (length * 10).rounded() / 10
        guard let start = point(draft.start) else {
            throw refused(isTrack ? String(localized: "Set the start line.") : String(localized: "Set the start point."))
        }
        guard let end = isTrack ? start : point(draft.end) else { throw refused(String(localized: "Set the end point.")) }
        (course.start, course.end) = (start, end)

        guard draft.splits.count <= maxSplits else {
            throw refused(String(localized: "A course can have up to \(maxSplits) splits."))
        }
        course.splits = try draft.splits.map { split in
            guard split.meters.isFinite, let at = point(split.point) else {
                throw refused(String(localized: "Every split needs its distance from the start and a point."))
            }
            return Course.Split(meters: (split.meters * 10).rounded() / 10, latitude: at.latitude, longitude: at.longitude)
        }.sorted { $0.meters < $1.meters }
        if isTrack {
            guard course.splits.count == 1 else { throw refused(String(localized: "Set the 200 m line.")) }
            course.splits[0].meters = 200
            guard gap(start, course.splits[0].point) >= minSplitGap else {
                throw refused(String(localized: "The start line and the 200 m line are in the same place. They are on opposite sides of the track."))
            }
        }

        var marks: [(meters: Double, point: Coordinate)] = [(0, start)]
        marks += course.splits.map { ($0.meters, $0.point) }
        marks.append((course.distanceMeters, end))
        for (from, to) in zip(marks, marks.dropFirst()) where to.meters - from.meters < minSplitGap {
            throw refused(String(localized: "Splits must be between the start and end, at least 50 m apart."))
        }
        // No path is shorter than a straight line, so this catches a wrong point or distance.
        for (index, a) in marks.enumerated() {
            for b in marks.dropFirst(index + 1) {
                let straight = gap(a.point, b.point)
                guard straight > b.meters - a.meters + gpsSlack else { continue }
                func label(_ meters: Double) -> String {
                    meters == 0 ? String(localized: "start") : meters == course.distanceMeters
                        ? String(localized: "end") : String(localized: "\(meters.formatted()) m split")
                }
                let (apart, measured) = (Int(straight.rounded()), Int((b.meters - a.meters).rounded()))
                throw refused(String(localized: "The \(label(a.meters)) and \(label(b.meters)) are \(apart) m apart in a straight line, more than the \(measured) m measured between them. Check the points and distances."))
            }
        }
        return course
    }

    /// To seven decimals, about a centimeter. Nil when it isn't on Earth.
    private static func point(_ raw: Coordinate) -> Coordinate? {
        guard abs(raw.latitude) <= 90, abs(raw.longitude) <= 180 else { return nil }
        return Coordinate(latitude: (raw.latitude * 1e7).rounded() / 1e7, longitude: (raw.longitude * 1e7).rounded() / 1e7)
    }

    /// Mirrors `pointGapMeters` in shared/courses.ts. `Coordinate.distance` is flat, which is off over a long course.
    private static func gap(_ a: Coordinate, _ b: Coordinate) -> Double {
        let rad = Double.pi / 180
        let h = pow(sin((b.latitude - a.latitude) * rad / 2), 2)
            + cos(a.latitude * rad) * cos(b.latitude * rad) * pow(sin((b.longitude - a.longitude) * rad / 2), 2)
        return 2 * 6_371_008.8 * asin(min(1, h.squareRoot()))
    }
}
