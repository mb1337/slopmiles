import Foundation
@testable import SlopMiles
import Testing

@Suite("The athlete's own workouts")
struct WorkoutLibraryTests {
    /// A server that keeps saved workouts, as far as the library can tell.
    private final class FakeServer {
        var workouts: [SavedWorkout] = []
        var error: APIError?
        /// Runs while a request is on its way.
        var meanwhile: (() -> Void)?

        var remote: WorkoutLibrary.Remote {
            func answer(_ change: () -> Void = {}) async throws -> [SavedWorkout] {
                if let error { throw error }
                change()
                await Task.yield()
                let action = meanwhile
                meanwhile = nil
                action?()
                return workouts
            }
            return WorkoutLibrary.Remote(
                list: { try await answer() },
                put: { saved in
                    try await answer {
                        self.workouts.removeAll { $0.id == saved.id }
                        self.workouts.append(saved)
                    }
                },
                delete: { id in try await answer { self.workouts.removeAll { $0.id == id } } }
            )
        }
    }

    private let file = URL.temporaryDirectory.appending(path: "\(UUID().uuidString)/workouts.json")
    private let server = URL(string: "http://one.test")!

    private func workout(_ title: String) -> WorkoutTemplate {
        WorkoutTemplate(title: title, workoutType: .easy, targetDurationMinutes: 30)
    }

    @Test func keepsWorkoutsBetweenLaunches() {
        let library = WorkoutLibrary(file: file)
        let saved = library.save(workout("Mine"))
        for index in 0..<12 { library.markStarted(workout("Try \(index)"), savedID: nil) }
        library.markStarted(workout("Try 5"), savedID: nil)
        library.markStarted(saved.workout, savedID: saved.id)

        let again = WorkoutLibrary(file: file)
        #expect(again.saved.map(\.workout.title) == ["Mine"])
        #expect(again.saved[0].lastUsedAt != nil)
        #expect(again.recent.count == 10)
        #expect(again.recent[0].workout.title == "Try 5")
        #expect(again.problem == nil)
    }

    @Test func aDamagedFileIsKept() throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: file)
        let library = WorkoutLibrary(file: file)
        #expect(library.problem != nil)
        library.save(workout("New"))

        let files = try FileManager.default.contentsOfDirectory(at: file.deletingLastPathComponent(), includingPropertiesForKeys: nil)
        #expect(files.count == 2)
        let kept = try #require(files.first { $0.lastPathComponent != file.lastPathComponent })
        #expect(try Data(contentsOf: kept) == Data("not json".utf8))
    }

    @Test func connectingBringsBothSidesTogether() async {
        let library = WorkoutLibrary(file: file)
        library.save(workout("From the phone"))
        let fake = FakeServer()
        fake.workouts = [SavedWorkout(id: "s", workout: workout("From the server"), createdAt: "2026-12-01", updatedAt: "2026-12-01")]
        library.connect(to: server, fake.remote)
        await library.finishSync()
        #expect(Set(library.saved.map(\.workout.title)) == ["From the phone", "From the server"])
        #expect(fake.workouts.count == 2)

        // Another device deleted one.
        fake.workouts.removeAll { $0.id != "s" }
        library.sync()
        await library.finishSync()
        #expect(library.saved.map(\.id) == ["s"])

        // Signed out, and paired with a new server that has nothing yet.
        library.disconnect()
        #expect(library.saved.map(\.id) == ["s"])
        let other = FakeServer()
        library.connect(to: URL(string: "http://two.test")!, other.remote)
        await library.finishSync()
        #expect(other.workouts.map(\.id) == ["s"])
        #expect(library.saved.map(\.id) == ["s"])
    }

    @Test func changesOfflineArriveLater() async {
        let library = WorkoutLibrary(file: file)
        let fake = FakeServer()
        library.connect(to: server, fake.remote)
        let (kept, gone) = (library.save(workout("Kept")), library.save(workout("Gone")))
        await library.finishSync()
        #expect(fake.workouts.count == 2)

        // Also how a server from before saved workouts answers.
        fake.error = .server(status: 404, message: "Not found")
        library.update(id: kept.id, workout("Changed"))
        library.delete(id: gone.id)
        await library.finishSync()
        #expect(library.saved.map(\.workout.title) == ["Changed"])

        fake.error = nil
        library.sync()
        await library.finishSync()
        #expect(fake.workouts.map(\.workout.title) == ["Changed"])
        #expect(library.saved.map(\.workout.title) == ["Changed"])
    }

    @Test func aChangeDuringASyncIsNotUndone() async {
        let library = WorkoutLibrary(file: file)
        let fake = FakeServer()
        let saved = library.save(workout("First"))
        fake.meanwhile = { library.update(id: saved.id, workout("Second")) }
        library.connect(to: server, fake.remote)
        await library.finishSync()
        #expect(library.saved.map(\.workout.title) == ["Second"])
        #expect(fake.workouts.map(\.workout.title) == ["Second"])
    }

    @Test func theWatchGetsAsMuchAsFits() {
        let library = WorkoutLibrary(file: file)
        #expect(library.watchPlans().count == WorkoutTemplate.starters.count)
        let how = String(repeating: "x", count: 200)
        let long = StrengthStructure(blocks: [.init(repeat: 1, steps: (0..<100).map {
            StrengthStep(name: "Exercise \($0)", reps: "10", purpose: "work", description: how)
        })])
        for index in 0..<30 {
            library.save(WorkoutTemplate(title: "\(index)", workoutType: .strength, strengthStructure: long))
        }
        #expect((1..<5).contains(library.watchPlans().count))
    }
}

@Suite("Workout files")
struct WorkoutFileTests {
    /// The web app's tests read the same cases, so a file means the same there.
    @Test func readsTheFilesTheWebReads() throws {
        let url = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../tests/fixtures/workout-files/cases.json")
        let cases = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        #expect(cases.count > 20)
        for item in cases {
            let name = try #require(item["name"] as? String)
            let data = try JSONSerialization.data(withJSONObject: #require(item["file"]))
            guard let reads = item["reads"] as? NSDictionary else {
                #expect(throws: WorkoutFile.Problem.self, "\(name)") { try WorkoutFile.read(data) }
                continue
            }
            let written = switch try WorkoutFile.read(data) {
            case .workout(let workout): try WorkoutFile(workout).encoded()
            case .week(let week): try WorkoutFile.encode(week)
            }
            #expect(try JSONSerialization.jsonObject(with: written) as? NSDictionary == reads, "\(name)")
        }
    }

    private let intervals = WorkoutTemplate(
        title: "3 × 800 m", workoutType: .intervals, courseId: "home-loop", structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 600),
            blocks: [.init(repeat: 3, steps: [
                WorkoutStep(distanceMeters: 800, minSpeedMps: 4, maxSpeedMps: 4.2, purpose: "work"),
                WorkoutStep(durationSeconds: 120, purpose: "recovery"),
            ])]
        )
    )

    @Test func aSharedFileHasNothingPrivateAndReadsBack() throws {
        let data = try WorkoutFile(intervals).encoded()
        #expect(!String(decoding: data, as: UTF8.self).contains("home-loop"))
        var expected = intervals
        expected.courseId = nil
        #expect(try WorkoutFile(data: data).workout == expected)
    }

    @Test func theStartersAreValid() throws {
        for workout in WorkoutTemplate.starters {
            #expect(try workout.validated() == workout)
            // Opened in the editor and saved without a change.
            #expect(try workout.expanded.simplified.validated().lines(units: .km) == workout.lines(units: .km))
        }
    }

    @Test(arguments: [
        #"{"title":"A workout"}"#,
        #"{"format":"slopmiles","version":1,"kind":"week","days":[]}"#,
        #"{"format":"slopmiles","version":1,"kind":"week","days":[{"day":"Someday","workout":{"title":"T","workoutType":"easy","targetDurationMinutes":30}}]}"#,
        #"{"format":"slopmiles","version":1,"kind":"week","days":[{"day":"Monday"}]}"#,
        #"{"format":"slopmiles","version":2,"kind":"workout","workout":{"title":"T","workoutType":"easy"}}"#,
        #"{"format":"slopmiles","version":1,"kind":"workout","workout":{"title":"T","workoutType":"swim"}}"#,
        #"{"format":"slopmiles","version":1,"kind":"workout","workout":{"title":"T","workoutType":"easy","structure":{"blocks":[{"repeat":1000000000,"steps":[{"purpose":"work","durationSeconds":60}]}]}}}"#,
        #"{"format":"slopmiles","version":1,"kind":"workout","workout":{"title":"T","workoutType":"easy","structure":{"blocks":[{"repeat":1,"steps":[{"purpose":"work","durationSeconds":-5}]}]}}}"#,
    ])
    func refusesWhatItCannotUse(json: String) {
        #expect(throws: WorkoutFile.Problem.self) { try WorkoutFile.read(Data(json.utf8)) }
    }

    /// Health carries the workout from the watch to the iPhone.
    @Test func theWatchSavesWhatItWasStartedAs() throws {
        guard case .run(let run) = intervals.watchPlan(date: "2026-12-30").fresh(on: "2026-12-31") else { return }
        #expect(run.date == "2026-12-31")
        let saved = try #require(WorkoutTemplate(healthValue: run.template?.healthValue))
        #expect(saved.structure == intervals.structure)
        #expect(saved.workoutType == .intervals)
        #expect(saved.courseId == nil)
        #expect(intervals.watchPlan(date: "").id != intervals.watchPlan(date: "").id)

        // One of the plan's says nothing, and neither does a plan from an older iPhone app.
        let old = #"{"id":"1","date":"2026-12-30","title":"Easy","isTreadmill":false,"minutes":30,"meters":0,"isDone":false}"#
        #expect(try JSONDecoder().decode(RunPlan.self, from: Data(old.utf8)).template == nil)
    }
}
