import Foundation
import Testing
import UIKit
@testable import SlopMiles

@Suite("API contract")
struct APIContractTests {
    @Test func decodesServerMeta() throws {
        let json = """
        {"app":"slopmiles","apiVersion":4,"minSupportedApiVersion":3,"authRequired":true,
         "authMethods":["cookie","bearer"],"serverTime":"2026-12-12T15:04:05.000Z"}
        """
        let meta = try JSONDecoder().decode(ServerMeta.self, from: Data(json.utf8))
        #expect(meta.authRequired)
        #expect(throws: Never.self) { try APIClient.validate(meta) }
    }

    @Test func decodesSchedulerStatusWithLastCompletedJob() throws {
        let json = """
        {"cronExpression":"0 18 * * 0","enabled":true,"nextRunIso":null,"isRunningNow":false,
         "activeJob":null,"recentLogs":[],
         "lastCompletedJob":{"id":"j1","kind":"initial_assessment","startedAt":"2026-12-12T15:00:00.000Z",
           "finishedAt":"2026-12-12T15:04:00.000Z","status":"error","message":"No runs found."}}
        """
        let status = try JSONDecoder().decode(SchedulerStatus.self, from: Data(json.utf8))
        #expect(status.activeJob == nil)
        #expect(status.lastCompletedJob?.kind == "initial_assessment")
        #expect(status.lastCompletedJob?.failed == true)
        #expect(status.lastCompletedJob?.message == "No runs found.")
    }

    @Test func rejectsIncompatibleServers() {
        var meta = ServerMeta(app: "slopmiles", apiVersion: 1, minSupportedApiVersion: 1, authRequired: true, authMethods: [], serverTime: "")
        meta.minSupportedApiVersion = APIClient.apiVersion + 1
        meta.apiVersion = APIClient.apiVersion + 1
        #expect(throws: APIError.appTooOld(serverMin: APIClient.apiVersion + 1)) { try APIClient.validate(meta) }

        meta.minSupportedApiVersion = 0
        meta.apiVersion = APIClient.apiVersion - 1
        #expect(throws: APIError.serverTooOld(serverVersion: APIClient.apiVersion - 1)) { try APIClient.validate(meta) }

        meta.app = "something-else"
        #expect(throws: APIError.notSlopMiles) { try APIClient.validate(meta) }
    }

    @Test(arguments: [
        ("192.168.1.50:3001", "http://192.168.1.50:3001"),
        ("http://nas.local:3001/", "http://nas.local:3001"),
        ("https://box.tail1234.ts.net/api", "https://box.tail1234.ts.net"),
        ("  http://10.0.0.2:3001//  ", "http://10.0.0.2:3001"),
    ])
    func normalizesServerURLs(input: String, expected: String) {
        #expect(APIClient.normalizeServerURL(input)?.absoluteString == expected)
    }

    @Test(arguments: ["", "ftp://host", "not a url", "http://"])
    func rejectsBadServerURLs(input: String) {
        #expect(APIClient.normalizeServerURL(input) == nil)
    }

    @Test func decodesReportAndToleratesUnknownWorkoutTypes() throws {
        let json = """
        {"report":{"id":"r1","createdAt":"2026-12-07T12:00:00.000Z","weekStartDate":"2026-11-30",
          "weekEndDate":"2026-12-06","planStartDate":"2026-12-07","planEndDate":"2026-12-13",
          "dataSource":"demo","generatorMode":"codex_cli","modelUsed":"gpt","triggerType":"scheduled",
          "runsCount":4,"totalDistanceKm":40.2,"totalMovingSeconds":14400,"totalElevationMeters":120,
          "avgHeartrate":null,"runsSnapshot":[],
          "analysis":{"reviewMarkdown":"## Nice week","plan":[
            {"id":"w1","dayOfWeek":"Monday","date":"2026-12-07","title":"Easy","workoutType":"easy",
             "targetDistanceKm":8,"targetDurationMinutes":45,"targetPaceDescription":"easy",
             "targetHrZone":"Z2","details":"","rationale":"","strengthAddon":"None"},
            {"id":"w2","dayOfWeek":"Tuesday","date":"2026-12-08","title":"Mystery","workoutType":"aqua_jog",
             "targetDistanceKm":0,"targetDurationMinutes":30,"targetPaceDescription":"",
             "targetHrZone":"","details":"","rationale":"","strengthAddon":"Core circuit"}
          ],"followUpQuestions":[{"id":"q1","question":"How's the calf?","askedAt":"2026-12-07T12:00:00Z"}]}}}
        """
        let report = try JSONDecoder().decode(ReportResponse.self, from: Data(json.utf8)).report
        #expect(report.analysis.plan.map(\.workoutType) == [.easy, .other])
        #expect(report.analysis.plan[0].normalizedStrengthAddon == nil)
        #expect(report.analysis.plan[1].normalizedStrengthAddon == "Core circuit")
        #expect(report.unansweredQuestions.count == 1)
        #expect(report.covers("2026-12-10"))
    }

    @Test func decodesCoachProposal() throws {
        let json = """
        {"id":"m1","role":"assistant","content":"Moved it.","createdAt":"2026-12-07T12:00:00Z",
         "actions":{"proposal":{"status":"pending","workouts":[{"date":"2026-12-09","dayOfWeek":"Wednesday",
           "previousTitle":"Tempo","newTitle":"Easy","previousType":"tempo","newType":"easy",
           "previousDurationMinutes":50,"newDurationMinutes":40,"changeSummary":"Tempo → easy",
           "patch":{}}]}}}
        """
        let message = try JSONDecoder().decode(CoachChatMessage.self, from: Data(json.utf8))
        #expect(message.role == .assistant)
        #expect(message.actions?.proposal?.status == .pending)
        #expect(message.actions?.proposal?.workouts?.first?.changeSummary == "Tempo → easy")
    }
}

@Suite("Training logic")
struct TrainingLogicTests {
    private func report(id: String, start: String, end: String, created: String) -> WeeklyReport {
        WeeklyReport(
            id: id, createdAt: created, amendedAt: nil,
            weekStartDate: start, weekEndDate: end, planStartDate: start, planEndDate: end,
            generatorMode: "demo", modelUsed: "demo", triggerType: "manual",
            runsCount: 0, totalDistanceKm: 0, totalMovingSeconds: 0, totalElevationMeters: 0, avgHeartrate: nil,
            analysis: WeeklyReviewAnalysis(reviewMarkdown: "", plan: []), planVdot: nil
        )
    }

    @Test func followUpAnswersStayWithTheirReport() {
        var report = report(id: "a", start: "2026-12-07", end: "2026-12-13", created: "2026-12-06T18:00:00Z")
        report.analysis.followUpQuestions = [
            CoachFollowUpQuestion(id: "open", question: "?", askedAt: ""),
            CoachFollowUpQuestion(id: "blank", question: "?", askedAt: ""),
            CoachFollowUpQuestion(id: "done", question: "?", askedAt: "", answer: "Yes"),
        ]
        let drafts = ["open": " Fine ", "blank": "  ", "done": "Again", "other-week": "Sore"]
        #expect(report.openAnswers(in: drafts) == ["open": "Fine"])
    }

    @Test func onlyTheLatestRunningPlanCanBeAmended() {
        var older = report(id: "older", start: "2026-12-07", end: "2026-12-13", created: "2026-12-06T18:00:00Z")
        var latest = report(id: "latest", start: "2026-12-14", end: "2026-12-20", created: "2026-12-13T18:00:00Z")
        older.analysis.reviewMarkdown = "Good week"
        latest.analysis.reviewMarkdown = "Good week"
        let reports = [older, latest]
        #expect(reports.canAmendPlan(of: latest, today: "2026-12-20"))
        #expect(!reports.canAmendPlan(of: latest, today: "2026-12-21"))
        #expect(!reports.canAmendPlan(of: older, today: "2026-12-13"))

        // A week planned by hand for later doesn't take its place.
        var handBuilt = report(id: "mine", start: "2026-12-21", end: "2026-12-27", created: "2026-12-14T18:00:00Z")
        handBuilt.generatorMode = "manual"
        #expect((reports + [handBuilt]).canAmendPlan(of: latest, today: "2026-12-20"))
    }

    @Test func defaultTimesFollowTheWorkoutsDate() throws {
        func workout(day: String, date: String) throws -> PlannedWorkout {
            try JSONDecoder().decode(PlannedWorkout.self, from: Data("""
            {"id":"w","dayOfWeek":"\(day)","date":"\(date)","title":"Run","workoutType":"easy",
             "targetDistanceKm":5,"targetDurationMinutes":30}
            """.utf8))
        }
        let defaults = ["monday": "06:15", "sunday": "09:30"]
        // 2026-12-14 is a Monday, whatever the coach wrote.
        #expect(try workout(day: "Sun", date: "2026-12-14").resolvedScheduledTime(defaults: defaults) == "06:15")
        #expect(try workout(day: "Sunday", date: "2026-12-20").resolvedScheduledTime(defaults: defaults) == "09:30")
        #expect(try workout(day: "Sunday", date: "soon").resolvedScheduledTime(defaults: defaults) == "09:30")
        #expect(try workout(day: "Sunday", date: "2026-12-19").resolvedScheduledTime(defaults: nil) == "08:00")
    }

    /// Mirrors `isStrengthCompletionLocked`, `isWorkoutScheduleSettled` and `describeSyncedStrength`.
    @Test func healthStrengthLocksTheDayAndReplacesItsSchedule() throws {
        let strength = """
        "matchedStrength":{"workoutId":"hk","activityType":"traditionalStrengthTraining",
          "startDate":"2026-12-08T14:00:00Z","endDate":"2026-12-08T14:30:00Z","timeZone":"America/Chicago",
          "durationSeconds":1800,"activeEnergyKcal":213,"averageHeartrate":119,"effortScore":6}
        """
        func workout(_ fields: String) throws -> PlannedWorkout {
            try JSONDecoder().decode(PlannedWorkout.self, from: Data("""
            {"id":"w","dayOfWeek":"Tuesday","date":"2026-12-08","title":"Lift","targetDistanceKm":0,
             "targetDurationMinutes":30,\(fields)}
            """.utf8))
        }
        let day = try workout(#""workoutType":"strength","completed":true,"completionSource":"synced_health","# + strength)
        #expect(day.isStrengthLocked)
        #expect(day.isScheduleSettled)
        #expect(day.syncedStrength?.localStartTime(fallback: .gmt) == "08:00")
        #expect(day.syncedStrength?.summary(fallback: .gmt).dropFirst() == ["30m", "213 kcal"])
        #expect(day.syncedStrength?.telemetry(fallback: .gmt).dropFirst() == ["30m", "213 kcal", "Avg 119 bpm", "Effort 6/10"])
        #expect(day.syncedStrength?.activityLabel == "Strength Training")

        let manual = try workout(#""workoutType":"strength","completed":true,"completionSource":"manual""#)
        #expect(!manual.isStrengthLocked)
        #expect(!manual.isScheduleSettled)

        // A run day's add-on is locked, but the run is still to come.
        let addon = try workout(#""workoutType":"easy","strengthAddon":"Core","strengthCompleted":true,"strengthCompletionSource":"synced_health","# + strength)
        #expect(addon.isStrengthLocked)
        #expect(!addon.isScheduleSettled)
    }

    /// Same totals as `combineRuns` in shared/workoutSession.ts.
    @Test func combinesAWorkoutsRunsIntoOneSession() throws {
        func matched(_ id: String, meters: Double, seconds: Double, heartRate: Double?) -> MatchedSyncedRun {
            MatchedSyncedRun(
                runId: id, name: id, sportType: "Run", startDate: "2026-12-12T15:00:00Z",
                distanceMeters: meters, movingTimeSeconds: seconds, averageSpeedMps: 4.2, averageHeartrate: heartRate
            )
        }
        func loaded(_ id: String, meters: Double, seconds: Double) throws -> SyncedRun {
            try JSONDecoder().decode(SyncedRun.self, from: Data("""
            {"id":"\(id)","name":"\(id)","sportType":"Run","startDate":"2026-12-12T15:00:00Z","distanceMeters":\(meters),
             "movingTimeSeconds":\(seconds),"elapsedTimeSeconds":\(seconds),"totalElevationGainMeters":0,
             "averageSpeedMps":4,"averageHeartrate":180,"source":"apple_health"}
            """.utf8))
        }
        let warmup = matched("warmup", meters: 4000, seconds: 1500, heartRate: 130)
        let race = matched("race", meters: 5000, seconds: 1200, heartRate: 180)
        let cooldown = matched("cooldown", meters: 2000, seconds: 900, heartRate: nil)

        var workout = try JSONDecoder().decode(PlannedWorkout.self, from: Data("""
        {"id":"w","dayOfWeek":"Saturday","date":"2026-12-12","title":"5K","workoutType":"race",
         "targetDistanceKm":10,"targetDurationMinutes":60}
        """.utf8))
        var day = TrainingDay(
            date: "2026-12-12", weekday: 7, isToday: true, isPast: false, isFuture: false,
            workout: workout, workoutReportID: "r", runs: [], races: []
        )
        #expect(day.sessionTotals(of: workout) == nil)

        // An older server sends only `matchedRun`; a single run keeps its own averages.
        workout.matchedRun = race
        day.workout = workout
        #expect(day.sessionTotals(of: workout)?.averageSpeedMps == 4.2)

        workout.matchedRuns = [warmup, race, cooldown]
        day.workout = workout
        let totals = try #require(day.sessionTotals(of: workout))
        #expect(totals.distanceMeters == 11000)
        #expect(totals.movingTimeSeconds == 3600)
        // The cooldown recorded no heart rate, so it doesn't count.
        let speed: Double = 11000 / 3600
        let heartRate: Double = (130 * 1500 + 180 * 1200) / 2700
        #expect(totals.averageSpeedMps == speed)
        #expect(totals.averageHeartrate == heartRate)

        // Loaded runs win over the plan's summaries.
        day.runs = [try loaded("other", meters: 900, seconds: 300), try loaded("race", meters: 5100, seconds: 1200)]
        #expect(day.sessionTotals(of: workout)?.distanceMeters == 11100)
        #expect(day.runs(of: workout).map(\.id) == ["race"])
    }

    /// Same rows as "reads a warmup, race and cooldown" and "describes the result" in tests/workoutComparison.test.ts.
    @Test func comparesEachPartOfAStructuredWorkout() throws {
        let response = try JSONDecoder().decode(WorkoutComparisonResponse.self, from: Data("""
        {"comparison":{"estimated":false,"steps":[
          {"kind":"warmup","planned":{"repeat":1,"durationSeconds":900},"completed":1,
           "pieces":[{"durationSeconds":840,"distanceMeters":2400,"averageSpeedMps":2.86}],
           "average":{"durationSeconds":840,"distanceMeters":2400,"averageSpeedMps":2.86}},
          {"kind":"work","planned":{"repeat":4,"distanceMeters":800,"minSpeedMps":4,"maxSpeedMps":4.3,"splitMeters":200},"completed":2,"optionalCompleted":1,
           "pieces":[{"durationSeconds":190,"distanceMeters":800,"averageSpeedMps":4.2},
                     {"durationSeconds":200,"distanceMeters":800,"averageSpeedMps":4}],
           "average":{"durationSeconds":195,"distanceMeters":800,"averageSpeedMps":4.1}},
          {"kind":"recovery","planned":{"repeat":4,"durationSeconds":120},"completed":0,"pieces":[]},
          {"kind":"cooldown","planned":{"repeat":1,"distanceMeters":1609},"completed":0,"pieces":[]}]}}
        """.utf8))
        let rows = try #require(response.comparison).rows(units: UnitFormatter(units: .km), paceCue: "5K effort")
        #expect(rows == [
            PlanVsActualRow(label: "Warmup", planned: "15 min", actual: "14m"),
            PlanVsActualRow(label: "4 × 800 m", planned: "3:06–3:20", actual: "3:15", note: "2 of 4 · +1 optional · 4:04 /km · slowest 3:20"),
            PlanVsActualRow(label: "Cooldown", planned: "1.6 km", actual: nil),
        ])
    }

    /// Same rounding and cutoff as `workoutEffortLabel` in shared/workoutEffort.ts.
    @Test(arguments: [
        (0.0, 0.9, WorkoutEffort.Verdict.muchEasier),
        (1.4, 0.9, .littleEasier),
        (1.5, 0.5, .asPlanned),
        (4.0, 0.9, .muchHarder),
        (4.0, 0.49, nil),
    ] as [(Double, Double, WorkoutEffort.Verdict?)])
    func readsEffortLikeTheWebApp(score: Double, confidence: Double, expected: WorkoutEffort.Verdict?) {
        #expect(WorkoutEffort(score: score, confidence: confidence).verdict == expected)
    }

    @Test func onlyCrossAndStrengthAreManuallyCompletable() {
        #expect(WorkoutType.allCases.filter(\.isManuallyCompletable) == [.strength, .cross])
    }
}

@Suite("Formatting")
struct FormattingTests {
    @Test func formatsDistanceAndPace() {
        let mi = UnitFormatter(units: .mi)
        #expect(mi.distance(meters: 1609.344 * 5) == "5.0 mi")
        #expect(mi.pace(speedMps: 1609.344 / 480) == "8:00 /mi")

        let km = UnitFormatter(units: .km)
        #expect(km.distance(km: 21.0975) == "21.1 km")
        #expect(km.pace(speedMps: 1000 / 300) == "5:00 /km")
        #expect(km.pace(speedMps: 0) == "—")
    }

    @Test func formatsDurations() {
        #expect(UnitFormatter.duration(seconds: 3723) == "1:02:03")
        #expect(UnitFormatter.duration(seconds: 2710) == "45:10")
        #expect(UnitFormatter.minutes(45) == "45 min")
        #expect(UnitFormatter.minutes(75) == "1h 15m")
        #expect(UnitFormatter.minutes(120) == "2h 0m")
    }

    @Test func parsesDaysAndTimestamps() throws {
        #expect(DateFormatting.daysBetween("2026-12-12", "2026-12-25") == 13)
        #expect(DateFormatting.parseTimestamp("2026-12-12T15:04:05.123Z") != nil)
        #expect(DateFormatting.parseTimestamp("2026-12-12T15:04:05Z") != nil)
        #expect(DateFormatting.countdown(to: "2026-12-13", from: "2026-12-12") == "Tomorrow")

        // An evening in Chicago is already the next day in UTC.
        let chicago = try #require(TimeZone(identifier: "America/Chicago"))
        #expect(DateFormatting.monthDay(ofTimestamp: "2026-12-16T03:26:00.000Z", in: chicago) == DateFormatting.monthDay("2026-12-15"))
    }
}

@Suite("Markdown")
struct MarkdownTests {
    @Test func parsesBlocks() {
        let blocks = MarkdownBlock.parse("""
        ## Summary
        Good **week**.
        Second line.

        - one
          - nested
        1. first
        > quote

        | A | B |
        |---|:-:|
        | 1 | 2 |

        ---
        ```
        code
        ```
        """)
        #expect(blocks == [
            .heading(level: 2, text: "Summary"),
            .paragraph("Good **week**.\nSecond line."),
            .listItem(marker: .bullet, indent: 0, text: "one"),
            .listItem(marker: .bullet, indent: 1, text: "nested"),
            .listItem(marker: .number("1"), indent: 0, text: "first"),
            .quote("quote"),
            .table(header: ["A", "B"], rows: [["1", "2"]]),
            .rule,
            .code("code"),
        ])
    }

    @Test func stripsUnsafeLinks() {
        let safe = MarkdownBlock.inline("[ok](https://example.com)")
        #expect(safe.runs.contains { $0.link != nil })
        let unsafe = MarkdownBlock.inline("[bad](javascript:alert(1))")
        #expect(!unsafe.runs.contains { $0.link != nil })
    }
}

@Suite("Web parity")
struct WebParityTests {
    @Test func extractsLoginCodeFromPastedLinks() {
        #expect(AppModel.loginCode(from: "  ABCD-1234 ") == "ABCD-1234")
        #expect(AppModel.loginCode(from: "http://192.168.1.50:3001/?code=XYZ789") == "XYZ789")
        #expect(AppModel.loginCode(from: "code=QQQ") == "QQQ")
        #expect(AppModel.loginCode(from: "https://host.ts.net/login") == "https://host.ts.net/login")
    }

    @Test func parsesMobilePairingQRCodesAndDeepLinks() {
        let lan = PairingPayload.parse("slopmiles://pair?server=http%3A%2F%2F192.168.1.50%3A3001&code=ABC_123")
        #expect(lan == PairingPayload(serverURL: URL(string: "http://192.168.1.50:3001")!, code: "ABC_123"))

        let tailscaleNoAuth = PairingPayload.parse("SLOPMILES://PAIR?server=https%3A%2F%2Fbox.tail1234.ts.net")
        #expect(tailscaleNoAuth == PairingPayload(serverURL: URL(string: "https://box.tail1234.ts.net")!, code: nil))

        let magicLink = PairingPayload.parse("http://192.168.1.50:3001/auth/login?code=MAGIC-99")
        #expect(magicLink == PairingPayload(serverURL: URL(string: "http://192.168.1.50:3001")!, code: "MAGIC-99"))

        #expect(PairingPayload.parse("slopmiles://other?server=http://192.168.1.50:3001") == nil)
        #expect(PairingPayload.parse("slopmiles://pair?code=no-server") == nil)
        #expect(PairingPayload.parse("slopmiles://pair?server=javascript:alert(1)&code=x") == nil)
        #expect(PairingPayload.parse("https://example.com/no-code") == nil)
        #expect(PairingPayload.parse("not a url") == nil)
    }

    @Test func roadmapCycleMatchesWebStatus() throws {
        let data = Data("""
        {"id":"r1","createdAt":"2026-12-12T00:00:00Z","generatorMode":"ai","modelUsed":"m",
         "title":"T","summary":"","startDate":"2026-12-14","endDate":"2027-03-07","phases":[
          {"id":"p1","name":"Base","phaseType":"base","startDate":"2026-12-14","endDate":"2027-01-10",
           "weeksCount":4,"targetWeeklyMinutesMin":185,"targetWeeklyMinutesMax":225,"details":""}]}
        """.utf8)
        let roadmap = try JSONDecoder().decode(MacrocycleRoadmap.self, from: data)

        // The newest unassessed roadmap is current even before it starts.
        let upcoming = RoadmapCycle.build(roadmaps: [roadmap], assessments: [], dataSource: nil, today: "2026-12-12")[0]
        #expect(upcoming.isCurrent)
        #expect(upcoming.daysUntil == 85)
        #expect(upcoming.daysUntilStart == 2)
        #expect(upcoming.totalDays == 84)
        #expect(upcoming.elapsedDays == 0)
        #expect(upcoming.currentPhaseID == "p1")

        // A review closes the cycle; the initial assessment never does.
        let initial = RoadmapAssessment(id: "a0", roadmapId: "r1", triggerType: "initial")
        #expect(RoadmapCycle.build(roadmaps: [roadmap], assessments: [initial], dataSource: nil, today: "2026-12-12")[0].isCurrent)
        let review = RoadmapAssessment(id: "a1", roadmapId: "r1", triggerType: "cycle_end")
        let closed = RoadmapCycle.build(roadmaps: [roadmap], assessments: [review], dataSource: nil, today: "2027-03-10")[0]
        #expect(!closed.isCurrent)
        #expect(closed.progressPct == 100)
        #expect(closed.daysUntilStart == 0)
        let started = RoadmapCycle.build(roadmaps: [roadmap], assessments: [], dataSource: nil, today: "2026-12-14")[0]
        #expect(started.daysUntilStart == 0)
    }

    /// A Wednesday-to-Tuesday roadmap reviewed on Sundays: weeks run Monday to Sunday.
    @Test func roadmapWeeksFollowTheReviewDay() throws {
        let roadmap = try JSONDecoder().decode(MacrocycleRoadmap.self, from: Data("""
        {"id":"r1","createdAt":"2026-12-12T00:00:00Z","generatorMode":"ai","modelUsed":"m",
         "title":"T","summary":"","startDate":"2026-12-09","endDate":"2026-12-29","phases":[
          {"id":"p1","name":"Base","phaseType":"base","startDate":"2026-12-09","endDate":"2026-12-15",
           "weeksCount":1,"targetWeeklyMinutesMin":180,"targetWeeklyMinutesMax":180,"details":""},
          {"id":"p2","name":"Build","phaseType":"build","startDate":"2026-12-16","endDate":"2026-12-29",
           "weeksCount":2,"targetWeeklyMinutesMin":200,"targetWeeklyMinutesMax":240,"details":""}]}
        """.utf8))
        func run(_ day: String) -> SyncedRun {
            SyncedRun(
                id: day, name: day, sportType: "Run", startDate: "\(day)T13:00:00Z", startDateLocal: "\(day)T07:00:00Z",
                distanceMeters: 8000, movingTimeSeconds: 2400, elapsedTimeSeconds: 2400,
                totalElevationGainMeters: 30, averageSpeedMps: 3.33, source: "apple_health"
            )
        }
        // A run before the roadmap starts (2026-12-08) is ignored so phase totals match the cycle header.
        let weeks = roadmap.weeks(
            runs: [run("2026-12-08"), run("2026-12-13"), run("2026-12-14")],
            reviewDayOfWeek: 0,
            today: "2026-12-14"
        )
        #expect(weeks.map(\.startDate) == ["2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"])
        // The second week starts in Base but is mostly Build; the last one's midpoint is past the end.
        #expect(weeks.map(\.phaseID) == ["p1", "p2", "p2", "p2"])
        #expect(weeks.map(\.loggedMinutes) == [40, 40, nil, nil])

        // Assessed early, the weeks after the assessment aren't counted, which isn't the same as no running.
        let assessed = roadmap.weeks(
            runs: [run("2026-12-13"), run("2026-12-14"), run("2026-12-22")],
            reviewDayOfWeek: 0,
            today: "2027-01-10",
            cutoff: "2026-12-15"
        )
        #expect(assessed.map(\.loggedMinutes) == [40, 40, nil, nil])

        // Reviewed on Tuesdays, the weeks line up with the roadmap.
        let aligned = roadmap.weeks(runs: [], reviewDayOfWeek: 2, today: "2026-12-14")
        #expect(aligned.map(\.startDate) == ["2026-12-09", "2026-12-16", "2026-12-23"])

        // A fixed target still has a bar, centered on it; a range keeps its own height.
        #expect(weeks[0].targetBar(minHeight: 10) == 175...185)
        #expect(weeks[1].targetBar(minHeight: 10) == 200...240)
    }

    @Test(arguments: [(11, 11), (12, 6), (16, 8), (20, 7), (60, 8)])
    func longCyclesLabelFewerWeeks(count: Int, labels: Int) {
        let weeks = (1...count).map { RoadmapWeek(number: $0, startDate: "", endDate: "", targetMin: 0, targetMax: 0) }
        #expect(RoadmapWeek.axisLabels(weeks).count == labels)
        #expect(RoadmapWeek.axisLabels(weeks).first == "W1")
        #expect(weeks[0].targetBar(minHeight: 10) == nil)
    }

    @Test func assessmentsAppearAsTheirOwnCycles() throws {
        let data = Data("""
        {"roadmaps":[{"id":"r1","createdAt":"2026-12-12T00:00:00Z","generatorMode":"ai","modelUsed":"m",
          "title":"T","summary":"","startDate":"2026-12-14","endDate":"2027-03-07","sourceAssessmentId":"a0","phases":[]}],
         "assessments":[{"id":"a0","createdAt":"2026-12-12T00:00:00Z","windowStartDate":"2026-09-19",
          "windowEndDate":"2026-12-11","lookbackDays":84,"dataSource":"apple_health","generatorMode":"ai","modelUsed":"m",
          "triggerType":"initial","runsCount":40,"totalDistanceKm":320.5,"totalMovingSeconds":108000,
          "totalElevationMeters":2100,"avgHeartrate":null,"markdown":"# Baseline"}]}
        """.utf8)
        let response = try JSONDecoder().decode(RoadmapsResponse.self, from: data)
        let initial = try #require(response.assessments?.first)
        #expect(initial.markdown == "# Baseline")
        #expect(initial.avgHeartrate == nil)

        // The initial assessment is its own cycle, after the roadmap it created.
        let cycles = RoadmapCycle.build(roadmaps: response.roadmaps, assessments: [initial], dataSource: nil, today: "2026-12-20")
        #expect(cycles.map(\.id) == ["roadmap:r1", "assessment:a0"])
        #expect(cycles[1].isInitialBaseline)
        #expect(cycles[1].totalWeeks == 12)
        #expect(cycles[1].stats(runs: [], dataSource: nil, today: "2026-12-20").runsCount == 40)
        #expect(RoadmapCycle.defaultID(cycles, today: "2026-12-20") == "roadmap:r1")
        // A notification about the initial assessment opens the roadmap it created, as on the web.
        #expect(RoadmapCycle.id(forAssessment: "a0", in: cycles, roadmaps: response.roadmaps) == "roadmap:r1")

        // With no roadmap at all, the initial assessment is still there to read.
        let alone = RoadmapCycle.build(roadmaps: [], assessments: [initial], dataSource: nil, today: "2026-12-20")
        #expect(alone.map(\.id) == ["assessment:a0"])
        #expect(RoadmapCycle.defaultID(alone, today: "2026-12-20") == "assessment:a0")
        #expect(RoadmapCycle.id(forAssessment: "a0", in: alone, roadmaps: []) == "assessment:a0")
    }
}

@Suite("Shoe tracking")
struct ShoeTrackingTests {
    @Test func decodesShoesAndEncodesDraftNulls() throws {
        let json = """
        {"shoes":[{"id":"s1","name":"Pegasus 41","brand":"Nike","initialDistanceMeters":50000,
          "maxDistanceMeters":643738,"isDefault":true,"retired":false,"hasImage":true,
          "imageUpdatedAt":"2026-12-12T10:00:00Z","notes":"Daily trainer",
          "createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-12T10:00:00Z",
          "loggedDistanceMeters":16093.44,"totalDistanceMeters":66093.44,"runsCount":2,"lastUsedDate":"2026-12-12"}]}
        """
        let decoded = try JSONDecoder().decode(ShoesResponse.self, from: Data(json.utf8))
        #expect(decoded.shoes.count == 1)
        #expect(decoded.shoes[0].name == "Pegasus 41")
        #expect(decoded.shoes[0].hasImage)
        #expect(decoded.shoes[0].imageCacheKey == "s1|2026-12-12T10:00:00Z")

        let draft = ShoeDraft(
            name: "Pegasus 41",
            clearMaxDistance: true,
            clearBrand: true,
            imageDataUrl: "data:image/jpeg;base64,AAAA"
        )
        let encoded = try JSONEncoder().encode(draft)
        let dict = try JSONSerialization.jsonObject(with: encoded) as? [String: Any]
        #expect(dict?["maxDistanceMeters"] is NSNull)
        #expect(dict?["brand"] is NSNull)
        #expect(dict?["imageDataUrl"] as? String == "data:image/jpeg;base64,AAAA")
    }

    @Test func recomputesShoeMileageAndOrder() {
        let retired = Shoe(
            id: "s-old", name: "Old Trainer", brand: nil, initialDistanceMeters: 0, maxDistanceMeters: nil,
            isDefault: false, retired: true, retiredAt: "2026-11-01T00:00:00Z", hasImage: false, imageUpdatedAt: nil,
            notes: nil, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
            loggedDistanceMeters: 0, totalDistanceMeters: 0, runsCount: 0, lastUsedDate: nil
        )
        let active = Shoe(
            id: "s-new", name: "Speed 4", brand: "Saucony", initialDistanceMeters: 10_000, maxDistanceMeters: 500_000,
            isDefault: true, retired: false, retiredAt: nil, hasImage: false, imageUpdatedAt: nil,
            notes: nil, createdAt: "2026-06-01T00:00:00Z", updatedAt: "2026-06-01T00:00:00Z",
            loggedDistanceMeters: 0, totalDistanceMeters: 10_000, runsCount: 0, lastUsedDate: nil
        )
        let run = SyncedRun(
            id: "r1", name: "Tempo", sportType: "Run",
            startDate: "2026-12-10T13:00:00Z", startDateLocal: "2026-12-10T07:00:00Z",
            distanceMeters: 8000, movingTimeSeconds: 2400, elapsedTimeSeconds: 2400,
            totalElevationGainMeters: 30, averageSpeedMps: 3.33, source: "apple_health", shoeId: "s-new"
        )

        let computed = ShoeStatsCalculator.recompute(shoes: [retired, active], runs: [run])
        #expect(computed.map(\.id) == ["s-new", "s-old"])
        #expect(computed[0].loggedDistanceMeters == 8000)
        #expect(computed[0].totalDistanceMeters == 18_000)
        #expect(computed[0].runsCount == 1)
        #expect(computed[0].lastUsedDate == "2026-12-10")
    }

    /// Siri must not log miles to the wrong pair: a clear name finds one shoe, a vague one all it fits.
    @Test func spokenShoeNamesMatch() {
        func shoe(_ id: String, _ brand: String?, _ name: String) -> Shoe {
            Shoe(
                id: id, name: name, brand: brand, initialDistanceMeters: 0, isDefault: false, retired: false,
                hasImage: false, createdAt: "", updatedAt: "", loggedDistanceMeters: 0, totalDistanceMeters: 0, runsCount: 0
            )
        }
        let shoes = [
            shoe("peg41", "Nike", "Pegasus 41"), shoe("peg", "Nike", "Pegasus"),
            shoe("speed", "Saucony", "Endorphin Speed 4"), shoe("brandOnly", "Brooks", ""),
        ]
        func match(_ spoken: String) -> [String] { ShoeMatcher.matches(for: spoken, in: shoes).map(\.id) }
        #expect(match("my pegasus") == ["peg"])
        #expect(match("Nike Pegasus 41") == ["peg41"])
        #expect(match("endorphin") == ["speed"])
        #expect(match("Nike") == ["peg41", "peg"])
        #expect(match("Brooks shoes") == ["brandOnly"])
        #expect(match("Adios Pro").isEmpty)
        #expect(match("my shoes").isEmpty)
    }

    /// Pairs of one model are told apart by main color, though every pair's notes mention black.
    @Test func pairsOfOneModelAreNamedByColor() {
        func shoe(_ id: String, _ name: String, _ notes: String, _ accent: String, retired: Bool = false) -> Shoe {
            Shoe(
                id: id, name: name, brand: "Nike", initialDistanceMeters: 0, isDefault: false, retired: retired,
                hasImage: true, notes: notes, accentColor: accent, createdAt: "", updatedAt: "",
                loggedDistanceMeters: 0, totalDistanceMeters: 0, runsCount: 0
            )
        }
        let blue = shoe("blue", "Pegasus 41", "Gray, blue, and black, everyday daily trainer", "#1a75d2")
        let white = shoe("white", "Pegasus 41", "Off-white and black, cushioned daily trainer", "#c9c0b1")
        for blackName in ["Pegasus 41", ""] {
            let shoes = [shoe("black", blackName, "All-black road running shoe", "#1c1e21"), white, blue]
            func match(_ spoken: String) -> Set<String> { Set(ShoeMatcher.matches(for: spoken, in: shoes).map(\.id)) }
            for spoken in ["black nikes", "my black Nike", "the black ones"] { #expect(match(spoken) == ["black"], "\(spoken)") }
            #expect(match("blue pegasus") == ["blue"])
            #expect(match("my white Pegasus 41") == ["white"])
            #expect(match("nikes").count == 3)
            #expect(match("green pegasus") == (blackName.isEmpty ? ["blue", "white"] : ["blue", "white", "black"]))
        }

        let unnamed = ShoeNaming([shoe("black", "", "All black", "#1c1e21"), white, blue]) { _ in "0 mi" }
        #expect(unnamed.names.map(\.title) == ["Black Nike", "White Pegasus 41", "Blue Pegasus 41", "Nike", "Pegasus 41"])

        let naming = ShoeNaming([shoe("black", "Pegasus 41", "All black", "#1c1e21"), white, blue]) { _ in "0 mi" }
        #expect(naming.names.map(\.title) == ["Black Pegasus 41", "White Pegasus 41", "Blue Pegasus 41", "Pegasus 41"])
        #expect(naming.names[0].synonyms.contains("black Nikes"))
        // Its notes mention black too, but "black Pegasus" is another shoe.
        #expect(!naming.names[2].synonyms.contains("black Pegasus"))
        #expect(naming.names[2].synonyms.contains("gray Pegasus"))
        // The plain name asks which pair; once only one is left, a saved shortcut means that one.
        let group = naming.names[3]
        #expect(group.shoes.count == 3)
        #expect(group.synonyms.contains("Pegasus"))
        let alone = ShoeNaming([blue, shoe("white", "Pegasus 41", "", "#c9c0b1", retired: true)]) { _ in "0 mi" }
        #expect(alone.name(id: group.id)?.id == "blue")
        #expect(alone.names.map(\.title) == ["Pegasus 41"])
    }

    @Test func sortsShoesByRotationOrder() {
        func shoe(_ id: String, order: Int?, retiredAt: String? = nil, created: String) -> Shoe {
            Shoe(
                id: id, name: id, brand: nil, initialDistanceMeters: 0, maxDistanceMeters: nil,
                isDefault: false, retired: retiredAt != nil, retiredAt: retiredAt, hasImage: false, imageUpdatedAt: nil,
                notes: nil, sortOrder: order, createdAt: created, updatedAt: created,
                loggedDistanceMeters: 0, totalDistanceMeters: 0, runsCount: 0, lastUsedDate: nil
            )
        }
        let sorted = ShoeStatsCalculator.sortForDisplay([
            shoe("retired-old", order: 0, retiredAt: "2026-03-01T00:00:00Z", created: "2026-01-01"),
            shoe("second", order: 2, created: "2026-02-01"),
            shoe("retired-new", order: 9, retiredAt: "2026-09-01T00:00:00Z", created: "2026-01-05"),
            shoe("first", order: 1, created: "2026-03-01"),
            shoe("tie-old", order: 3, created: "2026-01-02"),
            shoe("tie-new", order: 3, created: "2026-04-01"),
        ])
        // The rotation in the athlete's order, then retired shoes, most recently retired first.
        #expect(sorted.map(\.id) == ["first", "second", "tie-old", "tie-new", "retired-new", "retired-old"])

        // Servers without rotation order send no sortOrder: fall back to oldest first.
        let legacy = ShoeStatsCalculator.sortForDisplay([
            shoe("b", order: nil, created: "2026-02-01"),
            shoe("a", order: nil, created: "2026-01-01"),
        ])
        #expect(legacy.map(\.id) == ["a", "b"])
    }

    @Test func resizesLargeShoePhotoToCompactJPEG() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let large = UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 1800), format: format).image { ctx in
            UIColor.systemOrange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 2400, height: 1800))
        }
        let prepared = try ShoeImageProcessor.prepareUpload(from: large)
        #expect(prepared.dataURL.hasPrefix("data:image/jpeg;base64,"))
        #expect(prepared.jpegData.count > 100)
        #expect(prepared.preview.size.width == 640)
        #expect(prepared.preview.size.height == 480)
    }
}

@Suite("Settings editing")
struct SettingsEditingTests {
    private static let settingsJSON = """
    {"dataSource":"apple_health","aiProvider":"codex_cli","themeColor":"cobalt","themeMode":"system","onboardingCompleted":true,
     "athlete":{"name":"Runner","runDaysPerWeek":5,"preferredLongRunDay":"Sunday","units":"km",
       "injuriesOrConstraints":"","coachingPhilosophy":"80/20","strengthDaysPerWeek":2,
       "strengthEquipment":"Dumbbells","strengthNotes":""},
     "schedule":{"enabled":true,"dayOfWeek":0,"hour":18,"minute":30,"timezone":"America/Chicago",
       "lookbackDays":7,"assessmentLookbackDays":84},
     "codexModel":"gpt-5.4","codexChatModel":"","codexReasoningEffort":"max",
     "codexChatReasoningEffort":"","codexCliAvailable":true,"agyModel":"gemini-4-neon","agyReasoningEffort":"high"}
    """

    private func settings() throws -> AppSettings {
        try JSONDecoder().decode(AppSettings.self, from: Data(Self.settingsJSON.utf8))
    }

    private func json(_ value: some Encodable) throws -> [String: Any] {
        let data = try JSONEncoder().encode(value)
        return try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    @Test func flexibleRunDaysIsSentAsNull() throws {
        var athlete = try settings().athlete
        athlete.runDaysPerWeek = nil
        athlete.goalEvent = nil
        let body = try json(SettingsPatch(athlete: athlete))
        let sent = try #require(body["athlete"] as? [String: Any])
        // A missing key would keep the old value on the server; null means "Flexible".
        #expect(sent.keys.contains("runDaysPerWeek"))
        #expect(sent["runDaysPerWeek"] is NSNull)
        #expect(sent["goalEvent"] as? String == "")
        #expect(sent["location"] as? String == "")
        #expect(sent["units"] as? String == "km")
    }

    @Test func patchSendsOnlyWhatChanged() throws {
        let body = try json(SettingsPatch(providerFields: ["codexChatModel": ""]))
        #expect(body.count == 1)
        #expect(body["codexChatModel"] as? String == "")

        let schedule = try json(SettingsPatch(schedule: try settings().schedule))
        #expect(Set(schedule.keys) == ["schedule"])
        #expect((schedule["schedule"] as? [String: Any])?["assessmentLookbackDays"] as? Int == 84)
    }

    @Test func onboardingPatch() throws {
        let body = try json(SettingsPatch(onboardingCompleted: true))
        #expect(Set(body.keys) == ["onboardingCompleted"])
        #expect(body["onboardingCompleted"] as? Bool == true)
    }

    @Test func modelSlotsMatchTheWebApp() throws {
        let settings = try settings()
        let review = ProviderModelSlot(settings: settings, task: .review)
        #expect(review.provider == .codex)
        #expect(review.modelKey == "codexModel")
        #expect(review.model == "gpt-5.4")
        #expect(review.effort.key == "codexReasoningEffort")
        // "max" isn't offered, so a saved one becomes the highest level that is.
        let codexModels = AIProvider.codex.fallbackModels
        #expect(review.effortLevels(of: review.model, in: codexModels) == ["low", "medium", "high", "xhigh"])
        #expect(review.resolved(codexModels).effort.value == "xhigh")

        let chat = ProviderModelSlot(settings: settings, task: .chat)
        #expect(chat.modelKey == "codexChatModel")
        #expect(chat.activeLabel([]) == "No codex models")

        var agySettings = settings
        agySettings.aiProvider = "antigravity_cli"
        let agy = ProviderModelSlot(settings: agySettings, task: .review)
        #expect(agy.effort.key == "agyReasoningEffort")
        #expect(agy.effort.value == "high")
        #expect(agy.modelOptions([]).map(\.id) == ["gemini-4-neon"])
        #expect(agy.effortLevels(of: agy.model, in: AIProvider.agy.fallbackModels) == ["low", "medium", "high", "xhigh"])
    }

    @Test func switchingModelsResetsAnUnsupportedEffort() throws {
        var settings = try settings()
        let models = [
            AiModelInfo(id: "gpt-6.2-sol", label: "GPT-6.2 Sol", reasoningEfforts: ["low", "high", "max"], isDefault: true),
            AiModelInfo(id: "mini", label: "Mini", reasoningEfforts: ["low"]),
        ]
        let review = ProviderModelSlot(settings: settings, task: .review)
        #expect(review.fields(selecting: "mini", from: models) == ["codexModel": "mini", "codexReasoningEffort": "low"])
        #expect(review.fields(selecting: "gpt-6.2-sol", from: models) == ["codexModel": "gpt-6.2-sol"])

        let chat = ProviderModelSlot(settings: settings, task: .chat)
        #expect(chat.fields(selecting: "mini", from: models) == ["codexChatModel": "mini"])

        settings.aiProvider = "antigravity_cli"
        let agyModels = [
            AiModelInfo(id: "gemini-4-neon", label: "Gemini Neon", reasoningEfforts: ["low", "medium", "high", "xhigh"]),
            AiModelInfo(id: "gemini-pro-orchestrator-neon", label: "Orchestrator (Neon)", reasoningEfforts: []),
        ]
        let agyReview = ProviderModelSlot(settings: settings, task: .review)
        #expect(agyReview.fields(selecting: "gemini-pro-orchestrator-neon", from: agyModels) == ["agyModel": "gemini-pro-orchestrator-neon", "agyReasoningEffort": ""])
        #expect(agyReview.fields(selecting: "gemini-4-neon", from: agyModels) == ["agyModel": "gemini-4-neon"])
        // Models with explicitly empty reasoningEfforts hide effort options once effort is cleared.
        settings.agyModel = "gemini-pro-orchestrator-neon"
        settings.agyReasoningEffort = ""
        let orchestrator = ProviderModelSlot(settings: settings, task: .review).resolved(agyModels)
        #expect(orchestrator.effort.value == "")
        #expect(orchestrator.effortLevels(of: orchestrator.model, in: agyModels) == [])
    }

    @Test func trailingSpaceInTheNameIsNotAnEdit() throws {
        let athlete = try settings().athlete
        var draft = athlete
        draft.name += " "
        #expect(draft.trimmingName == athlete)
        draft.name += "Two"
        #expect(draft.trimmingName != athlete)
    }

    @Test func chatModelButtonReadsLikeTheWebHeader() throws {
        var settings = try settings()
        settings.codexChatModel = ""
        settings.codexChatReasoningEffort = ""
        let models = [
            AiModelInfo(id: "gpt-5.4", label: "GPT-5.4", defaultReasoningEffort: "low", isDefault: true),
            AiModelInfo(id: "gpt-5.4-mini", label: "GPT-5.4 Mini"),
        ]
        // Older servers send a blank model and effort: show the ones they stand for.
        #expect(ProviderModelSlot(settings: settings, task: .chat).resolved(models).activeLabel(models) == "GPT-5.4 · Low")

        settings.codexChatModel = "gpt-5.4-mini"
        settings.codexChatReasoningEffort = "xhigh"
        #expect(ProviderModelSlot(settings: settings, task: .chat).activeLabel(models) == "GPT-5.4 Mini · XHigh")

        // A saved model the list doesn't know shows its id.
        settings.codexChatModel = "custom-model"
        settings.codexChatReasoningEffort = ""
        #expect(ProviderModelSlot(settings: settings, task: .chat).activeLabel(models) == "custom-model")
    }

    @Test func formatsEffortLabels() {
        #expect(ProviderModelSlot.effortLabel("xhigh") == "XHigh")
        #expect(ProviderModelSlot.effortLabel("medium") == "Medium")
    }

    @Test func olderServersWithoutModelFieldsStillDecode() throws {
        let json = """
        {"dataSource":"demo","aiProvider":"antigravity_cli","themeColor":"tangerine","onboardingCompleted":true,
         "athlete":{"name":"","runDaysPerWeek":null,"units":"mi"},
         "schedule":{"enabled":false,"dayOfWeek":0,"hour":18,"minute":0,"timezone":"UTC","lookbackDays":7}}
        """
        let settings = try JSONDecoder().decode(AppSettings.self, from: Data(json.utf8))
        #expect(settings.schedule.assessmentLookbackDays == nil)
        #expect(ProviderModelSlot(settings: settings, task: .review).cliAvailable)
    }

    @Test func workoutTimesRoundTrip() {
        let date = DefaultWorkoutTimesSection.date(from: "06:45")
        #expect(DefaultWorkoutTimesSection.hhmm(from: date) == "06:45")
        #expect(WeekdayKey.sunday.calendarIndex == 0)
        #expect(WeekdayKey.allCases.first == .monday)
    }

    @Test func mergingWorkoutTimeSlotsNeverDuplicatesRows() {
        let renamed = DefaultWorkoutTimesSection.renameSlot("t:07:00", to: "t:08:00", in: ["t:07:00", "t:08:00"])
        #expect(renamed == ["t:08:00"])

        let ordered = DefaultWorkoutTimesSection.orderRows(
            ["t:08:00", "t:06:30"],
            by: ["t:08:00", "t:08:00"],
            slot: { $0 }
        )
        #expect(ordered == ["t:08:00", "t:06:30"])
    }

    @Test func shoeDistanceParserHandlesCommasAndThousandsSeparators() {
        let km = UnitFormatter(units: .km)
        let us = Locale(identifier: "en_US")
        let de = Locale(identifier: "de_DE")

        #expect(ShoeEditorSheet.parseMeters("400", units: km, locale: us) == 400_000)
        #expect(ShoeEditorSheet.parseMeters("12.5", units: km, locale: us) == 12_500)
        #expect(ShoeEditorSheet.parseMeters("12,5", units: km, locale: de) == 12_500)
        #expect(ShoeEditorSheet.parseMeters("12,5", units: km, locale: us) == 12_500)
        #expect(ShoeEditorSheet.parseMeters("1,200", units: km, locale: us) == 1_200_000)
        #expect(ShoeEditorSheet.parseMeters("1,200.5", units: km, locale: us) == 1_200_500)
        #expect(ShoeEditorSheet.parseMeters("1.200,5", units: km, locale: de) == 1_200_500)
        #expect(ShoeEditorSheet.parseMeters("12abc", units: km, locale: us)?.isNaN == true)
        #expect(ShoeEditorSheet.parseMeters("   ", units: km, locale: us) == nil)
    }

    @Test func groupsWorkoutTimesLikeTheWebEditor() {
        let times = WorkoutTimeGroups.normalized(["monday": "6:30", "wednesday": "06:30", "friday": "bad"])
        #expect(times[.monday] == "06:30")
        #expect(times[.friday] == "07:00")
        #expect(times[.sunday] == "08:00")

        let groups = WorkoutTimeGroups.grouped(times)
        #expect(groups.map(\.time) == ["06:30", "07:00", "08:00"])
        #expect(groups[0].days == [.monday, .wednesday])
        #expect(groups[1].days == [.tuesday, .thursday, .friday])
        #expect(groups[2].days == [.saturday, .sunday])

        #expect(WorkoutTimeGroups.describe([]) == "No days")
        #expect(WorkoutTimeGroups.describe(WeekdayKey.allCases) == "Every day")
        #expect(WorkoutTimeGroups.describe([.friday, .monday, .tuesday, .wednesday, .thursday]) == "Weekdays")
        #expect(WorkoutTimeGroups.describe([.sunday, .saturday]) == "Weekend")
        let mon = WeekdayKey.monday.shortName, wed = WeekdayKey.wednesday.shortName
        let thu = WeekdayKey.thursday.shortName, fri = WeekdayKey.friday.shortName
        #expect(WorkoutTimeGroups.describe([.monday, .tuesday, .wednesday, .thursday]) == "\(mon)–\(thu)")
        #expect(WorkoutTimeGroups.describe([.monday, .wednesday, .friday]) == "\(mon), \(wed), \(fri)")

        #expect(WorkoutTimeGroups.normalizedTime("24:00") == nil)
        #expect(WorkoutTimeGroups.normalizedTime("7:5") == nil)
        #expect(WorkoutTimeGroups.unusedTime(["05:00", "05:30"]) == "06:00")
        #expect(WorkoutTimeGroups.summary(nil).components(separatedBy: " · ").count == 2)
    }
}

@Suite("Suggestion chips")
struct SuggestionTextTests {
    private func without(_ phrase: String, _ text: String) -> String { SuggestionText.remove(phrase, from: text) }

    @Test func appendingDropsTrailingPunctuation() {
        #expect(SuggestionText.append("Barbell", to: nil, separator: ", ") == "Barbell")
        #expect(SuggestionText.append("Barbell", to: "Dumbbells, ", separator: ", ") == "Dumbbells, Barbell")
        #expect(SuggestionText.append("Be direct", to: "I like hills.", separator: ". ") == "I like hills. Be direct")
        #expect(SuggestionText.append("barbell", to: "Barbell.", separator: ", ") == "Barbell.")
    }

    @Test func togglingTwiceRestoresTheText() {
        for text in ["", "Dumbbells", "Dumbbells, Foam Roller"] {
            let on = SuggestionText.toggle("Barbell", in: text, separator: ", ")
            #expect(SuggestionText.contains("Barbell", in: on))
            #expect(SuggestionText.toggle("Barbell", in: on, separator: ", ") == text)
        }
    }

    @Test func removingKeepsTheAthletesOwnWords() {
        #expect(without("Barbell", "Barbell, Dumbbells") == "Dumbbells")
        #expect(without("Barbell", "Dumbbells, barbell, Foam Roller") == "Dumbbells, Foam Roller")
        #expect(without("Be direct", "I like hills. Be direct.") == "I like hills.")
        #expect(without("Dumbbells", "I own Dumbbells, bands") == "I own, bands")
        #expect(without("Dumbbells", "two Dumbbells at home") == "two at home")
        #expect(without("Barbell", "two Barbells, bands") == "two, bands")
        #expect(without("Barbell", "Bands\nBarbell\nBox") == "Bands\nBox")
        #expect(without("Barbell", "Barbell, barbell") == "")
    }
}

@MainActor
@Suite("Provider models")
struct ProviderModelStoreTests {
    private final class Server {
        var replies: [Result<ProviderModelsResponse, any Error>]
        var calls = 0
        init(_ replies: [Result<ProviderModelsResponse, any Error>]) { self.replies = replies }
        func next() async throws -> ProviderModelsResponse {
            calls += 1
            let reply = replies.removeFirst()
            await Task.yield()
            return try reply.get()
        }
    }

    private static let live = ProviderModelsResponse(models: [AiModelInfo(id: "gpt-6.2-sol", label: "GPT-6.2 Sol")], live: true)
    private static let missing = ProviderModelsResponse(models: AIProvider.codex.fallbackModels, live: false, error: "Codex CLI binary not found")
    private let installed = ProviderModelStore.Request(provider: .codex, cliAvailable: true)
    private let notInstalled = ProviderModelStore.Request(provider: .codex, cliAvailable: false)

    @Test func installingTheCLIReplacesTheFallbackModels() async {
        let server = Server([.success(Self.missing), .success(Self.live)])
        let store = ProviderModelStore { _ in try await server.next() }
        // The install finishes while the first answer is still on its way.
        async let before: Void = store.load(notInstalled)
        async let after: Void = store.load(installed)
        _ = await (before, after)
        #expect(server.calls == 2)
        #expect(store.models(for: .codex).map(\.id) == ["gpt-6.2-sol"])
        #expect(store.entries[.codex]?.isLive == true)
        #expect(!store.isLoading(.codex))
    }

    @Test func pickersShareOneFetch() async {
        let server = Server([.success(Self.live)])
        let store = ProviderModelStore { _ in try await server.next() }
        async let review: Void = store.load(installed)
        async let chat: Void = store.load(installed)
        _ = await (review, chat)
        #expect(server.calls == 1)
    }

    @Test func aFailedRefreshKeepsLiveModelsAndCanBeRetried() async {
        let standIn = ProviderModelsResponse(models: AIProvider.codex.fallbackModels, live: true)
        let server = Server([.failure(URLError(.timedOut)), .success(Self.live), .failure(URLError(.timedOut)), .success(standIn)])
        let store = ProviderModelStore { _ in try await server.next() }
        await store.load(installed)
        #expect(store.models(for: .codex) == AIProvider.codex.fallbackModels)
        #expect(store.entries[.codex]?.error != nil)
        await store.load(installed)
        #expect(store.entries[.codex]?.error == nil)
        for isLive in [false, true] {
            await store.load(installed)
            #expect(store.models(for: .codex).map(\.id) == ["gpt-6.2-sol"])
            #expect(store.entries[.codex]?.isLive == isLive)
        }
    }
}

@Suite("Treadmill distance corrections")
struct TreadmillDistanceTests {
    @Test func parsesAndFormatsDistanceInputs() {
        let mi = UnitFormatter(units: .mi)
        #expect(mi.parseDistanceMeters("5") == 8046.7)
        #expect(mi.parseDistanceMeters("5.25") == 8449.1)
        #expect(mi.parseDistanceMeters("5,25") == 8449.1)
        #expect(mi.parseDistanceMeters("0") == nil)
        #expect(mi.parseDistanceMeters("-2") == nil)
        #expect(mi.parseDistanceMeters("abc") == nil)
        #expect(mi.distanceInput(meters: 8046.7) == "5.00")

        let km = UnitFormatter(units: .km)
        #expect(km.parseDistanceMeters("8.42") == 8420)
        #expect(km.parseDistanceMeters(".5") == 500)
        #expect(km.parseDistanceMeters("1000") == nil)
        #expect(km.distanceInput(meters: 8420) == "8.42")
    }

    @Test func detectsTreadmillRunsAndDecodesCorrectionOverrides() throws {
        let json = """
        {"id":"r1","name":"Morning Indoor Run","sportType":"Run","startDate":"2026-12-14T13:00:00Z",
         "distanceMeters":8046.7,"movingTimeSeconds":2700,"elapsedTimeSeconds":2710,
         "totalElevationGainMeters":0,"averageSpeedMps":2.98,"source":"apple_health",
         "isIndoor":true,
         "correction":{"reason":"Treadmill distance","correctedAt":"2026-12-14T14:00:00Z","source":"manual",
           "overrides":{"distanceMeters":8046.7},
           "original":{"distanceMeters":7050,"movingTimeSeconds":2700,"averageSpeedMps":2.611}}}
        """
        let run = try JSONDecoder().decode(SyncedRun.self, from: Data(json.utf8))
        #expect(run.isTreadmillRun())
        #expect(run.hasCorrectedDistance)
        #expect(run.hasCorrectedDistanceOrTime)
        #expect(run.correction?.original?.distanceMeters == 7050)

        var outdoor = run
        outdoor.name = "Morning Run"
        outdoor.isIndoor = nil
        outdoor.health = nil
        outdoor.correction = nil
        #expect(!outdoor.isTreadmillRun())
        #expect(!outdoor.hasCorrectedDistance)

        var treadmillPlan = PlannedWorkout(
            id: "w1", dayOfWeek: "Monday", date: "2026-12-14", title: "Easy",
            workoutType: .easy, targetDistanceKm: 0, targetDurationMinutes: 45,
            targetPaceDescription: "6.5 mph", targetHrZone: "Z2", details: "", rationale: ""
        )
        treadmillPlan.treadmill = true
        #expect(outdoor.isTreadmillRun(workout: treadmillPlan))

        // Plan vs actual: an indoor run on a day planned outside hides the watch's distance until corrected.
        var outdoorPlan = treadmillPlan
        outdoorPlan.treadmill = nil
        var uncorrected = run
        uncorrected.correction = nil
        #expect([uncorrected].onTreadmill(for: outdoorPlan))
        #expect(![uncorrected].distanceTrusted(for: outdoorPlan))
        #expect([run].distanceTrusted(for: outdoorPlan))
        #expect(![outdoor].onTreadmill(for: outdoorPlan))
        #expect([outdoor].distanceTrusted(for: outdoorPlan))
        // An outdoor warmup with an uncorrected indoor main run: the totals can't be trusted.
        #expect(![outdoor, uncorrected].distanceTrusted(for: outdoorPlan))
        #expect([outdoor, run].distanceTrusted(for: outdoorPlan))
        // Planned on a treadmill: untrusted until every run is corrected, as before.
        #expect(![outdoor].distanceTrusted(for: treadmillPlan))
        #expect(![run, outdoor].distanceTrusted(for: treadmillPlan))
        #expect([run].distanceTrusted(for: treadmillPlan))
        #expect(![SyncedRun]().distanceTrusted(for: treadmillPlan))
    }
}

@Suite("Focused field reveal")
struct FocusedFieldRevealTests {
    @Test @MainActor func returnsNilWhenFieldFitsInsideViewport() {
        let frame = CGRect(x: 20, y: 120, width: 350, height: 88)
        #expect(FocusedFieldReveal<String>.targetOffset(for: frame, visibleTop: 0, visibleHeight: 300) == nil)
    }

    @Test @MainActor func scrollsDownWhenGrowingFieldCrossesBottomEdge() {
        let frame = CGRect(x: 20, y: 368, width: 350, height: 109) // maxY = 477
        let target = FocusedFieldReveal<String>.targetOffset(
            for: frame,
            visibleTop: 165,
            visibleHeight: 305,
            topMargin: 12,
            bottomMargin: 16
        )
        #expect(target == 188) // 477 + 16 - 305
    }

    @Test @MainActor func scrollsUpWhenFieldStartsAboveViewport() {
        let frame = CGRect(x: 20, y: 80, width: 350, height: 88)
        let target = FocusedFieldReveal<String>.targetOffset(
            for: frame,
            visibleTop: 200,
            visibleHeight: 300,
            topMargin: 12,
            bottomMargin: 16
        )
        #expect(target == 68) // 80 - 12
    }

    @Test @MainActor func keepsBottomVisibleWhenFieldExceedsViewportHeight() {
        let frame = CGRect(x: 20, y: 100, width: 350, height: 260) // maxY = 360
        let target = FocusedFieldReveal<String>.targetOffset(
            for: frame,
            visibleTop: 80,
            visibleHeight: 200,
            topMargin: 12,
            bottomMargin: 16
        )
        #expect(target == 176) // 360 + 16 - 200

        // Once the bottom is already clear, do not pull back up to minY and hide the bottom.
        let settled = FocusedFieldReveal<String>.targetOffset(
            for: frame,
            visibleTop: 176,
            visibleHeight: 200,
            topMargin: 12,
            bottomMargin: 16
        )
        #expect(settled == nil)
    }

    @Test @MainActor func ignoresEmptyGeometry() {
        let frame = CGRect(x: 0, y: 100, width: 300, height: 80)
        #expect(FocusedFieldReveal<String>.targetOffset(for: frame, visibleTop: 0, visibleHeight: 0) == nil)
        #expect(FocusedFieldReveal<String>.targetOffset(for: .zero, visibleTop: 0, visibleHeight: 300) == nil)
    }
}
