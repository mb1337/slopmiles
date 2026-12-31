import SwiftUI

/// First-run setup, shown over the tabs while `settings.onboardingCompleted` is false
/// (OnboardingView.tsx). Each step saves to the server, so the web app picks up where the
/// phone left off and the other way round.
struct OnboardingView: View {
    /// Called once onboarding is finished; `generatePlan` starts the initial assessment.
    let onFinish: (_ generatePlan: Bool) -> Void

    enum Step: Int, CaseIterable, Identifiable {
        case about, runs, coach, training, coaching, finish
        var id: Int { rawValue }

        /// Only the coach needs to know this.
        var isForCoach: Bool { self == .training || self == .coaching }

        var label: String {
            switch self {
            case .about: String(localized: "About you")
            case .training: String(localized: "Training")
            case .coaching: String(localized: "Coaching")
            case .runs: String(localized: "Runs")
            case .coach: String(localized: "AI coach")
            case .finish: String(localized: "Finish")
            }
        }
    }

    /// Phrases the athlete can tap to add to their coaching style. Nothing is filled in for them.
    static let coachingSuggestions = [
        "Polarized 80/20 with genuinely easy easy days",
        "Time-on-feet volume progression",
        "Consistency over hero workouts",
        "Direct and data-focused feedback",
        "Encouraging and upbeat tone",
        "Explain the why behind each workout",
        "Conservative mileage increases",
        "Race-specific workouts as goal races approach",
    ]

    @Environment(AppSession.self) private var session
    @Environment(\.slop) private var theme
    @SceneStorage("onboardingStep") private var storedStep = Step.about.rawValue
    @State private var draft: AthleteProfile
    @State private var isBusy = false
    @State private var isAskingCoachSwitch = false
    /// The week start picked here, shown until the saved schedule catches up.
    @State private var pendingWeekStart: Int?
    @State private var error: ErrorMessage?
    @State private var harnesses: [HarnessInfo] = []
    @State private var serverInDocker = false
    @State private var runningProviders: Set<String> = []
    @State private var copiedCommand: String?
    @State private var scrollPosition = ScrollPosition()
    @State private var fieldReveal = FocusedFieldReveal<Field>()
    @FocusState private var focus: Field?

    /// The setup is a single column, centered in a wider window.
    private static let maxWidth: CGFloat = 640

    private enum Field: Hashable { case name, goal, injuries, philosophy, equipment, strengthNotes }

    init(athlete: AthleteProfile, onFinish: @escaping (_ generatePlan: Bool) -> Void) {
        self.onFinish = onFinish
        _draft = State(initialValue: athlete)
    }

    private var steps: [Step] { Step.allCases.filter { session.hasCoach || !$0.isForCoach } }
    /// The scene can come back to a step that is gone by now.
    private var step: Step { steps.first { $0.rawValue == storedStep } ?? .about }
    private var stepIndex: Int { steps.firstIndex(of: step) ?? 0 }
    private var settings: AppSettings? { session.settings }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    content
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 32)
                .readableWidth(Self.maxWidth, alignment: .center)
                .id(step)
                .coordinateSpace(.named(FocusedFieldReveal<Field>.space))
            }
            .scrollPosition($scrollPosition)
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: ScrollGeometry.self) { $0 } action: { old, new in
                fieldReveal.geometryDidChange(from: old, to: new, position: $scrollPosition)
            }
            .onChange(of: focus) { _, new in
                fieldReveal.focusDidChange(to: new, position: $scrollPosition)
            }
            .onChange(of: storedStep) { _, _ in
                fieldReveal.reset()
                scrollPosition.scrollTo(edge: .top)
            }
            .onDisappear { fieldReveal.reset() }
            footer
        }
        .slopScreenBackground()
        .tint(theme.accent)
        .errorAlert($error)
        .alert("Let the coach plan your weeks?", isPresented: $isAskingCoachSwitch) {
            Button("Save My Workouts and Turn On") {
                run("Couldn't change the coach") { try await session.setCoach(enabled: true, keepingWorkouts: true) }
            }
            Button("Turn On") {
                run("Couldn't change the coach") { try await session.setCoach(enabled: true) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The coach's plan replaces the workouts you planned on the same days. Save them to My Workouts first if you want to keep them.")
        }
        .task { await session.health.refreshStatus() }
        .task(id: step == .coach) {
            guard step == .coach else { return }
            await loadHarnesses()
        }
        .task(id: coachRequest) {
            // Listing models doubles as the sign-in check, so ask again each time the step opens.
            guard let coachRequest, coachRequest.cliAvailable else { return }
            await session.providerModels.load(coachRequest)
        }
        .task(id: anyHarnessRunning) {
            guard anyHarnessRunning else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1.5))
                guard !Task.isCancelled else { break }
                await loadHarnesses()
                if !anyHarnessRunning { break }
            }
        }
    }

    // MARK: Chrome

    private var header: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                MascotTile(size: 32)
                Text("\(Text("Slop").foregroundStyle(SlopTheme.ink))\(Text("Miles").foregroundStyle(theme.accent))")
                    .displayFont(18)
                    .accessibilityLabel("SlopMiles")
                Spacer()
                if step != .finish {
                    Button("Skip Setup") { finish(generatePlan: false) }
                        .buttonStyle(GhostButtonStyle())
                        .disabled(isBusy)
                }
            }
            HStack(spacing: 6) {
                ForEach(steps) { item in
                    Capsule()
                        .fill(item.rawValue <= step.rawValue ? theme.accent : SlopTheme.track)
                        .frame(height: 5)
                }
            }
            .accessibilityHidden(true)
            Text("Step \(stepIndex + 1) of \(steps.count) · \(step.label)")
                .bodyFont(12, weight: .bold)
                .foregroundStyle(SlopTheme.muted)
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 16)
        .readableWidth(Self.maxWidth, alignment: .center)
    }

    private var footer: some View {
        VStack(spacing: 10) {
            if step == .finish, !session.needsInitialAssessment {
                HStack(spacing: 10) {
                    backButton
                    Button {
                        finish(generatePlan: false)
                    } label: {
                        HStack(spacing: 8) {
                            if isBusy { ProgressView().tint(.white) } else { Image(systemName: "checkmark") }
                            Text(session.hasCoach ? "Save & Close" : "Open SlopMiles")
                        }
                    }
                    .buttonStyle(AccentButtonStyle())
                }
            } else if step == .finish {
                Button {
                    finish(generatePlan: true)
                } label: {
                    HStack(spacing: 8) {
                        if isBusy { ProgressView().tint(.white) } else { Image(systemName: "sparkles") }
                        Text("Build My First Plan")
                    }
                }
                .buttonStyle(AccentButtonStyle())
                HStack(spacing: 10) {
                    backButton
                    Button {
                        finish(generatePlan: false)
                    } label: {
                        Text("Explore First").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(OutlineButtonStyle())
                }
            } else {
                HStack(spacing: 10) {
                    if step != .about { backButton }
                    Button {
                        go(to: steps[min(stepIndex + 1, steps.count - 1)])
                    } label: {
                        HStack(spacing: 6) {
                            if isBusy { ProgressView().tint(.white) }
                            Text(step == .runs && !hasRunSource ? "Skip for Now" : "Continue")
                            if !isBusy { Image(systemName: "arrow.right") }
                        }
                    }
                    .buttonStyle(AccentButtonStyle())
                }
            }
        }
        .disabled(isBusy)
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .readableWidth(Self.maxWidth, alignment: .center)
        .background(theme.ground)
        .overlay(alignment: .top) { Hairline() }
    }

    private var backButton: some View {
        Button {
            go(to: steps[max(stepIndex - 1, 0)])
        } label: {
            Label("Back", systemImage: "arrow.left").labelStyle(TightLabelStyle())
        }
        .buttonStyle(OutlineButtonStyle())
    }

    private func heading(_ title: String, _ subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .displayFont(26)
                .foregroundStyle(SlopTheme.ink)
                .accessibilityAddTraits(.isHeader)
            Text(subtitle)
                .bodyFont(14)
                .foregroundStyle(SlopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private var content: some View {
        switch step {
        case .about: about
        case .training: training
        case .coaching: coaching
        case .runs: runs
        case .coach: coach
        case .finish: finishSummary
        }
    }

    // MARK: Steps

    private var about: some View {
        VStack(alignment: .leading, spacing: 20) {
            heading(
                String(localized: "Welcome to SlopMiles"),
                String(localized: "A few questions to set things up. Everything here can be changed later in Settings.")
            )
            FieldLabel(String(localized: "What should we call you?")) {
                TextField("Your name", text: $draft.name)
                    .textContentType(.givenName)
                    .submitLabel(.next)
                    .focused($focus, equals: .name)
                    .onSubmit { focus = .goal }
                    .slopField(focused: focus == .name)
                    .revealField(.name, reveal: fieldReveal, position: $scrollPosition)
            }
            FieldLabel(String(localized: "Units")) {
                Picker("Units", selection: $draft.units) {
                    Text("Miles").tag(UnitPreference.mi)
                    Text("Kilometers").tag(UnitPreference.km)
                }
                .pickerStyle(.segmented)
            }
            FieldLabel(String(localized: "What are you training for?")) {
                TextField("Sub-1:45 half in the spring, build an aerobic base…", text: text(\.goalEvent), axis: .vertical)
                    .lineLimit(1...3)
                    .focused($focus, equals: .goal)
                    .slopField(focused: focus == .goal)
                    .revealField(.goal, reveal: fieldReveal, position: $scrollPosition)
                Text("A race, a distance, or just how you want running to feel. Add specific races on the Races tab later.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
    }

    private var training: some View {
        VStack(alignment: .leading, spacing: 22) {
            heading(String(localized: "Your week"), String(localized: "How running fits into your life right now."))
            FieldLabel(String(localized: "Week starts")) {
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(0..<7, id: \.self) { index in
                        OnboardingChip(Calendar.current.shortWeekdaySymbols[index], selected: weekStart == index) {
                            selectWeekStart(index)
                        }
                        .accessibilityLabel(Calendar.current.weekdaySymbols[index])
                    }
                }
                Text("Your coach reviews the week \(Calendar.current.weekdaySymbols[(weekStart + 6) % 7]) night and plans the next.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
            FieldLabel(String(localized: "Run days per week")) {
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    OnboardingChip(String(localized: "Flexible"), selected: draft.runDaysPerWeek == nil) {
                        draft.runDaysPerWeek = nil
                    }
                    ForEach(2...7, id: \.self) { n in
                        OnboardingChip("\(n)", selected: draft.runDaysPerWeek == n) { draft.runDaysPerWeek = n }
                            .accessibilityLabel("\(n) days per week")
                    }
                }
            }
            FieldLabel(String(localized: "Long run day")) {
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    OnboardingChip(String(localized: "No preference"), selected: (draft.preferredLongRunDay ?? "").isEmpty) {
                        draft.preferredLongRunDay = ""
                    }
                    ForEach(Array(TrainingProfileSection.weekdays.enumerated()), id: \.offset) { index, day in
                        OnboardingChip(Calendar.current.shortWeekdaySymbols[index], selected: draft.preferredLongRunDay == day) {
                            draft.preferredLongRunDay = day
                        }
                        .accessibilityLabel(Calendar.current.weekdaySymbols[index])
                    }
                }
            }
            FieldLabel(String(localized: "Injuries & constraints")) {
                TextField("Achilles flares above 50 mi, no runs before 6 AM on weekdays…", text: text(\.injuriesOrConstraints), axis: .vertical)
                    .lineLimit(3...8)
                    .focused($focus, equals: .injuries)
                    .slopField(focused: focus == .injuries, minHeight: 88)
                    .revealField(.injuries, reveal: fieldReveal, position: $scrollPosition)
                Text("Niggles, past injuries, time limits, days you can't run. Leave blank if none.")
                    .bodyFont(12)
                    .foregroundStyle(SlopTheme.muted)
            }
        }
    }

    private var coaching: some View {
        VStack(alignment: .leading, spacing: 22) {
            heading(
                String(localized: "Coaching style"),
                String(localized: "How you like to train and be coached. Write your own or tap to add ideas.")
            )
            FieldLabel(String(localized: "Coaching style & philosophy")) {
                TextField("Describe your training methodology and the tone you want from your coach…", text: text(\.coachingPhilosophy), axis: .vertical)
                    .lineLimit(3...10)
                    .focused($focus, equals: .philosophy)
                    .slopField(focused: focus == .philosophy, minHeight: 88)
                    .revealField(.philosophy, reveal: fieldReveal, position: $scrollPosition)
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(Self.coachingSuggestions, id: \.self) { phrase in
                        let has = SuggestionText.contains(phrase, in: draft.coachingPhilosophy)
                        OnboardingChip(has ? "✓ \(phrase)" : "+ \(phrase)", selected: has) {
                            draft.coachingPhilosophy = SuggestionText.toggle(phrase, in: draft.coachingPhilosophy, separator: ". ")
                        }
                    }
                }
                .padding(.top, 2)
            }
            strength
        }
    }

    private var strength: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label("Strength & stability", systemImage: "dumbbell")
                .labelStyle(TightLabelStyle())
                .displayFont(15)
                .foregroundStyle(Hue.violet.text)
            FieldLabel(String(localized: "Sessions per week")) {
                let current = draft.strengthDaysPerWeek ?? 0
                FlowLayout(spacing: 6, lineSpacing: 6) {
                    ForEach(Array(Set([0, 1, 2, 3, 4, current])).sorted(), id: \.self) { n in
                        OnboardingChip(n == 0 ? String(localized: "None") : "\(n)", selected: current == n) {
                            draft.strengthDaysPerWeek = n
                        }
                        .accessibilityLabel(n == 0 ? String(localized: "No strength sessions") : String(localized: "\(n) strength sessions per week"))
                    }
                }
            }
            if (draft.strengthDaysPerWeek ?? 0) > 0 {
                FieldLabel(String(localized: "Equipment")) {
                    TextField("Dumbbells, kettlebell, bands…", text: text(\.strengthEquipment), axis: .vertical)
                        .lineLimit(1...3)
                        .focused($focus, equals: .equipment)
                        .slopField(focused: focus == .equipment)
                        .revealField(.equipment, reveal: fieldReveal, position: $scrollPosition)
                    FlowLayout(spacing: 6, lineSpacing: 6) {
                        ForEach(TrainingProfileSection.equipment, id: \.self) { item in
                            let has = SuggestionText.contains(item, in: draft.strengthEquipment)
                            OnboardingChip(has ? "✓ \(item)" : "+ \(item)", selected: has) {
                                draft.strengthEquipment = SuggestionText.toggle(item, in: draft.strengthEquipment, separator: ", ")
                            }
                        }
                    }
                    .padding(.top, 2)
                }
                FieldLabel(String(localized: "Strength notes")) {
                    TextField("20 min after easy runs, glutes and calves, nothing the day before a workout…", text: text(\.strengthNotes), axis: .vertical)
                        .lineLimit(2...6)
                        .focused($focus, equals: .strengthNotes)
                        .slopField(focused: focus == .strengthNotes, minHeight: 72)
                        .revealField(.strengthNotes, reveal: fieldReveal, position: $scrollPosition)
                }
            }
        }
        .padding(.leading, 14)
        .overlay(alignment: .leading) {
            Rectangle().fill(Hue.violet.solid.opacity(0.7)).frame(width: 2)
        }
    }

    private var runs: some View {
        VStack(alignment: .leading, spacing: 16) {
            heading(
                String(localized: "Where are your runs?"),
                String(localized: "Your runs show up next to your plan, with your fitness over time.")
            )
            if let settings {
                appleHealthCard(settings)
                garminCard(settings)
                if settings.demoDataAvailable == true {
                    sourceCard(
                        title: String(localized: "Demo runs"),
                        detail: String(localized: "Synthetic data to try things out"),
                        systemImage: "cylinder.split.1x2",
                        active: settings.dataSource == "demo"
                    ) {
                        if settings.dataSource != "demo" {
                            Button("Use Demo Runs") { setDataSource("demo") }
                                .buttonStyle(OutlineButtonStyle())
                                .disabled(isBusy)
                        }
                    }
                }
            }
        }
    }

    private func appleHealthCard(_ settings: AppSettings) -> some View {
        let health = session.health
        let active = settings.dataSource == "apple_health" && (settings.appleHealth?.hasData == true || health.isEnabled)
        let other = active ? health.otherUploader(in: settings.appleHealth) : nil
        return sourceCard(
            title: String(localized: "Apple Health"),
            detail: other.map { String(localized: "Uploaded from \($0.label). To upload from this \(UIDevice.current.model) instead, go to Settings → Connection.") } ?? (health.isAvailable
                ? String(localized: "Apple Watch workouts, heart rate, running form, sleep and recovery, uploaded from this \(UIDevice.current.model).")
                : String(localized: "Health data isn't available on this device.")),
            systemImage: "heart.text.square",
            active: active
        ) {
            if health.isAvailable {
                if health.isSyncing {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(health.progress ?? String(localized: "Uploading your history…"))
                            .bodyFont(12, weight: .semibold)
                            .foregroundStyle(SlopTheme.secondary)
                    }
                } else if other == nil, !active || !health.isEnabled {
                    Button {
                        run("Couldn't turn on Apple Health") {
                            if health.isEnabled { try await health.activate() } else { try await health.enable() }
                            await session.loadSettings()
                        }
                    } label: {
                        Label(
                            health.isEnabled ? String(localized: "Use Apple Health") : String(localized: "Enable Apple Health"),
                            systemImage: "heart.fill"
                        )
                        .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isBusy)
                }
            }
        }
    }

    private func garminCard(_ settings: AppSettings) -> some View {
        let garmin = settings.garmin
        let active = settings.dataSource == "garmin" && (garmin?.connected == true || garmin?.hasData == true)
        return sourceCard(
            title: String(localized: "Garmin"),
            detail: garmin?.connected == true
                ? (garmin?.accountName.map { String(localized: "Connected as \($0). Syncs runs and health metrics.") }
                    ?? String(localized: "Connected to Garmin Connect."))
                : String(localized: "Connect with an API key to sync runs and health metrics."),
            systemImage: "applewatch.radiowaves.left.and.right",
            active: active
        ) {
            GarminSection(showsRule: false, compact: true)
        }
    }

    private func sourceCard<Actions: View>(
        title: String,
        detail: String,
        systemImage: String,
        active: Bool,
        @ViewBuilder actions: () -> Actions
    ) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: systemImage)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(SlopTheme.ink)
                    .frame(width: 24)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).displayFont(16)
                    Text(detail)
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                if active { ActiveBadge() }
            }
            actions()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(active ? theme.softTint.opacity(0.65) : theme.panel.opacity(0.6), in: .rect(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(active ? theme.accent : SlopTheme.border))
        .accessibilityElement(children: .contain)
    }

    private var anyHarnessRunning: Bool {
        harnesses.contains { $0.isRunning }
    }

    private func harnessInfo(for provider: AIProvider) -> HarnessInfo? {
        harnesses.first { $0.provider == provider.rawValue }
    }

    private func isInstalled(_ provider: AIProvider, _ settings: AppSettings) -> Bool {
        harnessInfo(for: provider)?.installed ?? AIProviderSection.isAvailable(provider, settings)
    }

    /// The models to ask the server for while the AI coach step is showing.
    private var coachRequest: ProviderModelStore.Request? {
        guard step == .coach, session.hasCoach, let settings else { return nil }
        let provider = AIProvider(settingsValue: settings.aiProvider)
        return .init(provider: provider, cliAvailable: isInstalled(provider, settings))
    }

    private var coach: some View {
        VStack(alignment: .leading, spacing: 16) {
            // Older servers always have a coach.
            if settings?.coachEnabled != nil { coachChoice }
            if session.hasCoach { coachSetup }
        }
    }

    private var coachChoice: some View {
        VStack(alignment: .leading, spacing: 8) {
            heading(
                String(localized: "Do you want an AI coach?"),
                String(localized: "It reviews your training, plans your weeks and answers questions. Without it, you build workouts and plan weeks yourself, and nothing is sent to an AI.")
            )
            .padding(.bottom, 8)
            choice(String(localized: "I Plan Myself"), String(localized: "Turn the coach on any time in Settings."), hasCoach: false)
            choice(String(localized: "Use an AI Coach"), String(localized: "Needs an AI CLI on your server."), hasCoach: true)
        }
    }

    private func choice(_ title: String, _ detail: String, hasCoach: Bool) -> some View {
        let isSelected = session.hasCoach == hasCoach
        return Button {
            guard !isSelected else { return }
            if hasCoach, session.upcomingHandBuiltCount > 0 {
                isAskingCoachSwitch = true
            } else {
                run("Couldn't change the coach") { try await session.setCoach(enabled: hasCoach) }
            }
        } label: {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).displayFont(16).foregroundStyle(SlopTheme.ink)
                    Text(detail).bodyFont(12).foregroundStyle(SlopTheme.secondary)
                }
                Spacer(minLength: 0)
                if isSelected { Image(systemName: "checkmark.circle.fill").foregroundStyle(theme.accent) }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .slopSurface(cornerRadius: 12)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private var coachSetup: some View {
        VStack(alignment: .leading, spacing: 16) {
            let anyInstalled = settings.map { settings in
                AIProvider.allCases.contains { isInstalled($0, settings) }
            } ?? false
            heading(
                String(localized: "Your AI coach"),
                anyInstalled
                    ? String(localized: "Choose an installed AI CLI on your server, or install another harness right from here.")
                    : String(localized: "Choose which AI coding CLI to install on your server to write reviews, plans, and chat replies.")
            )
            if let settings {
                let current = AIProvider(settingsValue: settings.aiProvider)
                VStack(spacing: 8) {
                    ForEach(AIProvider.allCases) { option in
                        providerRow(
                            option,
                            selected: option == current,
                            available: isInstalled(option, settings),
                            info: harnessInfo(for: option)
                        )
                    }
                }
                if isInstalled(current, settings) {
                    signInStatus(current)
                    VStack(alignment: .leading, spacing: 6) {
                        ProviderModelPicker(settings: settings, task: .review, cliAvailable: true, showsLoadError: false)
                        Text("For weekly reviews and plans. Choose a chat model in Chat or Settings → Coach.")
                            .bodyFont(12)
                            .foregroundStyle(SlopTheme.muted)
                    }
                } else {
                    Text("Tap Install above, or continue and install one later in Settings → Coach.")
                        .bodyFont(12)
                        .foregroundStyle(SlopTheme.muted)
                }
                weeklyReview(settings.schedule)
            }
        }
    }

    /// Whether the CLI is signed in on the server, and how to sign in if it isn't.
    @ViewBuilder
    private func signInStatus(_ provider: AIProvider) -> some View {
        let store = session.providerModels
        let entry = store.entries[provider]
        let isChecking = store.isLoading(provider)
        if entry?.isLive == true {
            Label("\(provider.displayName) is installed and signed in.", systemImage: "checkmark.circle.fill")
                .bodyFont(13, weight: .semibold)
                .foregroundStyle(Hue.emerald.strongText)
        } else if let entry {
            let command = provider.signInCommand(inDocker: serverInDocker)
            VStack(alignment: .leading, spacing: 10) {
                Text("Sign in to \(provider.displayName) on your server")
                    .bodyFont(12, weight: .bold)
                    .foregroundStyle(SlopTheme.ink)
                Text(command)
                    .monoFont(11, weight: .semibold)
                    .foregroundStyle(SlopTheme.secondary)
                    .textSelection(.enabled)
                if let error = entry.error {
                    Text(error)
                        .bodyFont(11, weight: .medium)
                        .foregroundStyle(Hue.amber.strongText)
                        .lineLimit(4)
                }
                HStack(spacing: 8) {
                    Button {
                        UIPasteboard.general.string = command
                        copiedCommand = command
                    } label: {
                        let copied = copiedCommand == command
                        Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                            .labelStyle(TightLabelStyle())
                    }
                    .buttonStyle(OutlineButtonStyle())
                    Button {
                        Task { await store.load(.init(provider: provider, cliAvailable: true)) }
                    } label: {
                        HStack(spacing: 6) {
                            if isChecking { ProgressView().controlSize(.small) } else { Image(systemName: "arrow.clockwise") }
                            Text(isChecking ? "Checking…" : "Check Again")
                        }
                    }
                    .buttonStyle(OutlineButtonStyle())
                    .disabled(isChecking)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(theme.panel.opacity(0.6), in: .rect(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(SlopTheme.border))
        } else {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("Checking sign-in…")
                    .bodyFont(12, weight: .semibold)
                    .foregroundStyle(SlopTheme.secondary)
            }
        }
    }

    private func providerRow(_ option: AIProvider, selected: Bool, available: Bool, info: HarnessInfo?) -> some View {
        let isRunning = info?.isRunning == true
        let statusLine: String = if isRunning {
            info?.job?.message ?? "Installing \(option.cliName)…"
        } else if available {
            [
                option.cliName,
                info?.version.map { "v\($0)" },
                info?.source == "managed" ? "installed" : "detected on server",
            ]
            .compactMap { $0 }
            .joined(separator: " · ")
        } else {
            "\(option.cliName) · not installed"
        }

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Button {
                    guard !selected else { return }
                    run("Couldn't change the AI provider") {
                        try await session.updateSettings(SettingsPatch(aiProvider: option.rawValue))
                    }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: "terminal").foregroundStyle(SlopTheme.ink)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.displayName)
                                .displayFont(15)
                                .foregroundStyle(SlopTheme.ink)
                            Text(statusLine)
                                .monoFont(11, weight: .medium)
                                .foregroundStyle(isRunning ? theme.accent : SlopTheme.muted)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])

                if !available {
                    Button {
                        installHarness(option)
                    } label: {
                        HStack(spacing: 5) {
                            if isRunning {
                                ProgressView().controlSize(.mini).tint(.white)
                            } else {
                                Image(systemName: "arrow.down.circle")
                            }
                            Text(isRunning ? "Installing…" : "Install")
                                .bodyFont(12, weight: .bold)
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(theme.accentSolid, in: .rect(cornerRadius: 8))
                    }
                    .buttonStyle(.plain)
                    .disabled(isBusy || isRunning)
                } else if selected {
                    ActiveBadge()
                }
            }
            if let job = info?.job, job.status == "error", let msg = job.error ?? job.message {
                Label(msg, systemImage: "exclamationmark.triangle.fill")
                    .bodyFont(11, weight: .semibold)
                    .foregroundStyle(Hue.rose.strongText)
            }
        }
        .padding(12)
        .background(selected ? theme.softTint.opacity(0.65) : theme.panel.opacity(0.6), in: .rect(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(selected ? theme.accent : SlopTheme.border))
    }

    private func loadHarnesses() async {
        do {
            let response = try await session.call { try await $0.harnesses() }
            serverInDocker = response.inDocker
            await applyHarnesses(response.harnesses)
        } catch {
            // Older servers may not expose /api/harnesses; keep showing AppSettings availability.
        }
    }

    private func applyHarnesses(_ next: [HarnessInfo]) async {
        let nextRunning = Set(next.filter { $0.isRunning }.map(\.provider))
        let finishedAny = !runningProviders.subtracting(nextRunning).isEmpty
        runningProviders = nextRunning
        harnesses = next
        if finishedAny {
            // In its own task: the polling that calls this is cancelled once nothing is running.
            await Task { await session.loadSettings() }.value
        }
    }

    private func installHarness(_ provider: AIProvider) {
        run("Couldn't install \(provider.displayName)") {
            let response = try await session.call { try await $0.installHarness(provider, select: true) }
            await applyHarnesses(response.harnesses)
            await session.loadSettings()
        }
    }

    private func weeklyReview(_ schedule: ScheduleConfig) -> some View {
        let deviceZone = TimeZone.current.identifier
        let reviewIndex = min(max(schedule.dayOfWeek, 0), 6)
        let day = Calendar.current.weekdaySymbols[reviewIndex]
        let weekStart = Calendar.current.weekdaySymbols[(reviewIndex + 1) % 7]
        let time = DateFormatting.clockTime(String(format: "%02d:%02d", schedule.hour, schedule.minute))
        return VStack(alignment: .leading, spacing: 8) {
            Text("Weekly review")
                .displayFont(16)
            Text("Your week starts \(weekStart). The night before, \(day) at \(time) (\(schedule.timezone)), your coach reviews the week and plans the next. Change the week start in Settings → Profile and the review time in Settings → Coach.")
                .bodyFont(13)
                .foregroundStyle(SlopTheme.secondary)
                .fixedSize(horizontal: false, vertical: true)
            if deviceZone != schedule.timezone {
                Button("Use My Time Zone (\(deviceZone))") {
                    var next = schedule
                    next.timezone = deviceZone
                    run("Couldn't save the time zone") {
                        try await session.updateSettings(SettingsPatch(schedule: next))
                    }
                }
                .buttonStyle(OutlineButtonStyle())
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 12)
        .overlay(alignment: .top) { Hairline() }
    }

    private var finishSummary: some View {
        VStack(alignment: .leading, spacing: 18) {
            heading(
                String(localized: "You're all set"),
                !session.hasCoach
                    ? String(localized: "Build a workout or start from a ready-made one, and put it on a day if you like to plan ahead.")
                    : session.needsInitialAssessment
                    ? String(localized: "Your coach starts with an initial assessment of your recent running, a roadmap toward your goal and your first week of training.")
                    : String(localized: "Your coach uses these answers in chat and from the next weekly review on. Your current plan stays as it is.")
            )
            VStack(spacing: 0) {
                ForEach(Array(summaryRows.enumerated()), id: \.offset) { index, row in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(row.0)
                            .bodyFont(13, weight: .bold)
                            .foregroundStyle(SlopTheme.secondary)
                            .frame(width: 108, alignment: .leading)
                        Text(row.1)
                            .bodyFont(14)
                            .foregroundStyle(SlopTheme.ink)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .accessibilityElement(children: .combine)
                    if index < summaryRows.count - 1 { Hairline() }
                }
            }
            .slopSurface(cornerRadius: 12)
            if let warning = readinessWarning {
                Label(warning, systemImage: "exclamationmark.triangle.fill")
                    .bodyFont(12, weight: .medium)
                    .foregroundStyle(Hue.amber.strongText)
            }
        }
    }

    private var summaryRows: [(String, String)] {
        let notSet = String(localized: "Not set")
        let name = draft.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let goal = (draft.goalEvent ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let style = (draft.coachingPhilosophy ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var week = draft.runDaysPerWeek.map { String(localized: "\($0) run days") } ?? String(localized: "Flexible run days")
        if let day = draft.preferredLongRunDay, !day.isEmpty { week += String(localized: " · long run \(day)") }
        let strength = draft.strengthDaysPerWeek ?? 0
        week += strength > 0 ? String(localized: " · \(strength)× strength") : String(localized: " · no strength")
        let forCoach = [
            (String(localized: "Week"), week),
            (String(localized: "Coaching style"), style.isEmpty ? String(localized: "Not set — your coach uses its judgment") : style),
        ]
        return [
            (String(localized: "Name"), name.isEmpty ? notSet : name),
            (String(localized: "Goal"), goal.isEmpty ? notSet : goal),
        ] + (session.hasCoach ? forCoach : []) + [
            (String(localized: "Runs"), runsSummary),
            (String(localized: "AI coach"), session.hasCoach ? AIProvider(settingsValue: settings?.aiProvider).displayName : String(localized: "Off")),
        ]
    }

    private var runsSummary: String {
        switch settings?.dataSource {
        case "demo": String(localized: "Demo runs")
        case "garmin": hasRunSource ? String(localized: "Garmin") : String(localized: "Garmin (not connected yet)")
        default: hasRunSource ? String(localized: "Apple Health") : String(localized: "Apple Health (not synced yet)")
        }
    }

    private var readinessWarning: String? {
        guard let settings, session.hasCoach else { return nil }
        if !hasRunSource {
            return session.needsInitialAssessment
                ? String(localized: "Turn on Apple Health or connect Garmin first for a useful assessment.")
                : String(localized: "Turn on Apple Health or connect Garmin so your coach can review your weeks.")
        }
        let provider = AIProvider(settingsValue: settings.aiProvider)
        if !AIProviderSection.isAvailable(provider, settings) {
            return String(localized: "\(provider.cliName) wasn't found on your server, so generating a plan will fail until it's installed.")
        }
        return nil
    }

    // MARK: Actions

    private var hasRunSource: Bool {
        guard let settings else { return false }
        switch settings.dataSource {
        case "apple_health": return settings.appleHealth?.hasData == true || session.health.isEnabled
        case "garmin": return settings.garmin?.connected == true || settings.garmin?.hasData == true
        case "demo": return true
        default: return false
        }
    }

    private func text(_ keyPath: WritableKeyPath<AthleteProfile, String?>) -> Binding<String> {
        Binding(get: { draft[keyPath: keyPath] ?? "" }, set: { draft[keyPath: keyPath] = $0 })
    }

    private func saveProfile() async throws {
        let profile = draft.trimmingName
        guard profile != settings?.athlete else { return }
        try await session.updateSettings(SettingsPatch(athlete: profile))
    }

    private func go(to next: Step) {
        focus = nil
        run("Couldn't save your answers") {
            try await saveProfile()
            withAnimation(.easeOut(duration: 0.2)) { storedStep = next.rawValue }
        }
    }

    private func setDataSource(_ source: String) {
        run("Couldn't change where runs come from") {
            try await session.updateSettings(SettingsPatch(dataSource: source))
            await session.reloadAfterSourceChange()
        }
    }

    private func finish(generatePlan: Bool) {
        focus = nil
        run("Couldn't finish setup") {
            try await saveProfile()
            try await session.updateSettings(SettingsPatch(onboardingCompleted: true))
            storedStep = Step.about.rawValue
            onFinish(generatePlan)
        }
    }

    /// The week start is stored as the review day (`schedule.dayOfWeek`), the night before.
    private var weekStart: Int {
        pendingWeekStart ?? ((session.settings?.schedule.dayOfWeek ?? 0) + 1) % 7
    }

    private func selectWeekStart(_ start: Int) {
        guard var next = session.settings?.schedule else { return }
        pendingWeekStart = start
        next.dayOfWeek = (start + 6) % 7
        Task {
            defer { if pendingWeekStart == start { pendingWeekStart = nil } }
            await $error.capture("Couldn't save the week start") {
                try await session.updateSettings(SettingsPatch(schedule: next))
            }
        }
    }

    private func run(_ title: LocalizedStringResource, _ action: @escaping () async throws -> Void) {
        guard !isBusy else { return }
        isBusy = true
        Task {
            defer { isBusy = false }
            await $error.capture(title) { try await action() }
        }
    }
}

// MARK: - Pieces

/// A tappable choice in the web's chip style (`rounded-lg px-3 text-xs font-bold`).
private struct OnboardingChip: View {
    let title: String
    let selected: Bool
    let action: () -> Void
    @Environment(\.slop) private var theme

    init(_ title: String, selected: Bool, action: @escaping () -> Void) {
        self.title = title
        self.selected = selected
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(title)
                .bodyFont(13, weight: .bold)
                .foregroundStyle(selected ? .white : SlopTheme.body)
                .padding(.horizontal, 12)
                .frame(minHeight: 40)
                .background(selected ? theme.accentSolid : theme.panel, in: .rect(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(selected ? .clear : SlopTheme.border))
                .contentShape(.rect(cornerRadius: 10))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct ActiveBadge: View {
    @Environment(\.slop) private var theme

    var body: some View {
        Text("Active")
            .bodyFont(10, weight: .bold)
            .foregroundStyle(.white)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(theme.accentSolid, in: .rect(cornerRadius: 6))
    }
}

// MARK: - Focused field reveal

/// Keeps the focused field above a pinned bottom bar when focus moves, the keyboard shrinks
/// the scroll viewport, or a multi-line field grows while typing.
///
/// A plain class kept in `@State`, not `@Observable`: scroll geometry changes on every frame
/// of a scroll and must not re-render the screen.
@MainActor
final class FocusedFieldReveal<ID: Hashable> {
    nonisolated static var space: String { "focused-field-scroll-content" }
    static var topMargin: CGFloat { 12 }
    static var bottomMargin: CGFloat { 16 }
    private static var animation: Animation { .easeOut(duration: 0.2) }

    private var focusedID: ID?
    private var frames: [ID: CGRect] = [:]
    private var geometry: ScrollGeometry?
    private var pendingScroll: Task<Void, Never>?

    func reset() {
        pendingScroll?.cancel()
        pendingScroll = nil
        focusedID = nil
        frames.removeAll()
    }

    func focusDidChange(to id: ID?, position: Binding<ScrollPosition>) {
        focusedID = id
        guard id != nil else {
            pendingScroll?.cancel()
            pendingScroll = nil
            return
        }
        scheduleScroll(position: position)
    }

    func frameDidChange(_ frame: CGRect, for id: ID, position: Binding<ScrollPosition>) {
        let previous = frames[id]
        frames[id] = frame
        guard id == focusedID else { return }
        if previous == nil || frame.maxY > (previous?.maxY ?? 0) + 0.5 {
            scheduleScroll(position: position)
        }
    }

    func geometryDidChange(from old: ScrollGeometry, to new: ScrollGeometry, position: Binding<ScrollPosition>) {
        geometry = new
        guard focusedID != nil else { return }
        let viewportShrank = new.containerSize.height < old.containerSize.height - 0.5
        let contentGrew = new.contentSize.height > old.contentSize.height + 0.5
        if viewportShrank || contentGrew {
            scheduleScroll(position: position)
        }
    }

    private func scheduleScroll(position: Binding<ScrollPosition>) {
        pendingScroll?.cancel()
        // Wait a turn so SwiftUI finishes committing the field's new frame and content size.
        pendingScroll = Task { @MainActor [weak self] in
            guard let self, !Task.isCancelled else { return }
            self.pendingScroll = nil
            self.scrollNow(position: position)
        }
    }

    private func scrollNow(position: Binding<ScrollPosition>) {
        guard let id = focusedID, let frame = frames[id], let geometry else { return }
        guard let target = Self.targetOffset(
            for: frame,
            visibleTop: geometry.contentOffset.y,
            visibleHeight: geometry.containerSize.height
        ) else { return }
        withAnimation(Self.animation) {
            position.wrappedValue.scrollTo(y: target)
        }
    }

    /// Returns the `contentOffset.y` needed to keep `frame` cleanly inside the visible viewport,
    /// or `nil` when it already fits. Prioritizes the bottom edge so growing multi-line fields
    /// stay above the pinned bar even when taller than the remaining viewport.
    static func targetOffset(
        for frame: CGRect,
        visibleTop: CGFloat,
        visibleHeight: CGFloat,
        topMargin: CGFloat = topMargin,
        bottomMargin: CGFloat = bottomMargin
    ) -> CGFloat? {
        guard visibleHeight > 0, frame.height > 0 else { return nil }
        let visibleBottom = visibleTop + visibleHeight
        let target: CGFloat
        if frame.maxY + bottomMargin > visibleBottom {
            target = max(0, frame.maxY + bottomMargin - visibleHeight)
        } else if frame.minY - topMargin < visibleTop,
                  frame.height + topMargin + bottomMargin <= visibleHeight {
            target = max(0, frame.minY - topMargin)
        } else {
            return nil
        }
        return abs(target - visibleTop) >= 1 ? target : nil
    }
}

private extension View {
    func revealField<ID: Hashable>(
        _ id: ID,
        reveal: FocusedFieldReveal<ID>,
        position: Binding<ScrollPosition>
    ) -> some View {
        let space = FocusedFieldReveal<ID>.space
        return onGeometryChange(for: CGRect.self) { $0.frame(in: .named(space)) } action: { frame in
            reveal.frameDidChange(frame, for: id, position: position)
        }
    }
}
