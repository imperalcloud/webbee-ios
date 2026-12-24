import Foundation
#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.2, *)
public struct WebbeeLiveActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var phase: String       // listening | transcribing | thinking | speaking | working | attention | agent_wait | idle | error
        public var mode: String        // live | push | agents | approval | chat
        public var subtitle: String
        public var transcript: String
        public var reply: String
        public var activeAgentsCount: Int
        public var waitingCount: Int
        public var progress: Double    // 0.0 = indeterminate / hidden, >0..1.0 = progress bar
        public var deviceLabel: String
        public var deepLink: String    // webbee://voice | webbee://security | webbee://agent/<id> | webbee://chat/<id>
        public var updatedAt: Date

        public init(
            phase: String,
            mode: String,
            subtitle: String,
            transcript: String,
            reply: String,
            activeAgentsCount: Int = 0,
            waitingCount: Int = 0,
            progress: Double = 0,
            deviceLabel: String = "",
            deepLink: String = "webbee://voice",
            updatedAt: Date = Date()
        ) {
            self.phase = phase
            self.mode = mode
            self.subtitle = subtitle
            self.transcript = transcript
            self.reply = reply
            self.activeAgentsCount = activeAgentsCount
            self.waitingCount = waitingCount
            self.progress = progress
            self.deviceLabel = deviceLabel
            self.deepLink = deepLink
            self.updatedAt = updatedAt
        }
    }

    public var sessionId: String

    public init(sessionId: String = "webbee-live") {
        self.sessionId = sessionId
    }
}
#endif
