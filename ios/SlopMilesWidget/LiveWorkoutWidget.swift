import ActivityKit
import SwiftUI
import WidgetKit

/// The workout on Apple Watch, on the Lock Screen and in the Dynamic Island.
struct LiveWorkoutWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: LiveWorkoutAttributes.self) { context in
            LiveWorkoutCardView(state: context.state, isLost: context.isStale)
                .widgetURL(LiveWorkoutAttributes.url)
                // Always dark, like the watch app and the live screen it opens.
                .environment(\.colorScheme, .dark)
                .activityBackgroundTint(.black)
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { context in
            let state = context.state
            let accent = liveAccent(for: state)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text(state.title).font(.system(.subheadline, design: .rounded, weight: .bold)).foregroundStyle(accent)
                        ClockText(clock: state.clock).font(.system(size: 34, weight: .semibold, design: .rounded)).foregroundStyle(.yellow)
                    }
                    .lineLimit(1).minimumScaleFactor(0.6)
                    .padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    VStack(alignment: .trailing, spacing: 2) {
                        HeartText(value: context.isStale ? nil : state.heartRate).font(.system(.title3, design: .rounded, weight: .semibold))
                        if let distance = state.distance { Text(distance).font(.subheadline).foregroundStyle(.secondary) }
                    }
                    .padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let target = state.target { Text(target).font(.system(.title3, design: .rounded, weight: .semibold)) }
                        FooterText(state: state, isLost: context.isStale)
                    }
                    .lineLimit(1).minimumScaleFactor(0.7)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 4)
                }
            } compactLeading: {
                Image(systemName: state.symbol ?? "figure.run").foregroundStyle(accent)
            } compactTrailing: {
                // A running clock takes all the width it can get.
                ClockText(clock: state.clock).foregroundStyle(.yellow).lineLimit(1).minimumScaleFactor(0.6).frame(maxWidth: 52)
            } minimal: {
                Image(systemName: state.symbol ?? "figure.run").foregroundStyle(accent)
            }
            .widgetURL(LiveWorkoutAttributes.url)
        }
    }
}

/// Cached fallback for Live Activities started before `accentDark` was included in `ContentState`.
private let fallbackLiveAccent: Color = WidgetSnapshotStore.load()?.accent ?? WidgetTokens.fallbackAccent

private func liveAccent(for state: LiveWorkoutAttributes.ContentState) -> Color {
    state.accentDark.map { Color(uiColor: UIColor(hex: $0)) } ?? fallbackLiveAccent
}

private struct LiveWorkoutCardView: View {
    var state: LiveWorkoutAttributes.ContentState
    var isLost: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(state.title).font(.system(.headline, design: .rounded, weight: .bold)).foregroundStyle(liveAccent(for: state))
                Spacer(minLength: 8)
                if let target = state.target { Text(target).font(.system(.headline, design: .rounded)) }
            }
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                ClockText(clock: state.clock).font(.system(size: 44, weight: .semibold, design: .rounded)).foregroundStyle(.yellow)
                Spacer(minLength: 0)
                if !state.isOver { HeartText(value: isLost ? nil : state.heartRate).font(.system(.title2, design: .rounded, weight: .semibold)) }
                if let distance = state.distance { Text(distance).font(.system(.title3, design: .rounded, weight: .semibold)) }
            }
            FooterText(state: state, isLost: isLost)
        }
        .lineLimit(1).minimumScaleFactor(0.6)
        .foregroundStyle(.primary)
        .padding(16)
    }
}

private struct FooterText: View {
    var state: LiveWorkoutAttributes.ContentState
    var isLost: Bool

    var body: some View {
        if isLost, !state.isOver {
            Text("Watch not connected").font(.subheadline).foregroundStyle(.orange)
        } else if let next = state.next {
            Text("Next: \(next)").font(.subheadline).foregroundStyle(.secondary)
        }
    }
}

private struct HeartText: View {
    var value: Int?

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "heart.fill").imageScale(.small).foregroundStyle(.red)
            Text(value.map(String.init) ?? "--").monospacedDigit()
        }
        .fixedSize()
    }
}

private struct ClockText: View {
    var clock: LiveWorkoutAttributes.ContentState.Clock

    var body: some View {
        Group {
            switch clock {
            case .down(let from, let to): Text(timerInterval: min(from, to)...to, countsDown: true)
            case .up(let from): Text(timerInterval: from...from.addingTimeInterval(24 * 3600), countsDown: false)
            case .overtime(let from):
                HStack(spacing: 0) {
                    Text("+")
                    Text(timerInterval: from...from.addingTimeInterval(24 * 3600), countsDown: false)
                }
                .foregroundStyle(.orange)
            case .still(let text): Text(text)
            }
        }
        .monospacedDigit()
    }
}
