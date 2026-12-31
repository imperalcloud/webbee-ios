import Foundation
#if canImport(ActivityKit)
import ActivityKit
#if canImport(AppIntents)
import AppIntents
#endif

@available(iOS 16.2, *)
public struct WebbeeLiveAgentSlot: Codable, Hashable, Identifiable {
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
        hasAlert: Bool = false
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
    }
}

@available(iOS 16.2, *)
public struct WebbeeLiveActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var phase: String       // listening | transcribing | thinking | guide | speaking | working | attention | agent_wait | idle | error
        public var mode: String        // live | push | agents | approval | chat
        public var subtitle: String
        public var transcript: String
        public var reply: String
        public var taskTitle: String
        public var actionLine: String
        public var thinkingLine: String
        public var guideLine: String
        public var alertText: String
        public var stepLabel: String
        public var activeAgentsCount: Int
        public var waitingCount: Int
        public var progress: Double    // 0.0 = indeterminate / hidden, >0..1.0 = progress bar
        public var deviceLabel: String
        public var deepLink: String    // webbee://voice | webbee://security | webbee://agent/<id> | webbee://chat/<id>
        public var focusedAgentId: String
        public var agentSlots: [WebbeeLiveAgentSlot]
        public var updatedAt: Date

        public init(
            phase: String,
            mode: String,
            subtitle: String,
            transcript: String,
            reply: String,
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
            deepLink: String = "webbee://voice",
            focusedAgentId: String = "",
            agentSlots: [WebbeeLiveAgentSlot] = [],
            updatedAt: Date = Date()
        ) {
            self.phase = phase
            self.mode = mode
            self.subtitle = subtitle
            self.transcript = transcript
            self.reply = reply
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
            self.updatedAt = updatedAt
        }

        /// Returns a new ContentState focused on the requested agent slot while keeping
        /// all slots, counts, and alerts intact so Dynamic Island switching feels instant.
        public func focusing(slotId: String) -> ContentState {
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
            next.transcript = target.actionLine
            next.thinkingLine = target.thinkingLine
            next.guideLine = target.guideLine
            next.reply = !target.guideLine.isEmpty ? target.guideLine : target.thinkingLine
            next.progress = target.progress
            next.stepLabel = target.stepLabel
            next.deviceLabel = target.deviceLabel.isEmpty ? target.name : target.deviceLabel
            next.deepLink = target.deepLink.isEmpty ? self.deepLink : target.deepLink
            next.updatedAt = Date()
            return next
        }
    }

    public var sessionId: String

    public init(sessionId: String = "webbee-live") {
        self.sessionId = sessionId
    }
}

public extension Notification.Name {
    static let webbeeLiveActivityFocusChanged = Notification.Name("io.imperal.webbee.liveActivityFocusChanged")
}

#if canImport(AppIntents)
@available(iOS 17.0, *)
public struct SelectLiveAgentIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource = "Switch Active Webbee Agent"
    public static var description = IntentDescription("Switches the live stream shown in Dynamic Island between Webbee and active agents.")
    public static var openAppWhenRun: Bool = false

    @Parameter(title: "Agent ID")
    public var agentId: String

    public init() {
        self.agentId = ""
    }

    public init(agentId: String) {
        self.agentId = agentId
    }

    @MainActor
    public func perform() async throws -> some IntentResult {
        let targetId = agentId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !targetId.isEmpty else { return .result() }
        if let saved = WebbeeSharedSnapshotStore.load() {
            let nextSnap = saved.focusing(slotId: targetId)
            WebbeeSharedSnapshotStore.save(nextSnap, reloadWidget: true)
        }
        let activeActivities = Activity<WebbeeLiveActivityAttributes>.activities.filter {
            $0.activityState == .active
        }
        for activity in activeActivities {
            let current = activity.content.state
            let updated = current.focusing(slotId: targetId)
            let content = ActivityContent(state: updated, staleDate: Date().addingTimeInterval(600))
            await activity.update(content)
        }
        NotificationCenter.default.post(
            name: .webbeeLiveActivityFocusChanged,
            object: nil,
            userInfo: ["agent_id": targetId]
        )
        return .result()
    }
}

@available(iOS 17.0, *)
public struct CycleLiveAgentIntent: LiveActivityIntent {
    public static var title: LocalizedStringResource = "Next Active Webbee Agent"
    public static var description = IntentDescription("Cycles to the next active Webbee or remote agent in Dynamic Island.")
    public static var openAppWhenRun: Bool = false

    public init() {}

    @MainActor
    public func perform() async throws -> some IntentResult {
        var cycledTargetId: String? = nil
        let activeActivities = Activity<WebbeeLiveActivityAttributes>.activities.filter {
            $0.activityState == .active
        }
        for activity in activeActivities {
            let current = activity.content.state
            guard current.agentSlots.count > 1 else { continue }
            let idx = current.agentSlots.firstIndex(where: { $0.id == current.focusedAgentId }) ?? 0
            let nextSlot = current.agentSlots[(idx + 1) % current.agentSlots.count]
            cycledTargetId = nextSlot.id
            let updated = current.focusing(slotId: nextSlot.id)
            let content = ActivityContent(state: updated, staleDate: Date().addingTimeInterval(600))
            await activity.update(content)
            NotificationCenter.default.post(
                name: .webbeeLiveActivityFocusChanged,
                object: nil,
                userInfo: ["agent_id": nextSlot.id]
            )
        }
        if let saved = WebbeeSharedSnapshotStore.load() {
            let targetId: String?
            if let explicit = cycledTargetId {
                targetId = explicit
            } else if saved.agentSlots.count > 1 {
                let idx = saved.agentSlots.firstIndex(where: { $0.id == saved.focusedAgentId }) ?? 0
                targetId = saved.agentSlots[(idx + 1) % saved.agentSlots.count].id
            } else {
                targetId = nil
            }
            if let targetId {
                let nextSnap = saved.focusing(slotId: targetId)
                WebbeeSharedSnapshotStore.save(nextSnap, reloadWidget: true)
            }
        }
        return .result()
    }
}
#endif
#endif
