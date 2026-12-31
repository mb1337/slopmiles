import Foundation

extension WorkoutTemplate {
    /// Ready to start, or to make one's own. They go by feel, since nothing is known of the athlete yet.
    nonisolated static let starters: [WorkoutTemplate] = [
        WorkoutTemplate(
            title: String(localized: "Easy Run"), workoutType: .easy, targetDurationMinutes: 30,
            targetPaceDescription: String(localized: "Conversational")
        ),
        WorkoutTemplate(title: String(localized: "20 min Tempo"), workoutType: .tempo, structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 600),
            blocks: [.init(repeat: 1, steps: [
                WorkoutStep(durationSeconds: 1200, cue: String(localized: "Comfortably hard"), purpose: "work"),
            ])],
            cooldown: WorkoutStep(durationSeconds: 600)
        )),
        WorkoutTemplate(title: String(localized: "6 × 800 m"), workoutType: .intervals, structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 600),
            blocks: [.init(repeat: 6, steps: [
                WorkoutStep(distanceMeters: 800, splitMeters: 400, cue: String(localized: "Hard but controlled"), purpose: "work"),
                WorkoutStep(durationSeconds: 120, purpose: "recovery"),
            ])],
            cooldown: WorkoutStep(durationSeconds: 600)
        )),
        WorkoutTemplate(title: String(localized: "8 Short Hills"), workoutType: .hills, structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 600),
            blocks: [.init(repeat: 8, steps: [
                WorkoutStep(durationSeconds: 45, cue: String(localized: "Strong uphill"), purpose: "work"),
                WorkoutStep(durationSeconds: 90, cue: String(localized: "Easy back down"), purpose: "recovery"),
            ])],
            cooldown: WorkoutStep(durationSeconds: 600)
        )),
        WorkoutTemplate(title: String(localized: "Treadmill 5 × 3 min"), workoutType: .intervals, treadmill: true, structure: WorkoutStructure(
            warmup: WorkoutStep(durationSeconds: 600, inclinePercent: 1),
            blocks: [.init(repeat: 5, steps: [
                WorkoutStep(durationSeconds: 180, inclinePercent: 1, cue: String(localized: "Hard but controlled"), purpose: "work"),
                WorkoutStep(durationSeconds: 120, inclinePercent: 0, purpose: "recovery"),
            ])],
            cooldown: WorkoutStep(durationSeconds: 300, inclinePercent: 0)
        )),
        WorkoutTemplate(title: String(localized: "Runner's Strength"), workoutType: .strength, strengthStructure: StrengthStructure(
            activity: .functional,
            blocks: [.init(repeat: 3, steps: [
                StrengthStep(
                    name: String(localized: "Squat"), reps: "12", purpose: "work",
                    description: String(localized: "Feet shoulder width, chest up. Sit back until your thighs are level.")
                ),
                StrengthStep(
                    name: String(localized: "Push-up"), reps: "10", purpose: "work",
                    description: String(localized: "Hands under your shoulders, body in one line. Drop to your knees if you need to.")
                ),
                StrengthStep(
                    name: String(localized: "Reverse lunge"), reps: String(localized: "10/leg"), purpose: "work",
                    description: String(localized: "Step back and lower until both knees are bent at right angles, then push through the front heel.")
                ),
                StrengthStep(
                    name: String(localized: "Plank"), durationSeconds: 40, purpose: "work",
                    description: String(localized: "Elbows under your shoulders, hips level. Keep breathing.")
                ),
                StrengthStep(durationSeconds: 60, purpose: "recovery"),
            ])]
        )),
    ]
}
