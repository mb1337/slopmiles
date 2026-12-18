import SwiftUI

/// The coach's review of a finished week, plus any follow-up questions (CoachReviewSection.tsx).
struct CoachReviewSection: View {
    let report: WeeklyReport

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme

    @State private var answers: [String: String] = [:]
    @State private var updatePlan = true
    @State private var isSending = false
    @State private var copied = false
    @State private var confirmingDelete = false
    @State private var error: ErrorMessage?
    @FocusState private var focusedQuestion: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                FlowLayout(spacing: 10, lineSpacing: 4) {
                    EyebrowText(String(localized: "Weekly Review"), color: theme.accent)
                    Text(DateFormatting.weekRange(report.weekStartDate, report.weekEndDate))
                        .monoFont(12, weight: .semibold)
                        .foregroundStyle(SlopTheme.secondary)
                    Label(report.generatorMode == "demo_fallback" ? String(localized: "Preview") : report.modelUsed, systemImage: "sparkles")
                        .labelStyle(TightLabelStyle())
                        .bodyFont(11, weight: .semibold)
                        .foregroundStyle(SlopTheme.muted)
                        .lineLimit(1)
                }
                Text("Generated \(DateFormatting.relative(report.amendedAt ?? report.createdAt))")
                    .bodyFont(11, weight: .medium)
                    .foregroundStyle(SlopTheme.muted)
            }

            if report.hasReview {
                MarkdownView(report.analysis.reviewMarkdown)
                    .bodyFont(14)
                    .foregroundStyle(SlopTheme.body)

                Button {
                    UIPasteboard.general.string = report.analysis.reviewMarkdown
                    copied = true
                    Task {
                        try? await Task.sleep(for: .seconds(2))
                        copied = false
                    }
                } label: {
                    Label(copied ? "Copied" : "Copy review", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .labelStyle(TightLabelStyle())
                }
                .buttonStyle(GhostButtonStyle())
                .padding(.leading, -10)
            }

            Button {
                confirmingDelete = true
            } label: {
                Label("Delete review & plan", systemImage: "trash")
                    .labelStyle(TightLabelStyle())
            }
            .buttonStyle(GhostButtonStyle(color: Hue.rose.strongText))
            .padding(.leading, -10)
            .disabled(session.isGenerating)

            if let questions = report.analysis.followUpQuestions, !questions.isEmpty {
                followUps(questions)
            }
        }
        .padding(.top, 28)
        .overlay(alignment: .top) { Hairline() }
        .confirmationDialog("Delete this review?", isPresented: $confirmingDelete, titleVisibility: .visible) {
            Button("Delete Review & Plan", role: .destructive) {
                Task {
                    await $error.capture("Couldn't delete the review") { try await session.deleteReport(report) }
                }
            }
        } message: {
            Text("This also removes the \(DateFormatting.weekRange(report.planStartDate, report.planEndDate)) plan it wrote. It can't be undone.")
        }
        .onChange(of: session.isGenerating) { _, generating in
            if generating { confirmingDelete = false }
        }
        .errorAlert($error)
    }

    private func followUps(_ questions: [CoachFollowUpQuestion]) -> some View {
        let unanswered = questions.filter { !$0.isAnswered }
        return VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 8) {
                Image(systemName: "questionmark.bubble")
                    .foregroundStyle(theme.accent)
                Text("Questions from your coach")
                    .displayFont(16)
                if !unanswered.isEmpty {
                    Text("\(unanswered.count)")
                        .monoFont(11)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 1)
                        .background(theme.accentSolid, in: .capsule)
                }
            }

            ForEach(questions) { question in
                VStack(alignment: .leading, spacing: 8) {
                    Text(MarkdownBlock.inline(question.question))
                        .bodyFont(14, weight: .semibold)
                        .foregroundStyle(SlopTheme.ink)
                    if let answer = question.answer?.nonEmpty {
                        RuledCallout(color: Hue.emerald.solid.opacity(0.7)) {
                            Text(answer)
                                .bodyFont(13)
                                .foregroundStyle(SlopTheme.body)
                        }
                    } else {
                        TextField("Your answer", text: binding(for: question.id), axis: .vertical)
                            .lineLimit(2...8)
                            .focused($focusedQuestion, equals: question.id)
                            .slopField(focused: focusedQuestion == question.id)
                    }
                }
            }

            if !unanswered.isEmpty {
                if canUpdatePlan {
                    Toggle(isOn: $updatePlan) {
                        Text("Update my plan with these answers")
                            .bodyFont(13, weight: .semibold)
                    }
                    .tint(theme.accentSolid)
                }

                Button {
                    Task { await send() }
                } label: {
                    HStack(spacing: 8) {
                        if isSending { ProgressView().tint(.white) }
                        Text("Send answers")
                    }
                }
                .buttonStyle(AccentButtonStyle())
                .disabled(isSending || session.isGenerating || filledAnswers.isEmpty)
            }
        }
        .padding(16)
        .slopSurface()
    }

    private func binding(for id: String) -> Binding<String> {
        Binding(get: { answers[id, default: ""] }, set: { answers[id] = $0 })
    }

    /// Drafts for questions still open on this review; the server rejects any other ID.
    private var filledAnswers: [String: String] {
        report.openAnswers(in: answers)
    }

    private var canUpdatePlan: Bool {
        session.reports.canAmendPlan(of: report, today: session.today)
    }

    private func send() async {
        let sent = filledAnswers
        guard !sent.isEmpty, !session.isGenerating else { return }
        focusedQuestion = nil
        isSending = true
        defer { isSending = false }
        await $error.capture("Couldn't send answers") {
            try await session.answerFollowUps(reportID: report.id, answers: sent, updatePlan: updatePlan && canUpdatePlan)
            for id in sent.keys { answers[id] = nil }
        }
    }
}
