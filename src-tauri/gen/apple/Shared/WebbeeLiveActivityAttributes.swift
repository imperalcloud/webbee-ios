import Foundation
#if canImport(ActivityKit)
import ActivityKit

@available(iOS 16.2, *)
public struct WebbeeLiveActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var phase: String       // listening | transcribing | thinking | speaking | idle | error
        public var mode: String        // live | push
        public var subtitle: String
        public var transcript: String
        public var reply: String
        public var updatedAt: Date

        public init(
            phase: String,
            mode: String,
            subtitle: String,
            transcript: String,
            reply: String,
            updatedAt: Date = Date()
        ) {
            self.phase = phase
            self.mode = mode
            self.subtitle = subtitle
            self.transcript = transcript
            self.reply = reply
            self.updatedAt = updatedAt
        }
    }

    public var sessionId: String

    public init(sessionId: String = "webbee-live") {
        self.sessionId = sessionId
    }
}
#endif
