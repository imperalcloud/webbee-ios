import Combine
import Foundation
import WatchConnectivity
import WatchKit

struct WatchLiveBeat: Identifiable, Equatable, Hashable {
    let id: String
    let actor: String   // "webbee" | "guide" | "tool" | "agent" | "alert"
    let text: String
    let ok: Bool?

    static func from(dictionary obj: [String: Any], index: Int) -> WatchLiveBeat? {
        let text = (obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        let rawId = (obj["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let actor = (obj["actor"] as? String ?? "agent").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return WatchLiveBeat(
            id: rawId.isEmpty ? "wb_\(index)" : rawId,
            actor: actor.isEmpty ? "agent" : actor,
            text: text,
            ok: obj["ok"] as? Bool
        )
    }
}

struct WatchLiveAgentSlot: Identifiable, Equatable, Hashable {
    let id: String
    let kind: String    // "webbee" | "agent"
    let name: String
    let phase: String
    let task: String
    let actionLine: String
    let thinkingLine: String
    let guideLine: String
    let progress: Double
    let stepLabel: String
    let deviceLabel: String
    let hasAlert: Bool
    let recentBeats: [WatchLiveBeat]

    static func from(dictionary obj: [String: Any]) -> WatchLiveAgentSlot? {
        let id = (obj["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let name = (obj["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !name.isEmpty else { return nil }
        let kind = (obj["kind"] as? String ?? "agent").trimmingCharacters(in: .whitespacesAndNewlines)
        let phase = (obj["phase"] as? String ?? "working").trimmingCharacters(in: .whitespacesAndNewlines)
        let task = (obj["task"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let actionLine = (obj["action_line"] as? String ?? obj["actionLine"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let thinkingLine = (obj["thinking_line"] as? String ?? obj["thinkingLine"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let guideLine = (obj["guide_line"] as? String ?? obj["guideLine"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var progress: Double = 0
        if let p = obj["progress"] as? Double, p.isFinite {
            progress = max(0, min(1, p > 1.0 ? p / 100.0 : p))
        } else if let p = obj["progress"] as? Int {
            progress = max(0, min(1, Double(p) / 100.0))
        }
        let stepLabel = (obj["step_label"] as? String ?? obj["stepLabel"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let deviceLabel = (obj["device_label"] as? String ?? obj["deviceLabel"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let hasAlert = (obj["has_alert"] as? Bool) ?? (obj["hasAlert"] as? Bool) ?? false
        let rawBeats = (obj["recent_beats"] as? [[String: Any]]) ?? (obj["recentBeats"] as? [[String: Any]]) ?? []
        let beats = rawBeats.enumerated().compactMap { WatchLiveBeat.from(dictionary: $0.element, index: $0.offset) }
        return WatchLiveAgentSlot(
            id: id,
            kind: kind.isEmpty ? "agent" : kind,
            name: name,
            phase: phase.isEmpty ? "working" : phase,
            task: task,
            actionLine: actionLine,
            thinkingLine: thinkingLine,
            guideLine: guideLine,
            progress: progress,
            stepLabel: stepLabel,
            deviceLabel: deviceLabel,
            hasAlert: hasAlert,
            recentBeats: beats
        )
    }
}

enum WatchLiveStreamSource: String, Equatable {
    case idle
    case iphone
    case gateway
    case watchVoice
}

struct WatchLiveSnapshot: Equatable {
    var active: Bool
    var phase: String
    var mode: String
    var taskTitle: String
    var actionLine: String
    var thinkingLine: String
    var guideLine: String
    var alertText: String
    var stepLabel: String
    var activeAgentsCount: Int
    var waitingCount: Int
    var progress: Double
    var deviceLabel: String
    var focusedAgentId: String
    var agentSlots: [WatchLiveAgentSlot]
    var recentBeats: [WatchLiveBeat]
    var updatedAt: Date
    var source: WatchLiveStreamSource

    static let idle = WatchLiveSnapshot(
        active: false,
        phase: "idle",
        mode: "chat",
        taskTitle: "",
        actionLine: "",
        thinkingLine: "",
        guideLine: "",
        alertText: "",
        stepLabel: "",
        activeAgentsCount: 0,
        waitingCount: 0,
        progress: 0,
        deviceLabel: "Webbee",
        focusedAgentId: "",
        agentSlots: [],
        recentBeats: [],
        updatedAt: Date(),
        source: .idle
    )

    var focusedSlot: WatchLiveAgentSlot? {
        agentSlots.first(where: { $0.id == focusedAgentId }) ?? agentSlots.first
    }

    var leadName: String {
        focusedSlot?.name ?? (deviceLabel.isEmpty ? "Webbee" : deviceLabel)
    }

    var displayBeats: [WatchLiveBeat] {
        if let slot = focusedSlot, !slot.recentBeats.isEmpty {
            return slot.recentBeats
        }
        return recentBeats
    }

    func focusing(slotId: String) -> WatchLiveSnapshot {
        guard let target = agentSlots.first(where: { $0.id == slotId }) else { return self }
        var next = self
        next.focusedAgentId = target.id
        next.mode = (waitingCount > 0 && target.hasAlert)
            ? "approval"
            : (target.kind == "webbee" ? "chat" : "agents")
        switch target.phase.lowercased() {
        case "attention", "wait", "agent_wait":
            next.phase = "attention"
        case "error", "fail":
            next.phase = "error"
        case "guide":
            next.phase = "guide"
        case "thinking", "context":
            next.phase = "thinking"
        case "speaking":
            next.phase = "speaking"
        default:
            next.phase = "working"
        }
        next.taskTitle = target.task.isEmpty ? target.name : target.task
        next.actionLine = target.actionLine
        next.thinkingLine = target.thinkingLine
        next.guideLine = target.guideLine
        next.progress = target.progress
        next.stepLabel = target.stepLabel
        next.deviceLabel = target.deviceLabel.isEmpty ? target.name : target.deviceLabel
        if !target.recentBeats.isEmpty {
            next.recentBeats = target.recentBeats
        }
        return next
    }

    static func from(phoneDictionary obj: [String: Any]) -> WatchLiveSnapshot {
        let active = (obj["active"] as? Bool) ?? false
        let phase = (obj["phase"] as? String ?? "idle").trimmingCharacters(in: .whitespacesAndNewlines)
        let mode = (obj["mode"] as? String ?? "chat").trimmingCharacters(in: .whitespacesAndNewlines)
        let subtitle = (obj["subtitle"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawTask = (obj["task_title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let taskTitle = rawTask.isEmpty ? subtitle : rawTask
        let actionLine = (obj["action_line"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let thinkingLine = (obj["thinking_line"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let guideLine = (obj["guide_line"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let alertText = (obj["alert_text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let stepLabel = (obj["step_label"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let activeCount = (obj["active_agents_count"] as? Int) ?? Int(obj["active_agents_count"] as? Double ?? 0)
        let waitingCount = (obj["waiting_count"] as? Int) ?? Int(obj["waiting_count"] as? Double ?? 0)
        var progress: Double = 0
        if let p = obj["progress"] as? Double, p.isFinite {
            progress = max(0, min(1, p > 1.0 ? p / 100.0 : p))
        } else if let p = obj["progress"] as? Int {
            progress = max(0, min(1, Double(p) / 100.0))
        }
        let deviceLabel = (obj["device_label"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let focusedId = (obj["focused_agent_id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawSlots = (obj["agent_slots"] as? [[String: Any]]) ?? []
        let slots = rawSlots.compactMap { WatchLiveAgentSlot.from(dictionary: $0) }
        let rawBeats = (obj["recent_beats"] as? [[String: Any]]) ?? []
        let beats = rawBeats.enumerated().compactMap { WatchLiveBeat.from(dictionary: $0.element, index: $0.offset) }
        let ts = (obj["updated_at"] as? TimeInterval) ?? Date().timeIntervalSince1970
        let hasContent = active || waitingCount > 0 || !slots.isEmpty || phase.lowercased() != "idle"

        return WatchLiveSnapshot(
            active: hasContent,
            phase: hasContent ? (phase.isEmpty ? "working" : phase) : "idle",
            mode: mode.isEmpty ? "chat" : mode,
            taskTitle: taskTitle,
            actionLine: actionLine,
            thinkingLine: thinkingLine,
            guideLine: guideLine,
            alertText: alertText,
            stepLabel: stepLabel,
            activeAgentsCount: max(0, activeCount),
            waitingCount: max(0, waitingCount),
            progress: progress,
            deviceLabel: deviceLabel.isEmpty ? "Webbee" : deviceLabel,
            focusedAgentId: focusedId,
            agentSlots: slots,
            recentBeats: beats,
            updatedAt: Date(timeIntervalSince1970: ts),
            source: hasContent ? .iphone : .idle
        )
    }
}

/// Real-time Live Thought Stream store for Apple Watch:
/// 1. Receives instant non-secret live stream pushes from paired iPhone over WatchConnectivity (zero tokens).
/// 2. Falls back to direct Imperal Gateway polling (`GET /v1/agents/live-sessions` + `GET /v1/confirmations/active`)
///    using Watch's own PoP-signed session when iPhone is unreachable or inactive.
/// 3. Mirrors local Watch Live Voice Guide/steps when Watch itself is actively running a turn.
@MainActor
final class WatchLiveStreamStore: ObservableObject {
    @Published var snapshot: WatchLiveSnapshot = .idle
    @Published var isRefreshing: Bool = false
    @Published var lastSyncAt: Date? = nil
    @Published var lastError: String? = nil

    private let gateway = WatchGatewayClient()
    private var pollTask: Task<Void, Never>?
    private var lastPhonePushAt: Date?
    private var userPinnedSlotId: String?

    func applyPhonePayload(_ dict: [String: Any]) {
        var parsed = WatchLiveSnapshot.from(phoneDictionary: dict)
        if let pinned = userPinnedSlotId,
           parsed.agentSlots.contains(where: { $0.id == pinned }) {
            parsed = parsed.focusing(slotId: pinned)
        } else if !parsed.focusedAgentId.isEmpty {
            userPinnedSlotId = nil
        }
        snapshot = parsed
        lastPhonePushAt = Date()
        lastSyncAt = Date()
        lastError = nil
    }

    func applyLocalVoiceFallbackIfIdle(voice: WatchVoiceSession, isRu: Bool) {
        let isVoiceBusy = voice.phase == .thinking || voice.phase == .transcribing || voice.phase == .speaking
        guard isVoiceBusy else {
            if snapshot.source == .watchVoice {
                snapshot = .idle
            }
            return
        }
        // Prefer richer iPhone stream if it pushed within last 12 seconds and is active
        if snapshot.source == .iphone,
           snapshot.active,
           let lastPush = lastPhonePushAt,
           Date().timeIntervalSince(lastPush) < 12 {
            return
        }

        let phaseStr: String = {
            switch voice.phase {
            case .speaking: return "speaking"
            case .transcribing: return "thinking"
            case .thinking: return !voice.currentGuideText.isEmpty ? "guide" : "thinking"
            default: return "working"
            }
        }()

        let beats: [WatchLiveBeat] = voice.activityItems.suffix(5).map { item in
            let actor: String = {
                switch item.kind {
                case .guide: return "guide"
                case .thinking: return "webbee"
                case .tool: return "tool"
                case .step: return "agent"
                }
            }()
            let text = [item.label, item.detail].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " - ")
            return WatchLiveBeat(id: item.id, actor: actor, text: text, ok: item.ok)
        }

        let progressVal: Double = {
            switch voice.phase {
            case .transcribing: return 0.25
            case .thinking: return min(0.84, 0.32 + Double(beats.count) * 0.12)
            case .speaking: return 0.96
            default: return 0.5
            }
        }()

        let action = beats.last?.text ?? (voice.livePhaseLabel.isEmpty ? (isRu ? "Думаю..." : "Thinking...") : voice.livePhaseLabel)
        let task = voice.lastUserText.isEmpty ? (isRu ? "Голосовой запрос Webbee" : "Webbee Voice Turn") : voice.lastUserText
        let slot = WatchLiveAgentSlot(
            id: "watch-voice",
            kind: "webbee",
            name: "Webbee",
            phase: phaseStr,
            task: task,
            actionLine: action,
            thinkingLine: voice.livePhaseLabel,
            guideLine: voice.currentGuideText,
            progress: progressVal,
            stepLabel: beats.isEmpty ? "" : "\(beats.count)",
            deviceLabel: "Apple Watch",
            hasAlert: false,
            recentBeats: beats
        )

        snapshot = WatchLiveSnapshot(
            active: true,
            phase: phaseStr,
            mode: "live",
            taskTitle: task,
            actionLine: action,
            thinkingLine: voice.livePhaseLabel,
            guideLine: voice.currentGuideText,
            alertText: "",
            stepLabel: slot.stepLabel,
            activeAgentsCount: 1,
            waitingCount: 0,
            progress: progressVal,
            deviceLabel: "Apple Watch",
            focusedAgentId: slot.id,
            agentSlots: [slot],
            recentBeats: beats,
            updatedAt: Date(),
            source: .watchVoice
        )
        lastSyncAt = Date()
    }

    func selectSlot(_ slotId: String) {
        guard snapshot.agentSlots.contains(where: { $0.id == slotId }) else { return }
        userPinnedSlotId = slotId
        snapshot = snapshot.focusing(slotId: slotId)
        WKInterfaceDevice.current().play(.click)

        if WCSession.isSupported() {
            let session = WCSession.default
            if session.activationState == .activated, session.isReachable {
                session.sendMessage(
                    ["action": "selectLiveAgent", "agent_id": slotId],
                    replyHandler: { [weak self] reply in
                        if let stream = reply["live_stream"] as? [String: Any] {
                            Task { @MainActor [weak self] in
                                self?.applyPhonePayload(stream)
                            }
                        }
                    },
                    errorHandler: nil
                )
            }
        }
    }

    func requestFromPhone() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }
        if let cached = session.receivedApplicationContext["live_stream"] as? [String: Any] {
            applyPhonePayload(cached)
        }
        guard session.isReachable else { return }
        session.sendMessage(
            ["action": "requestLiveStream"],
            replyHandler: { [weak self] reply in
                if let stream = reply["live_stream"] as? [String: Any] {
                    Task { @MainActor [weak self] in
                        self?.applyPhonePayload(stream)
                    }
                }
            },
            errorHandler: nil
        )
    }

    func startPolling(authStore: WatchAuthStore, isRu: Bool) {
        stopPolling()
        requestFromPhone()
        pollTask = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled {
                let phoneFresh = self.lastPhonePushAt.map { Date().timeIntervalSince($0) < 10 } ?? false
                if !phoneFresh {
                    self.requestFromPhone()
                    await self.refreshFromGateway(authStore: authStore, isRu: isRu, silent: true)
                }
                try? await Task.sleep(nanoseconds: 8_000_000_000)
            }
        }
    }

    func stopPolling() {
        pollTask?.cancel()
        pollTask = nil
    }

    func refreshNow(authStore: WatchAuthStore, isRu: Bool) async {
        requestFromPhone()
        await refreshFromGateway(authStore: authStore, isRu: isRu, silent: false)
    }

    func refreshFromGateway(authStore: WatchAuthStore, isRu: Bool, silent: Bool) async {
        guard authStore.isAuthenticated else { return }
        guard let token = await authStore.ensureFreshAccessToken(force: false), !token.isEmpty else { return }
        if !silent {
            isRefreshing = true
        }
        defer {
            if !silent {
                isRefreshing = false
            }
        }

        let base = authStore.gatewayUrl
        let refreshCb: () async -> String? = { [weak authStore] in
            await authStore?.ensureFreshAccessToken(force: true)
        }

        do {
            async let agentsTask = gateway.fetchLiveAgentSessions(
                gatewayUrl: base,
                token: token,
                onRefreshToken: refreshCb
            )
            async let gatesTask = gateway.fetchActiveConfirmations(
                gatewayUrl: base,
                token: token,
                onRefreshToken: refreshCb
            )

            let agents = (try? await agentsTask) ?? []
            let gates = (try? await gatesTask) ?? []

            // If iPhone just pushed a live update while our request was in flight, keep the richer iPhone stream
            if snapshot.source == .iphone,
               snapshot.active,
               let pushAt = lastPhonePushAt,
               Date().timeIntervalSince(pushAt) < 8 {
                return
            }

            let activeAgents = agents.filter { $0.isWorking || $0.isWaiting || $0.isFailed }
            let pendingGates = gates.filter { $0.isPending }

            if activeAgents.isEmpty && pendingGates.isEmpty {
                if snapshot.source != .watchVoice {
                    snapshot = .idle
                }
                lastSyncAt = Date()
                lastError = nil
                return
            }

            let slots: [WatchLiveAgentSlot] = activeAgents.prefix(6).map { ag in
                let phaseStr: String = ag.isWaiting
                    ? "attention"
                    : (ag.isFailed ? "error" : "working")
                let action = !ag.currentAction.isEmpty
                    ? ag.currentAction
                    : (ag.isWaiting
                        ? (ag.waitingQuestion.isEmpty ? (isRu ? "Ждёт вашего решения" : "Waiting for your decision") : ag.waitingQuestion)
                        : (isRu ? "Выполняет задачу" : "Working on task"))
                let taskText = !ag.task.isEmpty ? ag.task : ag.name
                var beats: [WatchLiveBeat] = []
                if !ag.thinkingLine.isEmpty {
                    beats.append(WatchLiveBeat(id: "\(ag.id)_th", actor: "webbee", text: ag.thinkingLine, ok: nil))
                }
                if !action.isEmpty {
                    beats.append(WatchLiveBeat(id: "\(ag.id)_act", actor: ag.isWaiting ? "alert" : "agent", text: action, ok: nil))
                }
                return WatchLiveAgentSlot(
                    id: ag.id,
                    kind: "agent",
                    name: ag.name,
                    phase: phaseStr,
                    task: taskText,
                    actionLine: action,
                    thinkingLine: ag.thinkingLine,
                    guideLine: ag.guideLine,
                    progress: ag.progress,
                    stepLabel: ag.stepLabel,
                    deviceLabel: ag.deviceLabel.isEmpty ? ag.surface : ag.deviceLabel,
                    hasAlert: ag.isWaiting || ag.isFailed,
                    recentBeats: beats
                )
            }

            let topGate = pendingGates.first
            let alertText: String = {
                if let g = topGate {
                    return g.summary.isEmpty ? g.action : "\(g.action) - \(g.summary)"
                }
                if let waitingAg = activeAgents.first(where: { $0.isWaiting }) {
                    return waitingAg.waitingQuestion.isEmpty
                        ? "\(waitingAg.name) - \(isRu ? "ждёт ответа" : "waiting for reply")"
                        : "\(waitingAg.name) - \(waitingAg.waitingQuestion)"
                }
                return ""
            }()

            let waitingTotal = pendingGates.count + activeAgents.filter { $0.isWaiting }.count
            let defaultSlot = slots.first(where: { $0.id == userPinnedSlotId })
                ?? slots.first(where: { $0.hasAlert })
                ?? slots.first

            if let focus = defaultSlot {
                snapshot = WatchLiveSnapshot(
                    active: true,
                    phase: focus.phase,
                    mode: (waitingTotal > 0 && focus.hasAlert) ? "approval" : "agents",
                    taskTitle: focus.task,
                    actionLine: focus.actionLine,
                    thinkingLine: focus.thinkingLine,
                    guideLine: focus.guideLine,
                    alertText: alertText,
                    stepLabel: focus.stepLabel,
                    activeAgentsCount: activeAgents.count,
                    waitingCount: waitingTotal,
                    progress: focus.progress,
                    deviceLabel: focus.deviceLabel,
                    focusedAgentId: focus.id,
                    agentSlots: slots,
                    recentBeats: focus.recentBeats,
                    updatedAt: Date(),
                    source: .gateway
                )
            } else if let g = topGate {
                snapshot = WatchLiveSnapshot(
                    active: true,
                    phase: "attention",
                    mode: "approval",
                    taskTitle: g.action,
                    actionLine: g.summary.isEmpty ? (isRu ? "Подтвердите на iPhone" : "Confirm on iPhone") : g.summary,
                    thinkingLine: "",
                    guideLine: "",
                    alertText: alertText,
                    stepLabel: "\(pendingGates.count)",
                    activeAgentsCount: 0,
                    waitingCount: pendingGates.count,
                    progress: 0,
                    deviceLabel: isRu ? "Безопасность" : "Security",
                    focusedAgentId: "",
                    agentSlots: [],
                    recentBeats: [WatchLiveBeat(id: g.id, actor: "alert", text: alertText, ok: nil)],
                    updatedAt: Date(),
                    source: .gateway
                )
            }
            lastSyncAt = Date()
            lastError = nil
        }
    }
}
