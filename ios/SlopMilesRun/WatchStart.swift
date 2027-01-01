import Foundation
import HealthKit

/// What the iPhone asks about a workout it wants started on the watch. The watch answers each with a
/// `StartAnswer`, and does nothing twice, so the iPhone can ask again when an answer got lost.
nonisolated struct StartCommand: Codable, Sendable {
    enum Action: Codable, Sendable {
        /// Warms up the sensors for this workout, without recording. The whole plan goes along, in case
        /// the watch doesn't have the latest.
        case prepare(WatchPlan)
        /// Only asks how it's going.
        case check
        /// Without a shoe when none was picked.
        case start
        /// The shoe picked on the iPhone for the run that's ready, or nil for no shoe.
        case wear(WatchShoe?)
        /// Goes back without having recorded anything. Doesn't touch a workout that has started.
        case cancel
    }

    /// `WatchPlan.id`
    var plan: String
    var action: Action
    /// With `.start`, the speeds the iPhone showed for the `belts` of `StartAnswer.Readiness`, by row.
    var belts: [String: Double]?

    func encoded() throws -> Data { try DeviceMessage.encode(self) }
    init?(encoded data: Data) {
        guard let command = DeviceMessage.decode(StartCommand.self, from: data) else { return nil }
        self = command
    }

    init(plan: String, action: Action, belts: [String: Double]? = nil) { (self.plan, self.action, self.belts) = (plan, action, belts) }
}

/// A step that doesn't say what to set the belt to, which the athlete has to before the run starts.
nonisolated struct BeltChoice: Codable, Sendable, Equatable, Identifiable {
    /// `RunStep.row`
    var row: String
    /// "Warm up · 10 min"
    var name: String
    /// In meters per second: what was chosen, or until then what it was last time.
    var speed: Double

    var id: String { row }
}

/// Where the watch is with the workout the iPhone asked about.
nonisolated enum StartAnswer: Codable, Sendable {
    /// What the sensors have found so far.
    struct Readiness: Codable, Sendable, Equatable {
        enum GPS: String, Codable, Sendable { case finding, ready, denied }

        var heartRate: Double?
        /// Nil for a workout that needs none.
        var gps: GPS?
        /// Health won't save the route. Nil from a watch app that doesn't say.
        var isRouteOff: Bool?
        /// "Road", or the track or course it's on.
        var place: String?
        /// It's a run, which can be tagged with a shoe. Nil from a watch app that doesn't know shoes.
        var takesShoe: Bool?
        /// The one picked on either device.
        var shoe: WatchShoe?
        /// Nil when the plan gives every speed, off a treadmill, and from a watch app that doesn't ask.
        var belts: [BeltChoice]?
    }

    /// Setting up, or waiting for the athlete to allow Health access.
    case starting
    case ready(Readiness)
    case running(LiveWorkout)
    /// Another workout is going on, or waits to be saved.
    case busy
    /// The watch isn't getting this workout ready, or was told not to.
    case gone
    /// With the reason, in words for the athlete.
    case failed(String)

    func encoded() throws -> Data { try DeviceMessage.encode(self) }
    /// Nil when it's from a version of the watch app that doesn't know the question.
    init?(encoded data: Data) {
        guard let answer = DeviceMessage.decode(StartAnswer.self, from: data) else { return nil }
        self = answer
    }
}

/// How the devices write what they send each other. Compressed: repeats of a step are nearly the same text.
nonisolated enum DeviceMessage {
    static func encode(_ value: some Encodable) throws -> Data {
        try (JSONEncoder().encode(value) as NSData).compressed(using: .zlib) as Data
    }

    static func decode<T: Decodable>(_: T.Type, from data: Data) -> T? {
        guard let json = try? (data as NSData).decompressed(using: .zlib) as Data else { return nil }
        return try? JSONDecoder().decode(T.self, from: json)
    }
}

nonisolated extension WatchPlan {
    /// What Health calls this kind of workout, which is all the iPhone can open the watch app with.
    var healthConfiguration: HKWorkoutConfiguration {
        let configuration = HKWorkoutConfiguration()
        switch self {
        case .run(let plan):
            configuration.activityType = .running
            configuration.locationType = plan.isTreadmill ? .indoor : .outdoor
        case .strength(let plan):
            configuration.activityType = (plan.structure.activity ?? .traditional).healthActivity
            configuration.locationType = .indoor
        }
        return configuration
    }
}
