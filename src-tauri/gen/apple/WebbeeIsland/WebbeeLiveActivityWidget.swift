import SwiftUI
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.2, *)
private enum ImperalIslandTokens {
    // Synced with @imperal/design-tokens v0.11.0 (dark theme sRGB equivalents)
    static let surfaceCard = Color(red: 0.078, green: 0.078, blue: 0.082)   // --imp-color-surface-card
    static let borderSubtle = Color(red: 0.196, green: 0.196, blue: 0.227) // --imp-color-border-subtle
    static let text = Color(red: 0.980, green: 0.980, blue: 0.980)         // --imp-color-text
    static let textMuted = Color(red: 0.631, green: 0.631, blue: 0.667)    // --imp-color-text-muted
    static let primary = Color(red: 0.145, green: 0.388, blue: 0.922)      // --imp-color-primary (--imp-blue-600)
    static let accent = Color(red: 0.376, green: 0.647, blue: 0.980)       // --imp-color-accent (--imp-blue-400)
    static let info = Color(red: 0.576, green: 0.773, blue: 0.992)         // --imp-color-info (--imp-blue-300)
    static let success = Color(red: 0.290, green: 0.871, blue: 0.502)      // --imp-color-success (--imp-green-400)
    static let warning = Color(red: 0.980, green: 0.800, blue: 0.082)      // --imp-color-warning (--imp-yellow-400)
    static let danger = Color(red: 0.973, green: 0.443, blue: 0.443)       // --imp-color-danger (--imp-red-400)
}

@available(iOS 16.2, *)
struct WebbeeLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WebbeeLiveActivityAttributes.self) { context in
            WebbeeLockScreenBanner(state: context.state)
                .activityBackgroundTint(ImperalIslandTokens.surfaceCard)
                .activitySystemActionForegroundColor(ImperalIslandTokens.text)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        Image(systemName: phaseSymbol(context.state.phase))
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(phaseColor(context.state.phase))
                        Text("Webbee")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(.white)
                    }
                    .padding(.leading, 4)
                }

                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.state.mode == "live" ? "LIVE" : "VOICE")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(phaseColor(context.state.phase).opacity(0.22))
                        .foregroundStyle(phaseColor(context.state.phase))
                        .clipShape(Capsule())
                        .padding(.trailing, 4)
                }

                DynamicIslandExpandedRegion(.center) {
                    Text(displayStatus(context.state))
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(.white.opacity(0.92))
                        .lineLimit(1)
                }

                DynamicIslandExpandedRegion(.bottom) {
                    let detail = bestDetailLine(context.state)
                    if !detail.isEmpty {
                        Text(detail)
                            .font(.system(size: 12))
                            .foregroundStyle(.white.opacity(0.75))
                            .lineLimit(2)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 6)
                            .padding(.bottom, 2)
                    } else {
                        WebbeeCompactWave(phase: context.state.phase)
                            .frame(height: 16)
                            .padding(.horizontal, 12)
                    }
                }
            } compactLeading: {
                Image(systemName: phaseSymbol(context.state.phase))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(phaseColor(context.state.phase))
            } compactTrailing: {
                Text(compactLabel(context.state.phase))
                    .font(.system(size: 11, weight: .semibold, design: .rounded))
                    .foregroundStyle(phaseColor(context.state.phase))
                    .lineLimit(1)
            } minimal: {
                Image(systemName: phaseSymbol(context.state.phase))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(phaseColor(context.state.phase))
            }
            .keylineTint(phaseColor(context.state.phase))
        }
    }
}

@available(iOS 16.2, *)
private struct WebbeeLockScreenBanner: View {
    let state: WebbeeLiveActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(phaseColor(state.phase).opacity(0.22))
                    .frame(width: 40, height: 40)
                Image(systemName: phaseSymbol(state.phase))
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(phaseColor(state.phase))
            }

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text("Webbee Mobile")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white)
                    Text(state.mode == "live" ? "LIVE" : "VOICE")
                        .font(.system(size: 9, weight: .bold, design: .rounded))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(phaseColor(state.phase).opacity(0.22))
                        .foregroundStyle(phaseColor(state.phase))
                        .clipShape(Capsule())
                }

                Text(displayStatus(state))
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(.white.opacity(0.9))
                    .lineLimit(1)

                let detail = bestDetailLine(state)
                if !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 11))
                        .foregroundStyle(.white.opacity(0.7))
                        .lineLimit(2)
                }
            }

            Spacer(minLength: 4)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }
}

private struct WebbeeCompactWave: View {
    let phase: String
    private let heights: [CGFloat] = [6, 12, 9, 15, 11, 14, 8, 13, 7]

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<heights.count, id: \.self) { idx in
                Capsule()
                    .fill(phaseColor(phase).opacity(phase == "listening" || phase == "speaking" ? 0.9 : 0.45))
                    .frame(width: 3, height: phase == "idle" ? 4 : heights[idx])
            }
        }
    }
}

private func phaseSymbol(_ phase: String) -> String {
    switch phase.lowercased() {
    case "connecting": return "antenna.radiowaves.left.and.right"
    case "listening": return "mic.fill"
    case "transcribing": return "waveform"
    case "thinking": return "sparkles"
    case "speaking": return "speaker.wave.2.fill"
    case "error": return "exclamationmark.triangle.fill"
    default: return "waveform.circle.fill"
    }
}

private func phaseColor(_ phase: String) -> Color {
    switch phase.lowercased() {
    case "connecting": return ImperalIslandTokens.warning
    case "listening": return ImperalIslandTokens.danger
    case "transcribing": return ImperalIslandTokens.warning
    case "thinking": return ImperalIslandTokens.accent
    case "speaking": return ImperalIslandTokens.success
    case "error": return ImperalIslandTokens.danger
    default: return ImperalIslandTokens.accent
    }
}

private func compactLabel(_ phase: String) -> String {
    switch phase.lowercased() {
    case "connecting": return "CONN"
    case "listening": return "REC"
    case "transcribing": return "STT"
    case "thinking": return "AI"
    case "speaking": return "TTS"
    case "error": return "ERR"
    default: return "LIVE"
    }
}

private func displayStatus(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    let trimmed = state.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty { return trimmed }
    switch state.phase.lowercased() {
    case "connecting": return "Connecting..."
    case "listening": return "Listening..."
    case "transcribing": return "Transcribing..."
    case "thinking": return "Webbee is thinking..."
    case "speaking": return "Webbee is speaking..."
    case "error": return "Voice session paused"
    default: return "Webbee Live Voice"
    }
}

private func bestDetailLine(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    let rep = state.reply.trimmingCharacters(in: .whitespacesAndNewlines)
    let tx = state.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
    if state.phase.lowercased() == "speaking" && !rep.isEmpty {
        return rep
    }
    if !tx.isEmpty {
        return tx
    }
    return rep
}
#endif
