import Foundation

nonisolated struct CoachChatSession: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var title: String
    var createdAt: String
    var updatedAt: String
    var archivedAt: String?
    var messageCount: Int
    /// A summary of the last reply when the server wrote one, else the last message cut to fit.
    var lastMessagePreview: String?
    /// A title or reply summary is still being written: reload the list shortly to show it.
    var summaryPending: Bool?
    /// The last reply hasn't been on screen yet, on any device.
    var unread: Bool?

    var isArchived: Bool { archivedAt != nil }
}

nonisolated enum ChatRole: String, LenientStringEnum {
    case user, assistant
    static let unknownCase = ChatRole.assistant
}

nonisolated enum ProposalStatus: String, LenientStringEnum {
    case pending, applied, discarded, superseded
    static let unknownCase = ProposalStatus.superseded
}

nonisolated struct CoachMemory: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var content: String
    var category: String
    var source: String
    var createdAt: String
    var updatedAt: String
    /// Set once the coach cleaned the memory up; it can be restored.
    var retiredAt: String?
    var retiredReason: String?
}

nonisolated struct WorkoutAdjustmentSummary: Codable, Sendable, Hashable {
    var date: String
    var dayOfWeek: String
    var previousTitle: String
    var newTitle: String
    var changeSummary: String
}

nonisolated struct ProposedRaceAddition: Codable, Sendable, Hashable {
    var tempId: String
    var name: String
    var date: String
    var distance: String
    var goalTime: String?
    var finishTime: String?
}

nonisolated struct RaceUpdateSummary: Codable, Sendable, Hashable {
    var id: String
    var name: String
    var date: String
    var distance: String
    var changeSummary: String
}

nonisolated struct ProposedRaceRemoval: Codable, Sendable, Hashable {
    var id: String
    var name: String
    var date: String
    var distance: String
}

nonisolated struct RemovedContent: Codable, Sendable, Hashable {
    var id: String
    var content: String
}

nonisolated struct RunNoteChange: Codable, Sendable, Hashable {
    var id: String
    var runId: String
    var runName: String
    var runDate: String
    var content: String
}

nonisolated struct ProposedRunCorrection: Codable, Sendable, Hashable {
    var runId: String
    var runName: String
    var runDate: String
    var reason: String
    var changeSummary: String
}

nonisolated struct ProposedRunCorrectionRemoval: Codable, Sendable, Hashable {
    var runId: String
    var runName: String
    var runDate: String
    var previousReason: String
}

nonisolated struct ProposedReviewAmendment: Codable, Sendable, Hashable {
    var reportId: String
    var planStartDate: String
    var planEndDate: String
    var reason: String
    var summary: String?
}

nonisolated struct ProposedRoadmapChange: Codable, Sendable, Hashable {
    nonisolated struct Draft: Codable, Sendable, Hashable {
        var title: String
        var summary: String
    }

    var roadmapId: String?
    var isNew: Bool
    var draft: Draft
    var changeSummary: String
}

/// A set of changes the coach proposed in chat; the athlete applies or discards it.
nonisolated struct CoachChatProposal: Codable, Sendable, Hashable {
    var status: ProposalStatus
    var reportId: String?
    var decidedAt: String?
    var workouts: [WorkoutAdjustmentSummary]?
    var racesAdded: [ProposedRaceAddition]?
    var racesUpdated: [RaceUpdateSummary]?
    var racesRemoved: [ProposedRaceRemoval]?
    var notesRemoved: [RemovedContent]?
    var runNotesRemoved: [RunNoteChange]?
    var runCorrections: [ProposedRunCorrection]?
    var runCorrectionsRemoved: [ProposedRunCorrectionRemoval]?
    var reviewAmendment: ProposedReviewAmendment?
    var roadmap: ProposedRoadmapChange?
}

/// Changes the coach already made during a chat turn, plus an optional pending proposal.
nonisolated struct CoachChatActions: Codable, Sendable, Hashable {
    var updatedWorkouts: [WorkoutAdjustmentSummary]?
    var memoriesAdded: [CoachMemory]?
    var memoriesUpdated: [CoachMemory]?
    var memoriesRemoved: [RemovedContent]?
    var runNotesAdded: [RunNoteChange]?
    var runNotesUpdated: [RunNoteChange]?
    var runNotesRemoved: [RunNoteChange]?
    var vdotUpdated: VdotRecord?
    var runCorrectionsApplied: [ProposedRunCorrection]?
    var runCorrectionsRemoved: [ProposedRunCorrectionRemoval]?
    var reviewAmended: ProposedReviewAmendment?
    var proposal: CoachChatProposal?

    /// These actions without the ones an applied proposal made, which its own card already lists.
    var excludingAppliedProposal: CoachChatActions {
        guard let proposal, proposal.status == .applied else { return self }
        var actions = self
        if proposal.workouts != nil { actions.updatedWorkouts = nil }
        if proposal.notesRemoved != nil { actions.memoriesRemoved = nil }
        if proposal.runNotesRemoved != nil { actions.runNotesRemoved = nil }
        if proposal.runCorrections != nil { actions.runCorrectionsApplied = nil }
        if proposal.runCorrectionsRemoved != nil { actions.runCorrectionsRemoved = nil }
        if proposal.reviewAmendment != nil { actions.reviewAmended = nil }
        return actions
    }

    var changedRunNotes: Bool {
        [runNotesAdded, runNotesUpdated, runNotesRemoved].contains { $0?.isEmpty == false }
    }

    /// Corrections change a run's distance and time, so shoe mileage and matched workouts too.
    var changedRunCorrections: Bool {
        runCorrectionsApplied?.isEmpty == false || runCorrectionsRemoved?.isEmpty == false
    }
}

nonisolated struct CoachChatMessage: Codable, Sendable, Hashable, Identifiable {
    var id: String
    var sessionId: String?
    var role: ChatRole
    var content: String
    var createdAt: String
    var modelUsed: String?
    var reportId: String?
    var actions: CoachChatActions?
}

/// `GET /api/coach/chat`
nonisolated struct CoachChatResponse: Codable, Sendable {
    var sessions: [CoachChatSession]
    var activeSessionId: String?
    var messages: [CoachChatMessage]
    var memories: [CoachMemory]
}

/// `POST /api/coach/chat`
nonisolated struct SendCoachMessageResponse: Codable, Sendable {
    var session: CoachChatSession
    var sessions: [CoachChatSession]
    var userMessage: CoachChatMessage
    var assistantMessage: CoachChatMessage
    var supersededMessages: [CoachChatMessage]?
    var updatedReport: WeeklyReport?
    var currentVdot: VdotRecord?
}

/// What the coach is doing in a chat turn that has no reply yet.
nonisolated struct CoachTurnProgress: Codable, Sendable, Equatable {
    var id: String
    /// The latest step in words, such as "Looking through your runs".
    var activity: String?
    /// The coach's latest message so far. It can be a remark that the reply replaces.
    var text: String
}

/// `GET /api/coach/chat/turns/:turnId`
nonisolated struct CoachTurnResponse: Codable, Sendable {
    var turn: CoachTurnProgress?
}

/// `POST /api/coach/chat/messages/:id/apply`
nonisolated struct ApplyProposalResponse: Codable, Sendable {
    var message: CoachChatMessage
    var updatedReport: WeeklyReport?
    var updatedRoadmap: MacrocycleRoadmap?
    var autoAmendmentStarted: Bool?
}

nonisolated struct MessageResponse: Codable, Sendable {
    var message: CoachChatMessage
}

nonisolated struct CoachSessionsResponse: Codable, Sendable {
    var sessions: [CoachChatSession]
}

nonisolated struct CoachMemoriesResponse: Codable, Sendable {
    var memories: [CoachMemory]
    /// Memories the coach cleaned up. Missing from servers that don't do that yet.
    var retired: [CoachMemory]?
}
