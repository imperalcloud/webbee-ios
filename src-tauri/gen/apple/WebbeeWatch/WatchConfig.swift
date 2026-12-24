import Foundation
import WatchKit

/// Centralized runtime configuration and canonical protocol constants for standalone WebbeeWatch.
/// Single source of truth for gateway/panel URLs, canonical `"watch"` surface, app version,
/// Keychain identifiers, and `imperal-auth-v2` / `imperal-voice.v1` protocol markers.
enum WatchConfig {
    static let rootDomain = "imperal.io"
    static let canonicalSurface = "watch"
    static let authProtocolVersion = "imperal-auth-v2"
    static let popProtocol = "imperal-pop-v1"
    static let popHeaderName = "X-Imperal-Proof"
    static let voiceWsSubprotocolVersion = "imperal.voice.v1"
    static let voiceWsTicketSubprotocolPrefix = "imperal.ticket."

    static let keychainService = "io.imperal.webbee.watch"
    static let keychainDeviceKeyService = "io.imperal.webbee.watch.device_key"

    static var defaultGatewayUrl: String {
        if let raw = Bundle.main.object(forInfoDictionaryKey: "ImperalGatewayURL") as? String {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if isAllowedGatewayUrl(trimmed) {
                return trimmed
            }
        }
        return "https://auth.imperal.io"
    }

    static var defaultPanelUrl: String {
        if let raw = Bundle.main.object(forInfoDictionaryKey: "ImperalPanelURL") as? String {
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if isAllowedGatewayUrl(trimmed) {
                return trimmed
            }
        }
        return "https://panel.imperal.io"
    }

    static var appVersion: String {
        let ver = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return ver.isEmpty ? "0.0.0-dev" : ver
    }

    static var osVersion: String {
        let ver = WKInterfaceDevice.current().systemVersion.trimmingCharacters(in: .whitespacesAndNewlines)
        return ver.isEmpty ? "10.0" : ver
    }

    static var userAgent: String {
        "WebbeeWatch/\(appVersion) (watchOS \(osVersion))"
    }

    static func isAllowedGatewayUrl(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased(),
              let host = url.host?.lowercased() else {
            return false
        }
        let isImperal = host == rootDomain || host.hasSuffix(".\(rootDomain)")
        let isLoopback = host == "localhost" || host == "127.0.0.1" || host == "::1"
        if scheme == "https" {
            return isImperal || isLoopback
        }
        if scheme == "http" {
            return isLoopback
        }
        return false
    }

    static func normalizedGatewayBase(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if isAllowedGatewayUrl(trimmed) {
            return trimmed
        }
        return defaultGatewayUrl
    }
}
