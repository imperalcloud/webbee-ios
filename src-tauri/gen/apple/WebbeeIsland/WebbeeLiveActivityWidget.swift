import SwiftUI
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.2, *)
private enum ImperalIslandTokens {
    // Synced with @imperal/design-tokens v0.11.0 (dark theme sRGB equivalents)
    static let surfaceCard = Color(red: 0.078, green: 0.078, blue: 0.082)   // --imp-color-surface-card
    static let surfaceElev = Color(red: 0.118, green: 0.118, blue: 0.130)   // elevated pill
    static let borderSubtle = Color(red: 0.196, green: 0.196, blue: 0.227)  // --imp-color-border-subtle
    static let text = Color(red: 0.980, green: 0.980, blue: 0.980)          // --imp-color-text
    static let textMuted = Color(red: 0.631, green: 0.631, blue: 0.667)     // --imp-color-text-muted
    static let primary = Color(red: 0.145, green: 0.388, blue: 0.922)       // --imp-color-primary (--imp-blue-600)
    static let accent = Color(red: 0.376, green: 0.647, blue: 0.980)        // --imp-color-accent (--imp-blue-400)
    static let info = Color(red: 0.576, green: 0.773, blue: 0.992)          // --imp-color-info (--imp-blue-300)
    static let success = Color(red: 0.290, green: 0.871, blue: 0.502)       // --imp-color-success (--imp-green-400)
    static let warning = Color(red: 0.980, green: 0.800, blue: 0.082)       // --imp-color-warning (--imp-yellow-400)
    static let danger = Color(red: 0.973, green: 0.443, blue: 0.443)        // --imp-color-danger (--imp-red-400)
}

@available(iOS 16.2, *)
struct WebbeeLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WebbeeLiveActivityAttributes.self) { context in
            WebbeeLockScreenBanner(state: context.state)
                .activityBackgroundTint(ImperalIslandTokens.surfaceCard)
                .activitySystemActionForegroundColor(ImperalIslandTokens.text)
                .widgetURL(resolveDeepLinkURL(context.state.deepLink))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 6) {
                        ZStack {
                            Circle()
                                .fill(phaseColor(context.state).opacity(0.22))
                                .frame(width: 24, height: 24)
                            Image(systemName: phaseSymbol(context.state))
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(phaseColor(context.state))
                        }
                        VStack(alignment: .leading, spacing: 1) {
                            Text("Webbee")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(ImperalIslandTokens.text)
                                .lineLimit(1)
                            if !context.state.deviceLabel.isEmpty {
                                Text(context.state.deviceLabel)
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundStyle(ImperalIslandTokens.textMuted)
                                    .lineLimit(1)
                            }
                        }
                    }
                    .padding(.leading, 4)
                }

                DynamicIslandExpandedRegion(.trailing) {
                    HStack(spacing: 5) {
                        if context.state.waitingCount > 0 {
                            HStack(spacing: 3) {
                                Image(systemName: "shield.lefthalf.filled.badge.checkmark")
                                    .font(.system(size: 9, weight: .bold))
                                Text("\(context.state.waitingCount)")
                                    .font(.system(size: 10, weight: .bold, design: .rounded))
                            }
                            .padding(.horizontal, 6)
                            .padding(.vertical, 3)
                            .background(ImperalIslandTokens.warning.opacity(0.24))
                            .foregroundStyle(ImperalIslandTokens.warning)
                            .clipShape(Capsule())
                        } else if context.state.activeAgentsCount > 0 {
                            HStack(spacing: 3) {
                                Image(systemName: "cpu")
                                    .font(.system(size: 9, weight: .bold))
                                Text("\(context.state.activeAgentsCount)")
                                    .font(.system(size: 10, weight: .bold, design: .rounded))
                            }
                            .padding(.horizontal, 6)
                            .padding(.vertical, 3)
                            .background(ImperalIslandTokens.accent.opacity(0.22))
                            .foregroundStyle(ImperalIslandTokens.accent)
                            .clipShape(Capsule())
                        }

                        if shouldShowLiveTimer(context.state) {
                            Text(context.state.updatedAt, style: .timer)
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundStyle(phaseColor(context.state))
                                .monospacedDigit()
                                .frame(minWidth: 32, alignment: .trailing)
                        } else {
                            Text(modeBadge(context.state))
                                .font(.system(size: 10, weight: .bold, design: .rounded))
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(phaseColor(context.state).opacity(0.22))
                                .foregroundStyle(phaseColor(context.state))
                                .clipShape(Capsule())
                        }
                    }
                    .padding(.trailing, 4)
                }

                DynamicIslandExpandedRegion(.center) {
                    VStack(spacing: 4) {
                        Text(displayStatus(context.state))
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(ImperalIslandTokens.text)
                            .lineLimit(1)

                        if context.state.progress > 0.01 && context.state.progress <= 1.0 {
                            ProgressView(value: min(1.0, max(0.0, context.state.progress)))
                                .tint(phaseColor(context.state))
                                .scaleEffect(y: 0.75)
                                .padding(.horizontal, 6)
                        }
                    }
                }

                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 8) {
                        let detail = bestDetailLine(context.state)
                        if !detail.isEmpty {
                            Text(detail)
                                .font(.system(size: 12))
                                .foregroundStyle(ImperalIslandTokens.text.opacity(0.82))
                                .lineLimit(2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 4)
                        } else {
                            WebbeeCompactWave(state: context.state)
                                .frame(height: 16)
                                .padding(.horizontal, 12)
                        }

                        // Quick deep-link action bar inside expanded Dynamic Island
                        HStack(spacing: 8) {
                            if context.state.waitingCount > 0 {
                                Link(destination: URL(string: "webbee://security")!) {
                                    HStack(spacing: 4) {
                                        Image(systemName: "checkmark.shield.fill")
                                            .font(.system(size: 11, weight: .semibold))
                                        Text("Review (\(context.state.waitingCount))")
                                            .font(.system(size: 11, weight: .semibold))
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                                    .background(ImperalIslandTokens.warning.opacity(0.22))
                                    .foregroundStyle(ImperalIslandTokens.warning)
                                    .clipShape(Capsule())
                                }
                            } else {
                                Link(destination: resolveDeepLinkURL(context.state.deepLink)) {
                                    HStack(spacing: 4) {
                                        Image(systemName: primaryActionSymbol(context.state))
                                            .font(.system(size: 11, weight: .semibold))
                                        Text(primaryActionLabel(context.state))
                                            .font(.system(size: 11, weight: .semibold))
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                                    .background(phaseColor(context.state).opacity(0.22))
                                    .foregroundStyle(phaseColor(context.state))
                                    .clipShape(Capsule())
                                }
                            }

                            if context.state.mode != "live" {
                                Link(destination: URL(string: "webbee://voice")!) {
                                    HStack(spacing: 4) {
                                        Image(systemName: "waveform")
                                            .font(.system(size: 11, weight: .semibold))
                                        Text("Voice")
                                            .font(.system(size: 11, weight: .semibold))
                                    }
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 6)
                                    .background(ImperalIslandTokens.surfaceElev)
                                    .foregroundStyle(ImperalIslandTokens.text)
                                    .clipShape(Capsule())
                                }
                            }
                        }
                        .padding(.horizontal, 4)
                    }
                    .padding(.bottom, 2)
                }
            } compactLeading: {
                Image(systemName: phaseSymbol(context.state))
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(phaseColor(context.state))
            } compactTrailing: {
                if context.state.waitingCount > 0 {
                    HStack(spacing: 2) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .font(.system(size: 10, weight: .bold))
                        Text("\(context.state.waitingCount)")
                            .font(.system(size: 11, weight: .bold, design: .rounded))
                    }
                    .foregroundStyle(ImperalIslandTokens.warning)
                } else if context.state.mode == "agents" && context.state.activeAgentsCount > 0 {
                    HStack(spacing: 2) {
                        Text("\(context.state.activeAgentsCount)")
                            .font(.system(size: 11, weight: .bold, design: .rounded))
                        Image(systemName: "bolt.fill")
                            .font(.system(size: 9, weight: .bold))
                    }
                    .foregroundStyle(phaseColor(context.state))
                } else if context.state.progress > 0.05 && context.state.progress <= 1.0 {
                    Text("\(Int(round(context.state.progress * 100)))%")
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(phaseColor(context.state))
                        .monospacedDigit()
                } else {
                    Text(compactLabel(context.state))
                        .font(.system(size: 11, weight: .semibold, design: .rounded))
                        .foregroundStyle(phaseColor(context.state))
                        .lineLimit(1)
                }
            } minimal: {
                Image(systemName: phaseSymbol(context.state))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(phaseColor(context.state))
            }
            .widgetURL(resolveDeepLinkURL(context.state.deepLink))
            .keylineTint(phaseColor(context.state))
        }
    }
}

@available(iOS 16.2, *)
private struct WebbeeLockScreenBanner: View {
    let state: WebbeeLiveActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                ZStack {
                    Circle()
                        .fill(phaseColor(state).opacity(0.20))
                        .frame(width: 42, height: 42)
                    Image(systemName: phaseSymbol(state))
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(phaseColor(state))
                }

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text("Webbee")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(ImperalIslandTokens.text)
                        Text(modeBadge(state))
                            .font(.system(size: 9, weight: .bold, design: .rounded))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(phaseColor(state).opacity(0.22))
                            .foregroundStyle(phaseColor(state))
                            .clipShape(Capsule())
                        if !state.deviceLabel.isEmpty {
                            Text(state.deviceLabel)
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(ImperalIslandTokens.textMuted)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        if shouldShowLiveTimer(state) {
                            Text(state.updatedAt, style: .timer)
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                .foregroundStyle(ImperalIslandTokens.textMuted)
                                .monospacedDigit()
                        }
                    }

                    Text(displayStatus(state))
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(ImperalIslandTokens.text.opacity(0.95))
                        .lineLimit(1)

                    let detail = bestDetailLine(state)
                    if !detail.isEmpty {
                        Text(detail)
                            .font(.system(size: 12))
                            .foregroundStyle(ImperalIslandTokens.textMuted)
                            .lineLimit(2)
                    }
                }
            }

            if state.progress > 0.01 && state.progress <= 1.0 {
                ProgressView(value: min(1.0, max(0.0, state.progress)))
                    .tint(phaseColor(state))
            }

            HStack(spacing: 8) {
                if state.waitingCount > 0 {
                    Link(destination: URL(string: "webbee://security")!) {
                        HStack(spacing: 4) {
                            Image(systemName: "checkmark.shield.fill")
                                .font(.system(size: 11, weight: .semibold))
                            Text("Review (\(state.waitingCount))")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(ImperalIslandTokens.warning.opacity(0.22))
                        .foregroundStyle(ImperalIslandTokens.warning)
                        .clipShape(Capsule())
                    }
                }

                if state.activeAgentsCount > 0 {
                    Link(destination: resolveDeepLinkURL(state.deepLink)) {
                        HStack(spacing: 4) {
                            Image(systemName: "cpu")
                                .font(.system(size: 11, weight: .semibold))
                            Text("\(state.activeAgentsCount) active")
                                .font(.system(size: 11, weight: .semibold))
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(ImperalIslandTokens.accent.opacity(0.18))
                        .foregroundStyle(ImperalIslandTokens.accent)
                        .clipShape(Capsule())
                    }
                }

                Spacer(minLength: 4)

                Link(destination: URL(string: "webbee://voice")!) {
                    HStack(spacing: 4) {
                        Image(systemName: "waveform")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Live Voice")
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(ImperalIslandTokens.surfaceElev)
                    .foregroundStyle(ImperalIslandTokens.text)
                    .clipShape(Capsule())
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }
}

@available(iOS 16.2, *)
private struct WebbeeCompactWave: View {
    let state: WebbeeLiveActivityAttributes.ContentState
    private let heights: [CGFloat] = [6, 12, 9, 15, 11, 14, 8, 13, 7]

    var body: some View {
        HStack(spacing: 4) {
            ForEach(0..<heights.count, id: \.self) { idx in
                Capsule()
                    .fill(phaseColor(state).opacity(
                        state.phase == "listening" || state.phase == "speaking" || state.phase == "working" ? 0.92 : 0.45
                    ))
                    .frame(width: 3, height: state.phase == "idle" ? 4 : heights[idx])
            }
        }
    }
}

@available(iOS 16.2, *)
private func resolveDeepLinkURL(_ raw: String) -> URL {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let url = URL(string: trimmed), url.scheme == "webbee" {
        return url
    }
    return URL(string: "webbee://voice")!
}

@available(iOS 16.2, *)
private func shouldShowLiveTimer(_ state: WebbeeLiveActivityAttributes.ContentState) -> Bool {
    let p = state.phase.lowercased()
    return p == "listening" || p == "working" || p == "thinking" || p == "speaking"
}

@available(iOS 16.2, *)
private func modeBadge(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    switch state.mode.lowercased() {
    case "live": return "LIVE"
    case "push": return "DICTATE"
    case "approval": return "APPROVAL"
    case "agents": return "AGENTS"
    case "chat": return "TASK"
    default: return "WEBBEE"
    }
}

@available(iOS 16.2, *)
private func primaryActionSymbol(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    switch state.mode.lowercased() {
    case "live": return "waveform"
    case "agents": return "cpu"
    case "approval": return "checkmark.shield.fill"
    default: return "bubble.left.and.bubble.right.fill"
    }
}

@available(iOS 16.2, *)
private func primaryActionLabel(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    switch state.mode.lowercased() {
    case "live": return "Open Live"
    case "agents": return "Inspect Agent"
    case "approval": return "Review"
    default: return "Open Chat"
    }
}

@available(iOS 16.2, *)
private func phaseSymbol(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    if state.waitingCount > 0 || state.phase.lowercased() == "attention" || state.phase.lowercased() == "agent_wait" {
        return "exclamationmark.shield.fill"
    }
    switch state.phase.lowercased() {
    case "connecting": return "antenna.radiowaves.left.and.right"
    case "listening": return "mic.fill"
    case "transcribing": return "waveform"
    case "thinking": return "sparkles"
    case "working": return "cpu.fill"
    case "speaking": return "speaker.wave.2.fill"
    case "error": return "exclamationmark.triangle.fill"
    default: return "waveform.circle.fill"
    }
}

@available(iOS 16.2, *)
private func phaseColor(_ state: WebbeeLiveActivityAttributes.ContentState) -> Color {
    if state.waitingCount > 0 || state.phase.lowercased() == "attention" || state.phase.lowercased() == "agent_wait" {
        return ImperalIslandTokens.warning
    }
    switch state.phase.lowercased() {
    case "connecting": return ImperalIslandTokens.warning
    case "listening": return ImperalIslandTokens.danger
    case "transcribing": return ImperalIslandTokens.warning
    case "thinking": return ImperalIslandTokens.accent
    case "working": return ImperalIslandTokens.info
    case "speaking": return ImperalIslandTokens.success
    case "error": return ImperalIslandTokens.danger
    default: return ImperalIslandTokens.accent
    }
}

@available(iOS 16.2, *)
private func compactLabel(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    switch state.phase.lowercased() {
    case "connecting": return "CONN"
    case "listening": return "REC"
    case "transcribing": return "STT"
    case "thinking": return "AI"
    case "working": return "RUN"
    case "speaking": return "TTS"
    case "attention", "agent_wait": return "WAIT"
    case "error": return "ERR"
    default: return "LIVE"
    }
}

@available(iOS 16.2, *)
private func displayStatus(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    let trimmed = state.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty { return trimmed }
    switch state.phase.lowercased() {
    case "connecting": return "Connecting..."
    case "listening": return "Listening..."
    case "transcribing": return "Transcribing..."
    case "thinking": return "Webbee is thinking..."
    case "working": return "Agents working..."
    case "attention", "agent_wait": return "Needs your approval"
    case "speaking": return "Webbee is speaking..."
    case "error": return "Voice session paused"
    default: return "Webbee Live"
    }
}

@available(iOS 16.2, *)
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
