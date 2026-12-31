import SwiftUI
import WidgetKit
#if canImport(AppIntents)
import AppIntents
#endif

private enum ImperalHomeTokens {
    // Synced with @imperal/design-tokens v0.12.0 (dark theme sRGB equivalents)
    static let bg = Color(red: 0.055, green: 0.058, blue: 0.068)
    static let surfaceCard = Color(red: 0.088, green: 0.092, blue: 0.106)
    static let surfaceElev = Color(red: 0.132, green: 0.138, blue: 0.158)
    static let borderSubtle = Color(red: 0.215, green: 0.222, blue: 0.255)
    static let text = Color(red: 0.980, green: 0.982, blue: 0.988)
    static let textMuted = Color(red: 0.650, green: 0.665, blue: 0.715)
    static let primary = Color(red: 0.145, green: 0.388, blue: 0.922)
    static let accent = Color(red: 0.376, green: 0.647, blue: 0.980)
    static let info = Color(red: 0.576, green: 0.773, blue: 0.992)
    static let guide = Color(red: 0.655, green: 0.545, blue: 0.980)
    static let success = Color(red: 0.290, green: 0.871, blue: 0.502)
    static let warning = Color(red: 0.980, green: 0.800, blue: 0.082)
    static let danger = Color(red: 0.973, green: 0.443, blue: 0.443)
}

struct WebbeeHomeEntry: TimelineEntry {
    let date: Date
    let snapshot: WebbeeSharedLiveSnapshot
}

struct WebbeeHomeProvider: TimelineProvider {
    func placeholder(in context: Context) -> WebbeeHomeEntry {
        WebbeeHomeEntry(date: Date(), snapshot: Self.previewSnapshot)
    }

    func getSnapshot(in context: Context, completion: @escaping (WebbeeHomeEntry) -> Void) {
        let saved = WebbeeSharedSnapshotStore.load()
        let snap = context.isPreview ? (saved ?? Self.previewSnapshot) : (saved ?? .idle)
        completion(WebbeeHomeEntry(date: Date(), snapshot: snap))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<WebbeeHomeEntry>) -> Void) {
        let now = Date()
        let raw = WebbeeSharedSnapshotStore.load() ?? .idle
        // Treat very old snapshots (> 30 min without updates) as idle so stale tasks never stick forever
        let isStale = raw.active && now.timeIntervalSince(raw.updatedAt) > 1800
        let snap = isStale ? .idle : raw
        let entry = WebbeeHomeEntry(date: now, snapshot: snap)
        let refreshMinutes = snap.active ? 2 : 15
        let nextUpdate = Calendar.current.date(byAdding: .minute, value: refreshMinutes, to: now) ?? now.addingTimeInterval(900)
        completion(Timeline(entries: [entry], policy: .after(nextUpdate)))
    }

    private static var previewSnapshot: WebbeeSharedLiveSnapshot {
        WebbeeSharedLiveSnapshot(
            active: true,
            phase: "guide",
            mode: "agents",
            subtitle: "Syncing Imperal Mobile & Watch",
            taskTitle: "Syncing Imperal Mobile & Watch",
            actionLine: "Running contract & UI verification checks",
            thinkingLine: "Checking WidgetKit App Group snapshot sync",
            guideLine: "All gateway contracts verified - ready for build",
            alertText: "",
            stepLabel: "3/4",
            activeAgentsCount: 2,
            waitingCount: 0,
            progress: 0.75,
            deviceLabel: "MacBook Pro",
            deepLink: "webbee://chat",
            focusedAgentId: "webbee-main",
            agentSlots: [
                WebbeeSharedAgentSlot(
                    id: "webbee-main",
                    kind: "webbee",
                    name: "Webbee",
                    phase: "guide",
                    task: "Syncing Imperal Mobile & Watch",
                    actionLine: "Running contract & UI verification checks",
                    thinkingLine: "Checking WidgetKit App Group snapshot sync",
                    guideLine: "All gateway contracts verified - ready for build",
                    progress: 0.75,
                    stepLabel: "3/4",
                    deviceLabel: "MacBook Pro",
                    deepLink: "webbee://chat",
                    hasAlert: false
                ),
                WebbeeSharedAgentSlot(
                    id: "agent-ios",
                    kind: "agent",
                    name: "iOS Builder",
                    phase: "working",
                    task: "Build iOS + Watch",
                    actionLine: "Compiling SwiftUI targets",
                    progress: 0.50,
                    stepLabel: "2/4",
                    deviceLabel: "MacBook Pro",
                    deepLink: "webbee://agent/agent-ios",
                    hasAlert: false
                ),
            ],
            recentBeats: [
                WebbeeSharedLiveBeat(id: "b1", actor: "webbee", text: "Checking WidgetKit App Group snapshot sync"),
                WebbeeSharedLiveBeat(id: "b2", actor: "guide", text: "All gateway contracts verified - ready for build"),
                WebbeeSharedLiveBeat(id: "b3", actor: "tool", text: "vitest: 205 passed", ok: true),
            ],
            updatedAt: Date()
        )
    }
}

struct WebbeeHomeWidget: Widget {
    let kind: String = WebbeeSharedSnapshotStore.homeWidgetKind

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: WebbeeHomeProvider()) { entry in
            WebbeeHomeWidgetRootView(entry: entry)
        }
        .configurationDisplayName("Webbee Live")
        .description("Live Webbee thoughts, active agent progress, alerts, and one-tap Voice.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

private struct WebbeeHomeWidgetRootView: View {
    @Environment(\.widgetFamily) private var family
    let entry: WebbeeHomeEntry

    var body: some View {
        Group {
            switch family {
            case .systemSmall:
                SmallHomeWidgetView(snap: entry.snapshot)
            case .systemMedium:
                MediumHomeWidgetView(snap: entry.snapshot)
            default:
                LargeHomeWidgetView(snap: entry.snapshot)
            }
        }
        .widgetURL(resolveWidgetDeepLink(entry.snapshot.deepLink))
        .modifier(ImperalWidgetContainerBackground())
    }
}

private struct ImperalWidgetContainerBackground: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 17.0, *) {
            content.containerBackground(for: .widget) {
                LinearGradient(
                    colors: [ImperalHomeTokens.bg, ImperalHomeTokens.surfaceCard],
                    startPoint: .topLeading,
                    endPoint: .bottomTrailing
                )
            }
        } else {
            content
                .padding(12)
                .background(
                    LinearGradient(
                        colors: [ImperalHomeTokens.bg, ImperalHomeTokens.surfaceCard],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        }
    }
}

// MARK: - Small Widget

private struct SmallHomeWidgetView: View {
    let snap: WebbeeSharedLiveSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                WidgetLogoBadge(snap: snap, size: 26)
                VStack(alignment: .leading, spacing: 1) {
                    Text(leadName(snap))
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ImperalHomeTokens.text)
                        .lineLimit(1)
                    Text(statusPillText(snap))
                        .font(.system(size: 9, weight: .bold, design: .rounded))
                        .foregroundStyle(snap.active ? homePhaseColor(snap) : ImperalHomeTokens.textMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }

            if snap.active {
                Text(homeTaskTitle(snap))
                    .font(.system(size: 11.5, weight: .semibold))
                    .foregroundStyle(ImperalHomeTokens.text.opacity(0.95))
                    .lineLimit(2)

                if let prog = homeProgressValue(snap) {
                    ProgressView(value: prog)
                        .tint(homePhaseColor(snap))
                        .scaleEffect(y: 0.8)
                }

                Spacer(minLength: 0)

                let line = primaryStreamLine(snap)
                if !line.text.isEmpty {
                    HStack(alignment: .top, spacing: 4) {
                        Image(systemName: line.symbol)
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(line.color)
                            .padding(.top, 1)
                        Text(line.text)
                            .font(.system(size: 10, weight: .medium))
                            .foregroundStyle(line.textColor)
                            .lineLimit(2)
                    }
                }
            } else {
                Spacer(minLength: 0)
                Text(isRussianLocale ? "Все агенты свободны" : "All agents ready")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(ImperalHomeTokens.text)
                    .lineLimit(2)
                Text(isRussianLocale ? "Нажми, чтобы открыть Webbee" : "Tap to open Webbee")
                    .font(.system(size: 10))
                    .foregroundStyle(ImperalHomeTokens.textMuted)
                    .lineLimit(1)
                Spacer(minLength: 0)
                HStack(spacing: 4) {
                    Image(systemName: "waveform")
                        .font(.system(size: 9, weight: .semibold))
                    Text(isRussianLocale ? "Голос и чат" : "Voice & Chat")
                        .font(.system(size: 9.5, weight: .semibold))
                }
                .foregroundStyle(ImperalHomeTokens.accent)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Medium Widget

private struct MediumHomeWidgetView: View {
    let snap: WebbeeSharedLiveSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            // Header
            HStack(spacing: 8) {
                WidgetLogoBadge(snap: snap, size: 28)
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(leadName(snap))
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(ImperalHomeTokens.text)
                            .lineLimit(1)
                        Text(statusPillText(snap))
                            .font(.system(size: 8.5, weight: .bold, design: .rounded))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .background(homePhaseColor(snap).opacity(0.20))
                            .foregroundStyle(homePhaseColor(snap))
                            .clipShape(Capsule())
                    }
                    Text(snap.active ? homeTaskTitle(snap) : (isRussianLocale ? "Готова к задачам и живому голосу" : "Ready for tasks & live voice"))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(ImperalHomeTokens.textMuted)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if snap.waitingCount > 0 {
                    Label("\(snap.waitingCount)", systemImage: "exclamationmark.shield.fill")
                        .font(.system(size: 10, weight: .bold, design: .rounded))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(ImperalHomeTokens.warning.opacity(0.22))
                        .foregroundStyle(ImperalHomeTokens.warning)
                        .clipShape(Capsule())
                } else if let pct = homeProgressPercent(snap) {
                    Text("\(pct)%")
                        .font(.system(size: 11, weight: .bold, design: .rounded))
                        .foregroundStyle(homePhaseColor(snap))
                        .monospacedDigit()
                }
            }

            if snap.active {
                if let prog = homeProgressValue(snap) {
                    ProgressView(value: prog)
                        .tint(homePhaseColor(snap))
                        .scaleEffect(y: 0.78)
                }

                VStack(alignment: .leading, spacing: 3) {
                    let action = snap.actionLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !action.isEmpty {
                        beatLineRow(symbol: homePhaseSymbol(snap), color: homePhaseColor(snap), text: action, muted: false)
                    }
                    let guide = snap.guideLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    let thinking = snap.thinkingLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !guide.isEmpty {
                        beatLineRow(symbol: "compass.drawing", color: ImperalHomeTokens.guide, text: guide, muted: false, tintText: ImperalHomeTokens.guide)
                    } else if !thinking.isEmpty && thinking != action {
                        beatLineRow(symbol: "sparkles", color: ImperalHomeTokens.accent, text: thinking, muted: true)
                    }
                }

                Spacer(minLength: 0)

                if snap.agentSlots.count > 1 {
                    WidgetAgentSwitcherRow(snap: snap, maxItems: 3)
                } else {
                    WidgetQuickActionBar(snap: snap)
                }
            } else {
                Spacer(minLength: 0)
                WidgetIdleActionGrid()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Large Widget

private struct LargeHomeWidgetView: View {
    let snap: WebbeeSharedLiveSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Header
            HStack(spacing: 10) {
                WidgetLogoBadge(snap: snap, size: 34)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(leadName(snap))
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(ImperalHomeTokens.text)
                            .lineLimit(1)
                        Text(statusPillText(snap))
                            .font(.system(size: 9, weight: .bold, design: .rounded))
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(homePhaseColor(snap).opacity(0.22))
                            .foregroundStyle(homePhaseColor(snap))
                            .clipShape(Capsule())
                        if !snap.stepLabel.isEmpty {
                            Text(snap.stepLabel)
                                .font(.system(size: 10, weight: .medium, design: .rounded))
                                .foregroundStyle(ImperalHomeTokens.textMuted)
                        }
                    }
                    Text(snap.active ? homeTaskTitle(snap) : (isRussianLocale ? "Webbee AI - Live-поток мыслей" : "Webbee AI - Live Thought Stream"))
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(ImperalHomeTokens.text.opacity(0.92))
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                if let pct = homeProgressPercent(snap) {
                    Text("\(pct)%")
                        .font(.system(size: 12, weight: .bold, design: .rounded))
                        .foregroundStyle(homePhaseColor(snap))
                        .monospacedDigit()
                }
            }

            if snap.active {
                if let prog = homeProgressValue(snap) {
                    ProgressView(value: prog)
                        .tint(homePhaseColor(snap))
                }

                let alertMsg = snap.alertText.trimmingCharacters(in: .whitespacesAndNewlines)
                if !alertMsg.isEmpty {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(ImperalHomeTokens.warning)
                        Text(alertMsg)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(ImperalHomeTokens.warning)
                            .lineLimit(2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .background(ImperalHomeTokens.warning.opacity(0.16))
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                }

                if snap.agentSlots.count > 1 {
                    WidgetAgentSwitcherRow(snap: snap, maxItems: 4)
                }

                // Live Thought Stream card
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(isRussianLocale ? "Поток мыслей" : "Thought Stream")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(ImperalHomeTokens.textMuted)
                            .textCase(.uppercase)
                        Spacer()
                        if !snap.deviceLabel.isEmpty {
                            Text(snap.deviceLabel)
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(ImperalHomeTokens.textMuted)
                                .lineLimit(1)
                        }
                    }

                    let action = snap.actionLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !action.isEmpty {
                        beatLineRow(symbol: homePhaseSymbol(snap), color: homePhaseColor(snap), text: action, muted: false)
                    }
                    let guide = snap.guideLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !guide.isEmpty {
                        beatLineRow(symbol: "compass.drawing", color: ImperalHomeTokens.guide, text: guide, muted: false, tintText: ImperalHomeTokens.guide)
                    }
                    let thinking = snap.thinkingLine.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !thinking.isEmpty && thinking != action {
                        beatLineRow(symbol: "sparkles", color: ImperalHomeTokens.accent, text: thinking, muted: true)
                    }

                    let beats = displayBeats(snap)
                    if !beats.isEmpty {
                        Divider().overlay(ImperalHomeTokens.borderSubtle.opacity(0.6))
                        ForEach(beats.prefix(4)) { beat in
                            let style = beatVisualStyle(beat)
                            beatLineRow(symbol: style.symbol, color: style.color, text: beat.text, muted: beat.actor != "guide" && beat.actor != "alert", tintText: beat.actor == "guide" ? ImperalHomeTokens.guide : nil)
                        }
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(ImperalHomeTokens.surfaceElev.opacity(0.72))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(ImperalHomeTokens.borderSubtle.opacity(0.75), lineWidth: 0.8)
                )
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                Spacer(minLength: 0)
                WidgetQuickActionBar(snap: snap)
            } else {
                Spacer(minLength: 4)
                VStack(alignment: .leading, spacing: 6) {
                    Text(isRussianLocale ? "Нет активных задач прямо сейчас" : "No active tasks right now")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(ImperalHomeTokens.text)
                    Text(
                        isRussianLocale
                            ? "Когда Вебби или агенты запустят работу, здесь появится живой поток мыслей, статус, прогресс и быстрые решения."
                            : "When Webbee or your agents start working, their live thought stream, updates, progress and approvals will appear right here."
                    )
                    .font(.system(size: 11.5))
                    .foregroundStyle(ImperalHomeTokens.textMuted)
                    .lineLimit(3)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(ImperalHomeTokens.surfaceElev.opacity(0.65))
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))

                Spacer(minLength: 4)
                WidgetIdleActionGrid()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

// MARK: - Reusable Subviews

private struct WidgetLogoBadge: View {
    let snap: WebbeeSharedLiveSnapshot
    let size: CGFloat

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            Image("WebbeeLogo")
                .resizable()
                .scaledToFill()
                .frame(width: size, height: size)
                .clipShape(Circle())
                .overlay(
                    Circle().strokeBorder(
                        (snap.active ? homePhaseColor(snap) : ImperalHomeTokens.borderSubtle).opacity(0.85),
                        lineWidth: 1.4
                    )
                )
            if snap.waitingCount > 0 {
                Circle()
                    .fill(ImperalHomeTokens.warning)
                    .frame(width: max(7, size * 0.30), height: max(7, size * 0.30))
                    .overlay(Circle().stroke(ImperalHomeTokens.bg, lineWidth: 1.2))
            }
        }
    }
}

private struct WidgetAgentSwitcherRow: View {
    let snap: WebbeeSharedLiveSnapshot
    let maxItems: Int

    var body: some View {
        HStack(spacing: 5) {
            ForEach(snap.agentSlots.prefix(maxItems)) { slot in
                let isSelected = slot.id == snap.focusedAgentId || (snap.focusedAgentId.isEmpty && slot.id == snap.agentSlots.first?.id)
                let tint = slotTintColor(slot)
                #if canImport(AppIntents)
                if #available(iOS 17.0, *) {
                    Button(intent: SelectLiveAgentIntent(agentId: slot.id)) {
                        pill(slot: slot, selected: isSelected, tint: tint)
                    }
                    .buttonStyle(.plain)
                } else {
                    Link(destination: resolveWidgetDeepLink(slot.deepLink)) {
                        pill(slot: slot, selected: isSelected, tint: tint)
                    }
                }
                #else
                Link(destination: resolveWidgetDeepLink(slot.deepLink)) {
                    pill(slot: slot, selected: isSelected, tint: tint)
                }
                #endif
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func pill(slot: WebbeeSharedAgentSlot, selected: Bool, tint: Color) -> some View {
        HStack(spacing: 3) {
            Circle().fill(tint).frame(width: 5, height: 5)
            Text(slot.name)
                .font(.system(size: 9.5, weight: selected ? .bold : .medium))
                .lineLimit(1)
            if slot.hasAlert {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.system(size: 8))
                    .foregroundStyle(ImperalHomeTokens.warning)
            }
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(selected ? tint.opacity(0.22) : ImperalHomeTokens.surfaceElev)
        .foregroundStyle(selected ? ImperalHomeTokens.text : ImperalHomeTokens.textMuted)
        .overlay(
            Capsule().strokeBorder(selected ? tint.opacity(0.75) : ImperalHomeTokens.borderSubtle, lineWidth: 0.8)
        )
        .clipShape(Capsule())
    }
}

private struct WidgetQuickActionBar: View {
    let snap: WebbeeSharedLiveSnapshot

    var body: some View {
        HStack(spacing: 6) {
            if snap.waitingCount > 0 {
                Link(destination: URL(string: "webbee://security")!) {
                    actionChip(
                        symbol: "checkmark.shield.fill",
                        label: isRussianLocale ? "Решить (\(snap.waitingCount))" : "Review (\(snap.waitingCount))",
                        tint: ImperalHomeTokens.warning,
                        bg: ImperalHomeTokens.warning.opacity(0.20)
                    )
                }
            }

            Link(destination: resolveWidgetDeepLink(snap.deepLink)) {
                actionChip(
                    symbol: snap.mode == "agents" ? "cpu" : "bubble.left.and.bubble.right.fill",
                    label: snap.mode == "agents"
                        ? (isRussianLocale ? "Агент" : "Open Agent")
                        : (isRussianLocale ? "Открыть" : "Open"),
                    tint: homePhaseColor(snap),
                    bg: homePhaseColor(snap).opacity(0.18)
                )
            }

            Spacer(minLength: 2)

            Link(destination: URL(string: "webbee://voice")!) {
                actionChip(
                    symbol: "waveform",
                    label: isRussianLocale ? "Голос" : "Voice",
                    tint: ImperalHomeTokens.text,
                    bg: ImperalHomeTokens.surfaceElev
                )
            }
        }
    }

    private func actionChip(symbol: String, label: String, tint: Color, bg: Color) -> some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 10, weight: .semibold))
            Text(label).font(.system(size: 10.5, weight: .semibold)).lineLimit(1)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(bg)
        .foregroundStyle(tint)
        .clipShape(Capsule())
    }
}

private struct WidgetIdleActionGrid: View {
    var body: some View {
        HStack(spacing: 6) {
            idleLink(url: "webbee://voice", symbol: "waveform", label: isRussianLocale ? "Голос" : "Voice", tint: ImperalHomeTokens.accent)
            idleLink(url: "webbee://chat", symbol: "bubble.left.and.bubble.right.fill", label: isRussianLocale ? "Чат" : "Chat", tint: ImperalHomeTokens.info)
            idleLink(url: "webbee://security", symbol: "checkmark.shield.fill", label: isRussianLocale ? "Защита" : "Verify", tint: ImperalHomeTokens.success)
        }
    }

    private func idleLink(url: String, symbol: String, label: String, tint: Color) -> some View {
        Link(destination: URL(string: url)!) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 10, weight: .semibold))
                Text(label).font(.system(size: 10.5, weight: .semibold)).lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 7)
            .background(ImperalHomeTokens.surfaceElev)
            .foregroundStyle(tint)
            .overlay(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                    .strokeBorder(ImperalHomeTokens.borderSubtle.opacity(0.8), lineWidth: 0.8)
            )
            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
        }
    }
}

// MARK: - Helpers

private var isRussianLocale: Bool {
    Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true
}

@ViewBuilder
private func beatLineRow(symbol: String, color: Color, text: String, muted: Bool, tintText: Color? = nil) -> some View {
    HStack(alignment: .top, spacing: 5) {
        Image(systemName: symbol)
            .font(.system(size: 9.5, weight: .semibold))
            .foregroundStyle(color)
            .frame(width: 12, alignment: .center)
            .padding(.top, 1.5)
        Text(text)
            .font(.system(size: 11, weight: muted ? .regular : .medium))
            .foregroundStyle(tintText ?? (muted ? ImperalHomeTokens.textMuted : ImperalHomeTokens.text.opacity(0.94)))
            .lineLimit(2)
    }
}

private func resolveWidgetDeepLink(_ raw: String) -> URL {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if let url = URL(string: trimmed), url.scheme == "webbee" {
        return url
    }
    return URL(string: "webbee://chat")!
}

private func leadName(_ snap: WebbeeSharedLiveSnapshot) -> String {
    if let slot = snap.agentSlots.first(where: { $0.id == snap.focusedAgentId }) ?? snap.agentSlots.first {
        return slot.name
    }
    return "Webbee"
}

private func statusPillText(_ snap: WebbeeSharedLiveSnapshot) -> String {
    if !snap.active { return isRussianLocale ? "ГОТОВА" : "READY" }
    if snap.waitingCount > 0 { return isRussianLocale ? "ЖДЁТ" : "WAIT" }
    switch snap.phase.lowercased() {
    case "guide": return isRussianLocale ? "ГИД" : "GUIDE"
    case "thinking", "context": return isRussianLocale ? "МЫСЛИ" : "THINK"
    case "speaking": return isRussianLocale ? "ГОЛОС" : "VOICE"
    case "error": return isRussianLocale ? "ОШИБКА" : "ERROR"
    default: return snap.activeAgentsCount > 1 ? "\(snap.activeAgentsCount) LIVE" : "LIVE"
    }
}

private func homeTaskTitle(_ snap: WebbeeSharedLiveSnapshot) -> String {
    let t = snap.taskTitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !t.isEmpty { return t }
    let s = snap.subtitle.trimmingCharacters(in: .whitespacesAndNewlines)
    if !s.isEmpty { return s }
    return isRussianLocale ? "Выполняет задачу..." : "Working on task..."
}

private func homeProgressValue(_ snap: WebbeeSharedLiveSnapshot) -> Double? {
    if snap.progress > 0.01 && snap.progress <= 1.0 {
        return min(1.0, max(0.0, snap.progress))
    }
    switch snap.phase.lowercased() {
    case "context": return 0.14
    case "thinking": return 0.30
    case "guide": return 0.48
    case "tools", "working": return 0.62
    case "drafting": return 0.86
    case "speaking": return 0.96
    default: return nil
    }
}

private func homeProgressPercent(_ snap: WebbeeSharedLiveSnapshot) -> Int? {
    guard snap.active, let v = homeProgressValue(snap) else { return nil }
    return max(1, min(100, Int(round(v * 100))))
}

private func homePhaseColor(_ snap: WebbeeSharedLiveSnapshot) -> Color {
    if !snap.active { return ImperalHomeTokens.accent }
    if snap.waitingCount > 0 || snap.phase.lowercased() == "attention" || snap.phase.lowercased() == "agent_wait" {
        return ImperalHomeTokens.warning
    }
    switch snap.phase.lowercased() {
    case "guide": return ImperalHomeTokens.guide
    case "thinking", "context": return ImperalHomeTokens.accent
    case "tools", "working": return ImperalHomeTokens.info
    case "drafting", "speaking": return ImperalHomeTokens.success
    case "error": return ImperalHomeTokens.danger
    default: return ImperalHomeTokens.accent
    }
}

private func slotTintColor(_ slot: WebbeeSharedAgentSlot) -> Color {
    if slot.hasAlert || slot.phase.lowercased() == "attention" { return ImperalHomeTokens.warning }
    switch slot.phase.lowercased() {
    case "guide": return ImperalHomeTokens.guide
    case "thinking", "context": return ImperalHomeTokens.accent
    case "tools", "working": return ImperalHomeTokens.info
    case "drafting", "speaking": return ImperalHomeTokens.success
    case "error": return ImperalHomeTokens.danger
    default: return ImperalHomeTokens.accent
    }
}

private func homePhaseSymbol(_ snap: WebbeeSharedLiveSnapshot) -> String {
    if snap.waitingCount > 0 || snap.phase.lowercased() == "attention" || snap.phase.lowercased() == "agent_wait" {
        return "exclamationmark.shield.fill"
    }
    switch snap.phase.lowercased() {
    case "guide": return "compass.drawing"
    case "thinking", "context": return "sparkles"
    case "tools", "working": return "bolt.fill"
    case "drafting": return "text.bubble.fill"
    case "speaking": return "speaker.wave.2.fill"
    case "error": return "exclamationmark.triangle.fill"
    default: return "sparkles"
    }
}

private func primaryStreamLine(_ snap: WebbeeSharedLiveSnapshot) -> (symbol: String, color: Color, text: String, textColor: Color) {
    let alert = snap.alertText.trimmingCharacters(in: .whitespacesAndNewlines)
    if !alert.isEmpty {
        return ("exclamationmark.triangle.fill", ImperalHomeTokens.warning, alert, ImperalHomeTokens.warning)
    }
    let guide = snap.guideLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if !guide.isEmpty {
        return ("compass.drawing", ImperalHomeTokens.guide, guide, ImperalHomeTokens.guide)
    }
    let action = snap.actionLine.trimmingCharacters(in: .whitespacesAndNewlines)
    if !action.isEmpty {
        return (homePhaseSymbol(snap), homePhaseColor(snap), action, ImperalHomeTokens.text.opacity(0.92))
    }
    let thinking = snap.thinkingLine.trimmingCharacters(in: .whitespacesAndNewlines)
    return ("sparkles", ImperalHomeTokens.accent, thinking, ImperalHomeTokens.textMuted)
}

private func displayBeats(_ snap: WebbeeSharedLiveSnapshot) -> [WebbeeSharedLiveBeat] {
    if let slot = snap.agentSlots.first(where: { $0.id == snap.focusedAgentId }) ?? snap.agentSlots.first,
       !slot.recentBeats.isEmpty {
        return slot.recentBeats
    }
    return snap.recentBeats
}

private func beatVisualStyle(_ beat: WebbeeSharedLiveBeat) -> (symbol: String, color: Color) {
    switch beat.actor.lowercased() {
    case "guide":
        return ("compass.drawing", ImperalHomeTokens.guide)
    case "webbee":
        return ("sparkles", ImperalHomeTokens.accent)
    case "tool":
        if beat.ok == false { return ("xmark.circle.fill", ImperalHomeTokens.danger) }
        if beat.ok == true { return ("checkmark.circle.fill", ImperalHomeTokens.success) }
        return ("wrench.and.screwdriver.fill", ImperalHomeTokens.info)
    case "alert":
        return ("exclamationmark.triangle.fill", ImperalHomeTokens.warning)
    default:
        return ("bolt.fill", ImperalHomeTokens.info)
    }
}
