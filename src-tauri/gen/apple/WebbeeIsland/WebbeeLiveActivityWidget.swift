import SwiftUI
import WidgetKit
#if canImport(ActivityKit)
import ActivityKit
#if canImport(AppIntents)
import AppIntents
#endif

@available(iOS 16.2, *)
private enum ImperalIslandTokens {
    // Synced with @imperal/design-tokens v0.12.0 (dark theme sRGB equivalents)
    static let surfaceCard = Color(red: 0.078, green: 0.078, blue: 0.082)   // --imp-color-surface-card
    static let surfaceElev = Color(red: 0.125, green: 0.129, blue: 0.145)   // elevated pill
    static let borderSubtle = Color(red: 0.210, green: 0.215, blue: 0.245)  // --imp-color-border-subtle
    static let text = Color(red: 0.980, green: 0.980, blue: 0.985)          // --imp-color-text
    static let textMuted = Color(red: 0.650, green: 0.660, blue: 0.700)     // --imp-color-text-muted
    static let primary = Color(red: 0.145, green: 0.388, blue: 0.922)       // --imp-color-primary
    static let accent = Color(red: 0.376, green: 0.647, blue: 0.980)        // --imp-color-accent
    static let info = Color(red: 0.576, green: 0.773, blue: 0.992)          // --imp-color-info
    static let guide = Color(red: 0.655, green: 0.545, blue: 0.980)         // Guide commentary tint
    static let success = Color(red: 0.290, green: 0.871, blue: 0.502)       // --imp-color-success
    static let warning = Color(red: 0.980, green: 0.800, blue: 0.082)       // --imp-color-warning
    static let danger = Color(red: 0.973, green: 0.443, blue: 0.443)        // --imp-color-danger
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
                        WebbeeBrandBadge(state: context.state, size: 24)
                        VStack(alignment: .leading, spacing: 1) {
                            Text(leadAgentName(context.state))
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(ImperalIslandTokens.text)
                                .lineLimit(1)
                            Text(leadSubMeta(context.state))
                                .font(.system(size: 9, weight: .medium))
                                .foregroundStyle(ImperalIslandTokens.textMuted)
                                .lineLimit(1)
                        }
                    }
                    .padding(.leading, 4)
                }

                DynamicIslandExpandedRegion(.trailing) {
                    HStack(spacing: 4) {
                        if context.state.waitingCount > 0 {
                            HStack(spacing: 3) {
                                Image(systemName: "exclamationmark.shield.fill")
                                    .font(.system(size: 9, weight: .bold))
                                Text("\(context.state.waitingCount)")
                                    .font(.system(size: 10, weight: .bold, design: .rounded))
                            }
                            .padding(.horizontal, 6)
                            .padding(.vertical, 3)
                            .background(ImperalIslandTokens.warning.opacity(0.24))
                            .foregroundStyle(ImperalIslandTokens.warning)
                            .clipShape(Capsule())
                        } else if context.state.activeAgentsCount > 1 {
                            HStack(spacing: 2) {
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

                        if let pct = normalizedProgressPercent(context.state) {
                            Text("\(pct)%")
                                .font(.system(size: 10, weight: .bold, design: .rounded))
                                .foregroundStyle(phaseColor(context.state))
                                .monospacedDigit()
                                .padding(.horizontal, 6)
                                .padding(.vertical, 3)
                                .background(phaseColor(context.state).opacity(0.20))
                                .clipShape(Capsule())
                        } else if shouldShowLiveTimer(context.state) {
                            Text(context.state.updatedAt, style: .timer)
                                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                .foregroundStyle(phaseColor(context.state))
                                .monospacedDigit()
                                .frame(minWidth: 32, alignment: .trailing)
                        } else {
                            Text(modeBadge(context.state))
                                .font(.system(size: 9, weight: .bold, design: .rounded))
                                .padding(.horizontal, 6)
                                .padding(.vertical, 3)
                                .background(phaseColor(context.state).opacity(0.22))
                                .foregroundStyle(phaseColor(context.state))
                                .clipShape(Capsule())
                        }
                    }
                    .padding(.trailing, 4)
                }

                DynamicIslandExpandedRegion(.center) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 5) {
                            Text(displayTaskTitle(context.state))
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(ImperalIslandTokens.text)
                                .lineLimit(1)
                            Spacer(minLength: 4)
                            if !context.state.stepLabel.isEmpty {
                                Text(context.state.stepLabel)
                                    .font(.system(size: 9, weight: .semibold, design: .rounded))
                                    .foregroundStyle(ImperalIslandTokens.textMuted)
                                    .lineLimit(1)
                            }
                        }

                        if let progressVal = displayProgressValue(context.state) {
                            ProgressView(value: progressVal)
                                .tint(phaseColor(context.state))
                                .scaleEffect(y: 0.78)
                        }
                    }
                    .padding(.horizontal, 4)
                }

                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 6) {
                        // 1. Live alert banner when approval / error / waiting is active
                        let alertMsg = context.state.alertText.trimmingCharacters(in: .whitespacesAndNewlines)
                        if !alertMsg.isEmpty {
                            HStack(spacing: 5) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(ImperalIslandTokens.warning)
                                Text(alertMsg)
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(ImperalIslandTokens.warning)
                                    .lineLimit(1)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 4)
                            .background(ImperalIslandTokens.warning.opacity(0.16))
                            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }

                        // 2. Real live human-readable action, Webbee thinking & Guide commentary
                        VStack(alignment: .leading, spacing: 3) {
                            let liveAction = bestActionLine(context.state)
                            if !liveAction.isEmpty {
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: phaseSymbol(context.state))
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(phaseColor(context.state))
                                        .frame(width: 12, alignment: .center)
                                        .padding(.top, 1)
                                    Text(liveAction)
                                        .font(.system(size: 11, weight: .medium))
                                        .foregroundStyle(ImperalIslandTokens.text.opacity(0.94))
                                        .lineLimit(2)
                                }
                            }

                            let liveGuide = bestGuideLine(context.state)
                            if !liveGuide.isEmpty {
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "compass.drawing")
                                        .font(.system(size: 9, weight: .semibold))
                                        .foregroundStyle(ImperalIslandTokens.guide)
                                        .frame(width: 12, alignment: .center)
                                        .padding(.top, 1)
                                    Text(liveGuide)
                                        .font(.system(size: 10, weight: .medium))
                                        .foregroundStyle(ImperalIslandTokens.guide)
                                        .lineLimit(1)
                                }
                            }

                            let liveThinking = bestThinkingLine(context.state, excluding: liveAction)
                            if !liveThinking.isEmpty {
                                HStack(alignment: .top, spacing: 5) {
                                    Image(systemName: "sparkles")
                                        .font(.system(size: 9, weight: .semibold))
                                        .foregroundStyle(ImperalIslandTokens.accent)
                                        .frame(width: 12, alignment: .center)
                                        .padding(.top, 1)
                                    Text(liveThinking)
                                        .font(.system(size: 10))
                                        .foregroundStyle(ImperalIslandTokens.textMuted)
                                        .lineLimit(1)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        // 3. Multi-agent row & live interactive switcher (iOS 17+ LiveActivityIntent)
                        if context.state.agentSlots.count > 1 {
                            WebbeeAgentSwitcherRow(state: context.state, compact: true)
                        }

                        // 4. Quick deep-link action bar
                        HStack(spacing: 6) {
                            if context.state.waitingCount > 0 {
                                Link(destination: URL(string: "webbee://security")!) {
                                    HStack(spacing: 4) {
                                        Image(systemName: "checkmark.shield.fill")
                                            .font(.system(size: 10, weight: .semibold))
                                        Text("Review (\(context.state.waitingCount))")
                                            .font(.system(size: 10, weight: .semibold))
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 5)
                                    .background(ImperalIslandTokens.warning.opacity(0.22))
                                    .foregroundStyle(ImperalIslandTokens.warning)
                                    .clipShape(Capsule())
                                }
                            } else {
                                Link(destination: resolveDeepLinkURL(context.state.deepLink)) {
                                    HStack(spacing: 4) {
                                        Image(systemName: primaryActionSymbol(context.state))
                                            .font(.system(size: 10, weight: .semibold))
                                        Text(primaryActionLabel(context.state))
                                            .font(.system(size: 10, weight: .semibold))
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 5)
                                    .background(phaseColor(context.state).opacity(0.22))
                                    .foregroundStyle(phaseColor(context.state))
                                    .clipShape(Capsule())
                                }
                            }

                            if context.state.agentSlots.count > 1 {
                                #if canImport(AppIntents)
                                if #available(iOS 17.0, *) {
                                    Button(intent: CycleLiveAgentIntent()) {
                                        HStack(spacing: 3) {
                                            Image(systemName: "arrow.triangle.2.circlepath")
                                                .font(.system(size: 10, weight: .semibold))
                                            Text("Next")
                                                .font(.system(size: 10, weight: .semibold))
                                        }
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 5)
                                        .background(ImperalIslandTokens.surfaceElev)
                                        .foregroundStyle(ImperalIslandTokens.text)
                                        .clipShape(Capsule())
                                    }
                                    .buttonStyle(.plain)
                                }
                                #endif
                            } else if context.state.mode != "live" {
                                Link(destination: URL(string: "webbee://voice")!) {
                                    HStack(spacing: 4) {
                                        Image(systemName: "waveform")
                                            .font(.system(size: 10, weight: .semibold))
                                        Text("Voice")
                                            .font(.system(size: 10, weight: .semibold))
                                    }
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(ImperalIslandTokens.surfaceElev)
                                    .foregroundStyle(ImperalIslandTokens.text)
                                    .clipShape(Capsule())
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 4)
                    .padding(.bottom, 2)
                }
            } compactLeading: {
                WebbeeBrandBadge(state: context.state, size: 18)
            } compactTrailing: {
                if context.state.waitingCount > 0 {
                    HStack(spacing: 2) {
                        Image(systemName: "exclamationmark.circle.fill")
                            .font(.system(size: 10, weight: .bold))
                        Text("\(context.state.waitingCount)")
                            .font(.system(size: 11, weight: .bold, design: .rounded))
                    }
                    .foregroundStyle(ImperalIslandTokens.warning)
                } else if let pct = normalizedProgressPercent(context.state) {
                    HStack(spacing: 3) {
                        if context.state.activeAgentsCount > 1 {
                            Text("\(context.state.activeAgentsCount)x")
                                .font(.system(size: 9, weight: .bold, design: .rounded))
                                .foregroundStyle(ImperalIslandTokens.textMuted)
                        }
                        Text("\(pct)%")
                            .font(.system(size: 11, weight: .bold, design: .rounded))
                            .foregroundStyle(phaseColor(context.state))
                            .monospacedDigit()
                    }
                } else if context.state.activeAgentsCount > 1 {
                    HStack(spacing: 2) {
                        Text("\(context.state.activeAgentsCount)")
                            .font(.system(size: 11, weight: .bold, design: .rounded))
                        Image(systemName: "bolt.fill")
                            .font(.system(size: 9, weight: .bold))
                    }
                    .foregroundStyle(phaseColor(context.state))
                } else {
                    Text(compactLabel(context.state))
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .foregroundStyle(phaseColor(context.state))
                        .lineLimit(1)
                }
            } minimal: {
                WebbeeBrandBadge(state: context.state, size: 18)
            }
            .widgetURL(resolveDeepLinkURL(context.state.deepLink))
            .keylineTint(phaseColor(context.state))
        }
    }
}

@available(iOS 16.2, *)
private struct WebbeeBrandBadge: View {
    let state: WebbeeLiveActivityAttributes.ContentState
    let size: CGFloat

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Image("WebbeeLogo")
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size)
                .clipShape(Circle())
                .overlay(
                    Circle()
                        .strokeBorder(phaseColor(state).opacity(0.9), lineWidth: size >= 24 ? 1.5 : 1.2)
                )

            if state.waitingCount > 0 {
                Circle()
                    .fill(ImperalIslandTokens.warning)
                    .frame(width: max(6, size * 0.30), height: max(6, size * 0.30))
                    .overlay(Circle().stroke(ImperalIslandTokens.surfaceCard, lineWidth: 1))
            }
        }
    }
}

@available(iOS 16.2, *)
private struct WebbeeAgentSwitcherRow: View {
    let state: WebbeeLiveActivityAttributes.ContentState
    let compact: Bool

    var body: some View {
        HStack(spacing: 5) {
            ForEach(state.agentSlots.prefix(4)) { slot in
                let isSelected = slot.id == state.focusedAgentId || (state.focusedAgentId.isEmpty && slot.id == state.agentSlots.first?.id)
                let tint = slotPhaseColor(slot)
                #if canImport(AppIntents)
                if #available(iOS 17.0, *) {
                    Button(intent: SelectLiveAgentIntent(agentId: slot.id)) {
                        slotPill(slot: slot, isSelected: isSelected, tint: tint)
                    }
                    .buttonStyle(.plain)
                } else {
                    Link(destination: resolveDeepLinkURL(slot.deepLink)) {
                        slotPill(slot: slot, isSelected: isSelected, tint: tint)
                    }
                }
                #else
                Link(destination: resolveDeepLinkURL(slot.deepLink)) {
                    slotPill(slot: slot, isSelected: isSelected, tint: tint)
                }
                #endif
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func slotPill(slot: WebbeeLiveAgentSlot, isSelected: Bool, tint: Color) -> some View {
        HStack(spacing: 3) {
            Circle()
                .fill(tint)
                .frame(width: 5, height: 5)
            Text(slot.name)
                .font(.system(size: compact ? 9.5 : 10, weight: isSelected ? .bold : .medium))
                .lineLimit(1)
            if slot.hasAlert {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundStyle(ImperalIslandTokens.warning)
            } else if slot.progress > 0.02 {
                Text("\(Int(round(min(1.0, max(0.0, slot.progress)) * 100)))%")
                    .font(.system(size: 8.5, weight: .semibold, design: .rounded))
                    .foregroundStyle(isSelected ? tint : ImperalIslandTokens.textMuted)
                    .monospacedDigit()
            }
        }
        .padding(.horizontal, compact ? 6 : 8)
        .padding(.vertical, compact ? 3.5 : 4.5)
        .background(isSelected ? tint.opacity(0.22) : ImperalIslandTokens.surfaceElev)
        .foregroundStyle(isSelected ? ImperalIslandTokens.text : ImperalIslandTokens.textMuted)
        .overlay(
            Capsule()
                .strokeBorder(isSelected ? tint.opacity(0.75) : ImperalIslandTokens.borderSubtle, lineWidth: 0.8)
        )
        .clipShape(Capsule())
    }
}

@available(iOS 16.2, *)
private struct WebbeeLockScreenBanner: View {
    let state: WebbeeLiveActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                WebbeeBrandBadge(state: state, size: 38)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(leadAgentName(state))
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(ImperalIslandTokens.text)
                            .lineLimit(1)
                        Text(modeBadge(state))
                            .font(.system(size: 9, weight: .bold, design: .rounded))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(phaseColor(state).opacity(0.22))
                            .foregroundStyle(phaseColor(state))
                            .clipShape(Capsule())
                        if !state.stepLabel.isEmpty {
                            Text(state.stepLabel)
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(ImperalIslandTokens.textMuted)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 4)
                        if let pct = normalizedProgressPercent(state) {
                            Text("\(pct)%")
                                .font(.system(size: 11, weight: .bold, design: .rounded))
                                .foregroundStyle(phaseColor(state))
                                .monospacedDigit()
                        } else if shouldShowLiveTimer(state) {
                            Text(state.updatedAt, style: .timer)
                                .font(.system(size: 11, weight: .semibold, design: .monospaced))
                                .foregroundStyle(ImperalIslandTokens.textMuted)
                                .monospacedDigit()
                        }
                    }

                    Text(displayTaskTitle(state))
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(ImperalIslandTokens.text.opacity(0.95))
                        .lineLimit(1)
                }
            }

            if let progressVal = displayProgressValue(state) {
                ProgressView(value: progressVal)
                    .tint(phaseColor(state))
            }

            // Live alert strip
            let alertMsg = state.alertText.trimmingCharacters(in: .whitespacesAndNewlines)
            if !alertMsg.isEmpty {
                HStack(spacing: 5) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 10, weight: .bold))
                        .foregroundStyle(ImperalIslandTokens.warning)
                    Text(alertMsg)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(ImperalIslandTokens.warning)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(ImperalIslandTokens.warning.opacity(0.16))
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            // Live stream beats: Action + Guide + Thinking
            VStack(alignment: .leading, spacing: 3) {
                let liveAction = bestActionLine(state)
                if !liveAction.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: phaseSymbol(state))
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(phaseColor(state))
                            .frame(width: 13, alignment: .center)
                            .padding(.top, 1)
                        Text(liveAction)
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(ImperalIslandTokens.text.opacity(0.92))
                            .lineLimit(2)
                    }
                }

                let liveGuide = bestGuideLine(state)
                if !liveGuide.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "compass.drawing")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(ImperalIslandTokens.guide)
                            .frame(width: 13, alignment: .center)
                            .padding(.top, 1)
                        Text(liveGuide)
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(ImperalIslandTokens.guide)
                            .lineLimit(1)
                    }
                }

                let liveThinking = bestThinkingLine(state, excluding: liveAction)
                if !liveThinking.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "sparkles")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(ImperalIslandTokens.accent)
                            .frame(width: 13, alignment: .center)
                            .padding(.top, 1)
                        Text(liveThinking)
                            .font(.system(size: 11))
                            .foregroundStyle(ImperalIslandTokens.textMuted)
                            .lineLimit(1)
                    }
                }
            }

            if state.agentSlots.count > 1 {
                WebbeeAgentSwitcherRow(state: state, compact: false)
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

                Link(destination: resolveDeepLinkURL(state.deepLink)) {
                    HStack(spacing: 4) {
                        Image(systemName: primaryActionSymbol(state))
                            .font(.system(size: 11, weight: .semibold))
                        Text(primaryActionLabel(state))
                            .font(.system(size: 11, weight: .semibold))
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(phaseColor(state).opacity(0.18))
                    .foregroundStyle(phaseColor(state))
                    .clipShape(Capsule())
                }

                Spacer(minLength: 4)

                Link(destination: URL(string: "webbee://voice")!) {
                    HStack(spacing: 4) {
                        Image(systemName: "waveform")
                            .font(.system(size: 11, weight: .semibold))
                        Text("Voice")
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
private func resolveDeepLinkURL(_ raw: String) -> URL {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let url = URL(string: trimmed), url.scheme == "webbee" {
        return url
    }
    return URL(string: "webbee://chat")!
}

@available(iOS 16.2, *)
private func leadAgentName(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    if let slot = state.agentSlots.first(where: { $0.id == state.focusedAgentId }) ?? state.agentSlots.first {
        return slot.name
    }
    return "Webbee"
}

@available(iOS 16.2, *)
private func leadSubMeta(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    let dev = state.deviceLabel.trimmingCharacters(in: .whitespacesAndNewlines)
    if !dev.isEmpty && dev.lowercased() != leadAgentName(state).lowercased() {
        return dev
    }
    return modeBadge(state)
}

@available(iOS 16.2, *)
private func shouldShowLiveTimer(_ state: WebbeeLiveActivityAttributes.ContentState) -> Bool {
    let p = state.phase.lowercased()
    return p == "listening" || p == "working" || p == "thinking" || p == "guide" || p == "tools" || p == "speaking"
}

@available(iOS 16.2, *)
private func displayProgressValue(_ state: WebbeeLiveActivityAttributes.ContentState) -> Double? {
    if state.progress > 0.01 && state.progress <= 1.0 {
        return min(1.0, max(0.0, state.progress))
    }
    switch state.phase.lowercased() {
    case "context": return 0.14
    case "thinking": return 0.30
    case "guide": return 0.48
    case "tools", "working": return 0.62
    case "drafting": return 0.86
    case "speaking": return 0.96
    default: return nil
    }
}

@available(iOS 16.2, *)
private func normalizedProgressPercent(_ state: WebbeeLiveActivityAttributes.ContentState) -> Int? {
    guard let val = displayProgressValue(state) else { return nil }
    return max(1, min(100, Int(round(val * 100))))
}

@available(iOS 16.2, *)
private func modeBadge(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    switch state.mode.lowercased() {
    case "live": return "LIVE VOICE"
    case "push": return "DICTATE"
    case "approval": return "ALERT"
    case "agents": return state.activeAgentsCount > 1 ? "\(state.activeAgentsCount) AGENTS" : "AGENT"
    case "chat": return "LIVE"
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
    case "agents": return "Open Agent"
    case "approval": return "Review"
    default: return "Open Chat"
    }
}

@available(iOS 16.2, *)
private func slotPhaseColor(_ slot: WebbeeLiveAgentSlot) -> Color {
    if slot.hasAlert || slot.phase.lowercased() == "attention" {
        return ImperalIslandTokens.warning
    }
    switch slot.phase.lowercased() {
    case "guide": return ImperalIslandTokens.guide
    case "thinking", "context": return ImperalIslandTokens.accent
    case "tools", "working": return ImperalIslandTokens.info
    case "drafting", "speaking": return ImperalIslandTokens.success
    case "error": return ImperalIslandTokens.danger
    default: return ImperalIslandTokens.accent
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
    case "guide": return "compass.drawing"
    case "thinking", "context": return "sparkles"
    case "tools", "working": return "bolt.fill"
    case "drafting": return "text.bubble.fill"
    case "speaking": return "speaker.wave.2.fill"
    case "error": return "exclamationmark.triangle.fill"
    default: return "sparkles"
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
    case "guide": return ImperalIslandTokens.guide
    case "thinking", "context": return ImperalIslandTokens.accent
    case "tools", "working": return ImperalIslandTokens.info
    case "drafting", "speaking": return ImperalIslandTokens.success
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
    case "guide": return "GUIDE"
    case "thinking", "context": return "THINK"
    case "tools", "working": return "LIVE"
    case "drafting": return "WRITE"
    case "speaking": return "TTS"
    case "attention", "agent_wait": return "WAIT"
    case "error": return "ERR"
    default: return "LIVE"
    }
}

@available(iOS 16.2, *)
private func displayTaskTitle(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    let task = state.taskTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !task.isEmpty { return task }
    let sub = state.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !sub.isEmpty { return sub }
    switch state.phase.lowercased() {
    case "guide": return "Webbee reviewing step..."
    case "thinking": return "Webbee is thinking..."
    case "working", "tools": return "Agents working..."
    case "attention", "agent_wait": return "Needs your approval"
    case "speaking": return "Webbee is speaking..."
    default: return "Webbee Live"
    }
}

@available(iOS 16.2, *)
private func bestActionLine(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    let act = state.actionLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if !act.isEmpty { return act }
    let tx = state.transcript.trimmingCharacters(in: .whitespacesAndNewlines)
    if !tx.isEmpty { return tx }
    return state.reply.trimmingCharacters(in: .whitespacesAndNewlines)
}

@available(iOS 16.2, *)
private func bestGuideLine(_ state: WebbeeLiveActivityAttributes.ContentState) -> String {
    return state.guideLine.trimmingCharacters(in: .whitespacesAndNewlines)
}

@available(iOS 16.2, *)
private func bestThinkingLine(_ state: WebbeeLiveActivityAttributes.ContentState, excluding actionLine: String) -> String {
    let th = state.thinkingLine.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !th.isEmpty else { return "" }
    if th == actionLine { return "" }
    return th
}
#endif
