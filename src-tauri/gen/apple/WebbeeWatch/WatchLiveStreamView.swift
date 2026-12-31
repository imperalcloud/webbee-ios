import SwiftUI

/// Dedicated Apple Watch screen for Webbee's real-time Live Thought Stream.
/// Mirrors Dynamic Island & iPhone Hub 1:1: active task, progress bar, Guide commentary,
/// Webbee thinking, human-readable actions, alerts, and multi-agent switching.
struct WatchLiveStreamView: View {
    @ObservedObject var authStore: WatchAuthStore
    @ObservedObject var liveStream: WatchLiveStreamStore
    let isRu: Bool
    let onOpenVoice: () -> Void

    private var snap: WatchLiveSnapshot {
        liveStream.snapshot
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                headerRow

                if !snap.active {
                    idleStateCard
                } else {
                    if snap.agentSlots.count > 1 {
                        agentSwitcherStrip
                    }

                    if !snap.alertText.isEmpty {
                        alertBanner(snap.alertText)
                    }

                    taskAndProgressCard
                    liveThoughtCard
                }
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 10)
        }
    }

    // MARK: - Header

    private var headerRow: some View {
        HStack(spacing: 5) {
            Button {
                onOpenVoice()
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: "waveform")
                        .font(.system(size: 10, weight: .semibold))
                    Text(isRu ? "Голос" : "Voice")
                        .font(.caption2.weight(.semibold))
                }
                .foregroundColor(ImperalWatchTokens.text)
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(Capsule().fill(ImperalWatchTokens.surfaceCard))
            }
            .buttonStyle(.plain)

            HStack(spacing: 4) {
                Circle()
                    .fill(snap.active ? phaseColor(snap.phase, hasAlert: snap.waitingCount > 0) : ImperalWatchTokens.textMuted.opacity(0.5))
                    .frame(width: 6, height: 6)
                Text(isRu ? "Поток" : "Live")
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(ImperalWatchTokens.text)
            }

            Spacer(minLength: 2)

            if snap.waitingCount > 0 {
                HStack(spacing: 2) {
                    Image(systemName: "exclamationmark.shield.fill")
                        .font(.system(size: 9, weight: .bold))
                    Text("\(snap.waitingCount)")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                }
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(ImperalWatchTokens.warning.opacity(0.24))
                .foregroundColor(ImperalWatchTokens.warning)
                .clipShape(Capsule())
            } else if snap.activeAgentsCount > 1 {
                HStack(spacing: 2) {
                    Image(systemName: "cpu")
                        .font(.system(size: 9, weight: .bold))
                    Text("\(snap.activeAgentsCount)")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                }
                .padding(.horizontal, 5)
                .padding(.vertical, 2)
                .background(ImperalWatchTokens.accent.opacity(0.22))
                .foregroundColor(ImperalWatchTokens.accent)
                .clipShape(Capsule())
            }

            Button {
                Task {
                    await liveStream.refreshNow(authStore: authStore, isRu: isRu)
                }
            } label: {
                Group {
                    if liveStream.isRefreshing {
                        ProgressView()
                            .scaleEffect(0.55)
                    } else {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundColor(ImperalWatchTokens.text.opacity(0.85))
                    }
                }
                .frame(width: 22, height: 22)
                .background(Circle().fill(Color.white.opacity(0.11)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isRu ? "Обновить поток" : "Refresh stream")
        }
    }

    // MARK: - Multi-Agent Switcher

    private var agentSwitcherStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(snap.agentSlots) { slot in
                    let isSelected = slot.id == snap.focusedSlot?.id
                    let tint = phaseColor(slot.phase, hasAlert: slot.hasAlert)
                    Button {
                        liveStream.selectSlot(slot.id)
                    } label: {
                        HStack(spacing: 4) {
                            Circle()
                                .fill(tint)
                                .frame(width: 5, height: 5)
                            Text(slot.name)
                                .font(.system(size: 10, weight: isSelected ? .bold : .medium))
                                .foregroundColor(isSelected ? .white : ImperalWatchTokens.textMuted)
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 7)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(isSelected ? tint.opacity(0.28) : ImperalWatchTokens.surfaceCard)
                        )
                        .overlay(
                            Capsule()
                                .stroke(isSelected ? tint.opacity(0.75) : ImperalWatchTokens.borderSubtle, lineWidth: 0.75)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.vertical, 1)
        }
    }

    // MARK: - Alert Banner

    private func alertBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 5) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 10, weight: .bold))
                .foregroundColor(ImperalWatchTokens.warning)
                .padding(.top, 1)
            Text(message)
                .font(.system(size: 10, weight: .semibold))
                .foregroundColor(ImperalWatchTokens.warning)
                .fixedSize(horizontal: false, vertical: true)
                .lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .background(ImperalWatchTokens.warning.opacity(0.16))
        .overlay(
            RoundedRectangle(cornerRadius: 9, style: .continuous)
                .stroke(ImperalWatchTokens.warning.opacity(0.45), lineWidth: 0.8)
        )
        .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
    }

    // MARK: - Task + Progress Card

    private var taskAndProgressCard: some View {
        let tint = phaseColor(snap.phase, hasAlert: snap.waitingCount > 0)
        let progressVal = effectiveProgress(snap)
        let pct = progressVal.map { max(1, min(100, Int(round($0 * 100)))) }

        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 5) {
                Image("WebbeeOrb")
                    .resizable()
                    .scaledToFill()
                    .frame(width: 18, height: 18)
                    .clipShape(Circle())
                    .overlay(Circle().stroke(tint.opacity(0.8), lineWidth: 1))

                VStack(alignment: .leading, spacing: 0) {
                    Text(snap.leadName)
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundColor(ImperalWatchTokens.text)
                        .lineLimit(1)
                    if !snap.deviceLabel.isEmpty && snap.deviceLabel.lowercased() != snap.leadName.lowercased() {
                        Text(snap.deviceLabel)
                            .font(.system(size: 9))
                            .foregroundColor(ImperalWatchTokens.textMuted)
                            .lineLimit(1)
                    }
                }

                Spacer(minLength: 2)

                if let pct {
                    Text("\(pct)%")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundColor(tint)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(tint.opacity(0.20))
                        .clipShape(Capsule())
                }
            }

            if !snap.taskTitle.isEmpty {
                Text(snap.taskTitle)
                    .font(.caption2.weight(.semibold))
                    .foregroundColor(ImperalWatchTokens.text)
                    .lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let progressVal {
                HStack(spacing: 5) {
                    ProgressView(value: progressVal)
                        .tint(tint)
                        .scaleEffect(y: 0.85)
                    if !snap.stepLabel.isEmpty {
                        Text(snap.stepLabel)
                            .font(.system(size: 9, weight: .semibold, design: .rounded))
                            .foregroundColor(ImperalWatchTokens.textMuted)
                            .lineLimit(1)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(ImperalWatchTokens.surfaceCard)
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .stroke(tint.opacity(0.35), lineWidth: 0.8)
        )
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: - Live Thoughts, Guide & Recent Beats

    private var liveThoughtCard: some View {
        let tint = phaseColor(snap.phase, hasAlert: snap.waitingCount > 0)
        let actionLine = snap.actionLine.trimmingCharacters(in: .whitespacesAndNewlines)
        let guideLine = snap.guideLine.trimmingCharacters(in: .whitespacesAndNewlines)
        let thinkingLine = snap.thinkingLine.trimmingCharacters(in: .whitespacesAndNewlines)
        let beats = Array(snap.displayBeats.suffix(5))

        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 4) {
                Image(systemName: phaseSymbol(snap.phase, hasAlert: snap.waitingCount > 0))
                    .font(.system(size: 9.5, weight: .bold))
                    .foregroundColor(tint)
                Text(phaseTitle(snap.phase))
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(tint)
                Spacer(minLength: 2)
                Text(sourceLabel(snap.source))
                    .font(.system(size: 8.5, weight: .medium))
                    .foregroundColor(ImperalWatchTokens.textMuted)
            }

            if !actionLine.isEmpty {
                HStack(alignment: .top, spacing: 5) {
                    Image(systemName: "bolt.fill")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(tint)
                        .frame(width: 11)
                        .padding(.top, 1.5)
                    Text(actionLine)
                        .font(.caption2.weight(.medium))
                        .foregroundColor(ImperalWatchTokens.text.opacity(0.95))
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if !guideLine.isEmpty {
                HStack(alignment: .top, spacing: 5) {
                    Image(systemName: "safari.fill")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(ImperalWatchTokens.guide)
                        .frame(width: 11)
                        .padding(.top, 1.5)
                    Text(guideLine)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundColor(ImperalWatchTokens.guide)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if !thinkingLine.isEmpty && thinkingLine != actionLine && thinkingLine != guideLine {
                HStack(alignment: .top, spacing: 5) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundColor(ImperalWatchTokens.accent)
                        .frame(width: 11)
                        .padding(.top, 1.5)
                    Text(thinkingLine)
                        .font(.system(size: 10))
                        .foregroundColor(ImperalWatchTokens.textMuted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if !beats.isEmpty {
                Divider()
                    .background(ImperalWatchTokens.borderSubtle.opacity(0.7))
                    .padding(.vertical, 1)

                VStack(alignment: .leading, spacing: 4) {
                    ForEach(beats) { beat in
                        HStack(alignment: .top, spacing: 5) {
                            beatIcon(for: beat)
                                .frame(width: 11, height: 11)
                                .padding(.top, 1.5)
                            Text(beat.text)
                                .font(.system(size: 10))
                                .foregroundColor(
                                    beat.actor == "guide"
                                        ? ImperalWatchTokens.guide
                                        : (beat.actor == "alert"
                                            ? ImperalWatchTokens.warning
                                            : ImperalWatchTokens.text.opacity(0.88))
                                )
                                .fixedSize(horizontal: false, vertical: true)
                                .lineLimit(2)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(ImperalWatchTokens.primary.opacity(0.13))
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .stroke(ImperalWatchTokens.accent.opacity(0.32), lineWidth: 0.8)
        )
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: - Idle State

    private var idleStateCard: some View {
        VStack(spacing: 6) {
            ZStack {
                Circle()
                    .fill(ImperalWatchTokens.primary.opacity(0.18))
                    .frame(width: 40, height: 40)
                Image("WebbeeOrb")
                    .resizable()
                    .scaledToFill()
                    .frame(width: 30, height: 30)
                    .clipShape(Circle())
            }

            Text(isRu ? "Поток мыслей тихий" : "Thought stream idle")
                .font(.caption.weight(.semibold))
                .foregroundColor(ImperalWatchTokens.text)
                .multilineTextAlignment(.center)

            Text(
                isRu
                    ? "Как только Вебби или агент начнут работу, здесь появятся ходы и прогресс."
                    : "When Webbee or an agent runs a task, live thoughts and progress appear here."
            )
            .font(.system(size: 10))
            .foregroundColor(ImperalWatchTokens.textMuted)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)

            Button {
                onOpenVoice()
            } label: {
                Label(isRu ? "Сказать Вебби" : "Talk to Webbee", systemImage: "mic.fill")
                    .font(.caption2.weight(.semibold))
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .tint(ImperalWatchTokens.primary)
            .controlSize(.mini)
        }
        .frame(maxWidth: .infinity)
        .padding(9)
        .background(ImperalWatchTokens.surfaceCard)
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .stroke(ImperalWatchTokens.borderSubtle, lineWidth: 0.75)
        )
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
    }

    // MARK: - Helpers

    @ViewBuilder
    private func beatIcon(for beat: WatchLiveBeat) -> some View {
        if let ok = beat.ok {
            Image(systemName: ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(ok ? ImperalWatchTokens.success : ImperalWatchTokens.danger)
        } else {
            switch beat.actor {
            case "guide":
                Image(systemName: "safari.fill")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.guide)
            case "tool":
                Image(systemName: "wrench.and.screwdriver.fill")
                    .font(.system(size: 8.5, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.info)
            case "alert":
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.warning)
            case "webbee":
                Image(systemName: "sparkles")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.accent)
            default:
                Image(systemName: "cpu")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.info)
            }
        }
    }

    private func effectiveProgress(_ s: WatchLiveSnapshot) -> Double? {
        if s.progress > 0.01 && s.progress <= 1.0 {
            return min(1.0, max(0.0, s.progress))
        }
        switch s.phase.lowercased() {
        case "context": return 0.14
        case "thinking": return 0.30
        case "guide": return 0.48
        case "tools", "working": return 0.62
        case "drafting": return 0.86
        case "speaking": return 0.96
        default: return nil
        }
    }

    private func phaseColor(_ phase: String, hasAlert: Bool) -> Color {
        if hasAlert || phase.lowercased() == "attention" || phase.lowercased() == "agent_wait" {
            return ImperalWatchTokens.warning
        }
        switch phase.lowercased() {
        case "guide": return ImperalWatchTokens.guide
        case "thinking", "context": return ImperalWatchTokens.accent
        case "tools", "working": return ImperalWatchTokens.info
        case "drafting", "speaking": return ImperalWatchTokens.success
        case "listening": return ImperalWatchTokens.dangerFill
        case "error": return ImperalWatchTokens.danger
        default: return ImperalWatchTokens.accent
        }
    }

    private func phaseSymbol(_ phase: String, hasAlert: Bool) -> String {
        if hasAlert || phase.lowercased() == "attention" || phase.lowercased() == "agent_wait" {
            return "exclamationmark.shield.fill"
        }
        switch phase.lowercased() {
        case "guide": return "safari.fill"
        case "thinking", "context": return "sparkles"
        case "tools", "working": return "bolt.fill"
        case "drafting": return "text.bubble.fill"
        case "speaking": return "speaker.wave.2.fill"
        case "listening": return "mic.fill"
        case "error": return "exclamationmark.triangle.fill"
        default: return "sparkles"
        }
    }

    private func phaseTitle(_ phase: String) -> String {
        switch phase.lowercased() {
        case "guide": return "Webbee"
        case "thinking", "context": return isRu ? "Мысли Вебби" : "Webbee Thinking"
        case "tools", "working": return isRu ? "В работе" : "Working"
        case "drafting": return isRu ? "Пишет ответ" : "Drafting"
        case "speaking": return isRu ? "Озвучивает" : "Speaking"
        case "attention", "agent_wait": return isRu ? "Ждёт решения" : "Needs Input"
        case "error": return isRu ? "Ошибка" : "Error"
        default: return isRu ? "Live-поток" : "Live Stream"
        }
    }

    private func sourceLabel(_ source: WatchLiveStreamSource) -> String {
        switch source {
        case .iphone: return "iPhone"
        case .gateway: return "Cloud"
        case .watchVoice: return "Watch"
        case .idle: return ""
        }
    }
}
