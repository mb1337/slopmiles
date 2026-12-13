import Foundation
import Testing
@testable import SlopMiles

@Suite("API contract")
struct APIContractTests {
    @Test func decodesServerMeta() throws {
        let json = """
        {"app":"slopmiles","apiVersion":1,"minSupportedApiVersion":1,"authRequired":true,
         "authMethods":["cookie","bearer"],"serverTime":"2026-12-12T15:04:05.000Z"}
        """
        let meta = try JSONDecoder().decode(ServerMeta.self, from: Data(json.utf8))
        #expect(meta.authRequired)
        #expect(throws: Never.self) { try APIClient.validate(meta) }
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

    @Test func picksReportCoveringToday() {
        let reports = [
            report(id: "next", start: "2026-12-14", end: "2026-12-20", created: "2026-12-13T00:00:00Z"),
            report(id: "this", start: "2026-12-07", end: "2026-12-13", created: "2026-12-06T00:00:00Z"),
            report(id: "last", start: "2026-11-30", end: "2026-12-06", created: "2026-11-29T00:00:00Z"),
        ]
        #expect(reports.currentReport(today: "2026-12-10")?.id == "this")
        // Between plans: newest plan that already started.
        #expect(Array(reports.dropFirst()).currentReport(today: "2026-12-15")?.id == "this")
        // Before any plan starts: newest report.
        #expect(reports.currentReport(today: "2026-01-01")?.id == "next")
    }

    @Test func coachUsesOnlyReportsInTheActiveHistory() {
        var real = report(id: "real", start: "2026-12-07", end: "2026-12-13", created: "2026-12-06")
        real.dataSource = "strava_api"
        var demo = report(id: "demo", start: "2026-12-07", end: "2026-12-13", created: "2026-12-07")
        demo.dataSource = "demo"
        let today = "2026-12-10"
        #expect([real, demo].currentReport(today: today, dataSource: "apple_health")?.id == "real")
        #expect([real, demo].currentReport(today: today, dataSource: "demo")?.id == "demo")
        #expect([demo].currentReport(today: today, dataSource: "strava_api") == nil)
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

    @Test func parsesDaysAndTimestamps() {
        #expect(DateFormatting.daysBetween("2026-12-12", "2026-12-25") == 13)
        #expect(DateFormatting.parseTimestamp("2026-12-12T15:04:05.123Z") != nil)
        #expect(DateFormatting.parseTimestamp("2026-12-12T15:04:05Z") != nil)
        #expect(DateFormatting.countdown(to: "2026-12-13", from: "2026-12-12") == "Tomorrow")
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
    }
}
