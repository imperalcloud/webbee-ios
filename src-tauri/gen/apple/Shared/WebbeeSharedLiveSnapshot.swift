import Foundation
#if canImport(WidgetKit)
import WidgetKit
#endif

/// Single canonical snapshot model shared between:
/// - Main iOS app (`WebbeeIOSBridge`)
/// - Dynamic Island / Lock Screen Live Activity (`WebbeeLiveActivityWidget`)
/// - iOS Home Screen Widget (`WebbeeHomeWidget`)
/// - Apple Watch live sync payload (serialized as non-secret dictionary over WatchConnectivity)
///
/// Available from iOS 15.0+ so `WebbeeIOSBridge` never hits iOS 16.2 availability errors.
public struct WebbeeSharedLiveBeat: Codable, Hashable, Identifiable {
    public var id: String
    public var actor: String       // "webbee" | "guide" | "tool" | "agent" | "alert"
    public var text: String
    public var ok: Bool?

    public init(id: String, actor: String, text: String, ok: Bool? = nil) {
        self.id = id
        self.actor = actor
        self.text = text
        self.ok = ok
    }

    public var dictionaryValue: [String: Any] {
        var d: [String: Any] = [
            "id": id,
            "actor": actor,
            "text": text,
        ]
        if let ok {
            d["ok"] = ok
        }
        return d
    }

    public static func from(dictionary obj: [String: Any], fallbackIndex: Int) -> WebbeeSharedLiveBeat? {
        let text = String((obj["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(110))
        guard !text.isEmpty else { return nil }
        let rawId = (obj["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let id = rawId.isEmpty ? "beat_\(fallbackIndex)" : String(rawId.prefix(48))
        let actorRaw = (obj["actor"] as? String ?? "agent").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let actor = actorRaw.isEmpty ? "agent" : String(actorRaw.prefix(16))
        let ok = obj["ok"] as? Bool
        return WebbeeSharedLiveBeat(id: id, actor: actor, text: text, ok: ok)
    }
}

public struct WebbeeSharedAgentSlot: Codable, Hashable, Identifiable {
    public var id: String
    public var kind: String        // "webbee" | "agent"
    public var name: String
    public var phase: String       // thinking | guide | tools | working | drafting | speaking | attention | error | idle
    public var task: String
    public var actionLine: String
    public var thinkingLine: String
    public var guideLine: String
    public var progress: Double    // 0.0..1.0
    public var stepLabel: String
    public var deviceLabel: String
    public var deepLink: String
    public var hasAlert: Bool
    public var recentBeats: [WebbeeSharedLiveBeat]

    public init(
        id: String,
        kind: String = "agent",
        name: String,
        phase: String = "working",
        task: String = "",
        actionLine: String = "",
        thinkingLine: String = "",
        guideLine: String = "",
        progress: Double = 0,
        stepLabel: String = "",
        deviceLabel: String = "",
        deepLink: String = "webbee://agent",
        hasAlert: Bool = false,
        recentBeats: [WebbeeSharedLiveBeat] = []
    ) {
        self.id = id
        self.kind = kind
        self.name = name
        self.phase = phase
        self.task = task
        self.actionLine = actionLine
        self.thinkingLine = thinkingLine
        self.guideLine = guideLine
        self.progress = progress
        self.stepLabel = stepLabel
        self.deviceLabel = deviceLabel
        self.deepLink = deepLink
        self.hasAlert = hasAlert
        self.recentBeats = recentBeats
    }

    public var dictionaryValue: [String: Any] {
        [
            "id": id,
            "kind": kind,
            "name": name,
            "phase": phase,
            "task": task,
            "action_line": actionLine,
            "thinking_line": thinkingLine,
            "guide_line": guideLine,
            "progress": progress,
            "step_label": stepLabel,
            "device_label": deviceLabel,
            "deep_link": deepLink,
            "has_alert": hasAlert,
            "recent_beats": recentBeats.prefix(5).map { $0.dictionaryValue },
        ]
    }
}

public struct WebbeeSharedLiveSnapshot: Codable, Hashable {
    public var active: Bool
    public var phase: String
    public var mode: String
    public var subtitle: String
    public var taskTitle: String
    public var actionLine: String
    public var thinkingLine: String
    public var guideLine: String
    public var alertText: String
    public var stepLabel: String
    public var activeAgentsCount: Int
    public var waitingCount: Int
    public var progress: Double
    public var deviceLabel: String
    public var deepLink: String
    public var focusedAgentId: String
    public var agentSlots: [WebbeeSharedAgentSlot]
    public var recentBeats: [WebbeeSharedLiveBeat]
    public var updatedAt: Date

    public init(
        active: Bool = false,
        phase: String = "idle",
        mode: String = "chat",
        subtitle: String = "",
        taskTitle: String = "",
        actionLine: String = "",
        thinkingLine: String = "",
        guideLine: String = "",
        alertText: String = "",
        stepLabel: String = "",
        activeAgentsCount: Int = 0,
        waitingCount: Int = 0,
        progress: Double = 0,
        deviceLabel: String = "",
        deepLink: String = "webbee://chat",
        focusedAgentId: String = "",
        agentSlots: [WebbeeSharedAgentSlot] = [],
        recentBeats: [WebbeeSharedLiveBeat] = [],
        updatedAt: Date = Date()
    ) {
        self.active = active
        self.phase = phase
        self.mode = mode
        self.subtitle = subtitle
        self.taskTitle = taskTitle
        self.actionLine = actionLine
        self.thinkingLine = thinkingLine
        self.guideLine = guideLine
        self.alertText = alertText
        self.stepLabel = stepLabel
        self.activeAgentsCount = activeAgentsCount
        self.waitingCount = waitingCount
        self.progress = progress
        self.deviceLabel = deviceLabel
        self.deepLink = deepLink
        self.focusedAgentId = focusedAgentId
        self.agentSlots = agentSlots
        self.recentBeats = recentBeats
        self.updatedAt = updatedAt
    }

    public static var idle: WebbeeSharedLiveSnapshot {
        WebbeeSharedLiveSnapshot(
            active: false,
            phase: "idle",
            mode: "chat",
            subtitle: "",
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
            deepLink: "webbee://chat",
            focusedAgentId: "",
            agentSlots: [],
            recentBeats: [],
            updatedAt: Date()
        )
    }

    public func focusing(slotId: String) -> WebbeeSharedLiveSnapshot {
        guard let target = agentSlots.first(where: { $0.id == slotId }) else {
            return self
        }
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
        next.subtitle = next.taskTitle
        next.actionLine = target.actionLine
        next.thinkingLine = target.thinkingLine
        next.guideLine = target.guideLine
        next.progress = target.progress
        next.stepLabel = target.stepLabel
        next.deviceLabel = target.deviceLabel.isEmpty ? target.name : target.deviceLabel
        next.deepLink = target.deepLink.isEmpty ? self.deepLink : target.deepLink
        if !target.recentBeats.isEmpty {
            next.recentBeats = target.recentBeats
        }
        next.updatedAt = Date()
        return next
    }

    /// Compact non-secret dictionary suitable for WatchConnectivity (`sendMessage` / `applicationContext`).
    public var watchPayloadDictionary: [String: Any] {
        [
            "active": active,
            "phase": phase,
            "mode": mode,
            "subtitle": subtitle,
            "task_title": taskTitle,
            "action_line": actionLine,
            "thinking_line": thinkingLine,
            "guide_line": guideLine,
            "alert_text": alertText,
            "step_label": stepLabel,
            "active_agents_count": activeAgentsCount,
            "waiting_count": waitingCount,
            "progress": progress,
            "device_label": deviceLabel,
            "deep_link": deepLink,
            "focused_agent_id": focusedAgentId,
            "agent_slots": agentSlots.prefix(4).map { $0.dictionaryValue },
            "recent_beats": recentBeats.prefix(5).map { $0.dictionaryValue },
            "updated_at": updatedAt.timeIntervalSince1970,
        ]
    }
}

/// App Group store shared by `webbee-ios_iOS` and `WebbeeIsland` (Dynamic Island + Home Screen Widget).
public enum WebbeeSharedSnapshotStore {
    public static let appGroupId = "group.io.imperal.webbee.mobile"
    public static let snapshotFileName = "webbee_live_snapshot.json"
    public static let defaultsKey = "webbee_live_snapshot_v1"
    public static let homeWidgetKind = "WebbeeLiveHomeWidget"

    private static var lastWidgetReloadAt: Date = .distantPast
    private static var lastReloadSignature: String = ""

    private static func snapshotFileURL() -> URL? {
        FileManager.default
            .containerURL(forSecurityApplicationGroupIdentifier: appGroupId)?
            .appendingPathComponent(snapshotFileName)
    }

    public static func save(_ snapshot: WebbeeSharedLiveSnapshot, reloadWidget: Bool = true) {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        guard let data = try? encoder.encode(snapshot) else { return }

        if let fileURL = snapshotFileURL() {
            try? data.write(to: fileURL, options: [.atomic])
        }
        if let defaults = UserDefaults(suiteName: appGroupId) {
            defaults.set(data, forKey: defaultsKey)
        } else {
            UserDefaults.standard.set(data, forKey: defaultsKey)
        }

        if reloadWidget {
            reloadHomeWidgetIfNeeded(for: snapshot)
        }
    }

    public static func load() -> WebbeeSharedLiveSnapshot? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970

        if let fileURL = snapshotFileURL(),
           let data = try? Data(contentsOf: fileURL),
           let decoded = try? decoder.decode(WebbeeSharedLiveSnapshot.self, from: data) {
            return decoded
        }
        if let defaults = UserDefaults(suiteName: appGroupId),
           let data = defaults.data(forKey: defaultsKey),
           let decoded = try? decoder.decode(WebbeeSharedLiveSnapshot.self, from: data) {
            return decoded
        }
        if let data = UserDefaults.standard.data(forKey: defaultsKey),
           let decoded = try? decoder.decode(WebbeeSharedLiveSnapshot.self, from: data) {
            return decoded
        }
        return nil
    }

    public static func reloadHomeWidgetIfNeeded(for snapshot: WebbeeSharedLiveSnapshot, force: Bool = false) {
        #if canImport(WidgetKit)
        let signature = "\(snapshot.active)|\(snapshot.phase)|\(snapshot.focusedAgentId)|\(snapshot.waitingCount)|\(snapshot.activeAgentsCount)|\(snapshot.taskTitle)|\(snapshot.actionLine)|\(snapshot.guideLine)|\(snapshot.thinkingLine)|\(snapshot.recentBeats.last?.id ?? "")"
        let now = Date()
        let structuralChange =
            lastReloadSignature.isEmpty ||
            !lastReloadSignature.hasPrefix("\(snapshot.active)|\(snapshot.phase)|\(snapshot.focusedAgentId)|\(snapshot.waitingCount)|")

        if !force && signature == lastReloadSignature {
            return
        }
        if !force && !structuralChange && now.timeIntervalSince(lastWidgetReloadAt) < 2.5 {
            return
        }
        lastReloadSignature = signature
        lastWidgetReloadAt = now
        WidgetCenter.shared.reloadTimelines(ofKind: homeWidgetKind)
        #endif
    }
}
