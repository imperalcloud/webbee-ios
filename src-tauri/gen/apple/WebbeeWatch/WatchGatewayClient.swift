import CryptoKit
import Foundation
import WatchKit

struct WatchDeviceIdentity: Equatable {
    let deviceType: String
    let osName: String
    let osVersion: String
    let deviceName: String
    let appVersion: String
    let deviceId: String

    var bodyFields: [String: Any] {
        [
            "device_type": deviceType,
            "os_name": osName,
            "os_version": osVersion,
            "device_name": deviceName,
            "app_version": appVersion,
            "device_id": deviceId,
        ]
    }
}

struct WatchChatReply {
    let text: String
    let conversationId: String?
    let assistantMessageId: String?
}

struct WatchDeviceAuthChallenge: Equatable {
    let deviceCode: String
    let userCode: String
    let verificationUri: String
    let verificationUriComplete: String?
    let expiresIn: Int
    let interval: Int
    let codeVerifier: String
}

struct WatchAuthTokens: Equatable {
    let accessToken: String
    let refreshToken: String
    let email: String?
    let nickname: String?
}

enum WatchDevicePollResult: Equatable {
    case pending
    case slowDown
    case authorized(WatchAuthTokens)
    case expired
    case denied(String)
}

struct WatchUserProfile: Equatable {
    let email: String
    let nickname: String?
}

struct WatchRemoteAgentSummary: Equatable, Identifiable {
    let id: String
    let name: String
    let task: String
    let currentAction: String
    let thinkingLine: String
    let guideLine: String
    let waitingQuestion: String
    let progress: Double
    let stepLabel: String
    let deviceLabel: String
    let surface: String
    let isWorking: Bool
    let isWaiting: Bool
    let isFailed: Bool
}

struct WatchActiveConfirmationSummary: Equatable, Identifiable {
    let id: String
    let action: String
    let summary: String
    let isPending: Bool
}

struct WatchRefreshPolicy: Equatable {
    let retryableCodes: [String]
    let terminalCodes: [String]
    let maxAttempts: Int
    let backoffScheduleMs: [UInt64]

    static let fallback = WatchRefreshPolicy(
        retryableCodes: ["refresh_in_progress", "claim_race_lost"],
        terminalCodes: [],
        maxAttempts: 4,
        backoffScheduleMs: [180, 420, 850]
    )
}

enum WatchGatewayError: LocalizedError {
    case missingToken
    case invalidUrl
    case httpError(Int, String)
    case emptyReply
    case timeout

    var errorDescription: String? {
        switch self {
        case .missingToken:
            return "Sign in required"
        case .invalidUrl:
            return "Invalid gateway URL"
        case .httpError(let code, let msg):
            return msg.isEmpty ? "HTTP \(code)" : "HTTP \(code): \(msg)"
        case .emptyReply:
            return "No reply from Webbee"
        case .timeout:
            return "Webbee timed out"
        }
    }
}

/// Direct HTTPS client from Apple Watch to Imperal Gateway with canonical `watch` surface.
/// Supports standalone RFC 8628 device-code sign-in, `/v1/auth/me`, `/v1/voice/voices`,
/// `/v1/voice/stt`, SSE streaming `/v1/chat/send` + `/v1/chat/turn/{id}/stream`, and `/v1/voice/speak/live`.
/// Every authenticated request carries `X-Imperal-Proof` (`imperal-pop-v1`) signed by `WatchDeviceKey`.
final class WatchGatewayClient {
    static let canonicalSurface = WatchConfig.canonicalSurface

    private let session: URLSession
    private let streamSession: URLSession

    init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 45
        cfg.timeoutIntervalForResource = 120
        cfg.waitsForConnectivity = true
        self.session = URLSession(configuration: cfg)

        let streamCfg = URLSessionConfiguration.default
        streamCfg.timeoutIntervalForRequest = 180
        streamCfg.timeoutIntervalForResource = 600
        streamCfg.waitsForConnectivity = true
        self.streamSession = URLSession(configuration: streamCfg)
    }

    private func normalizedBase(_ raw: String) -> String {
        WatchConfig.normalizedGatewayBase(raw)
    }

    static func currentDeviceIdentity() -> WatchDeviceIdentity {
        let dev = WKInterfaceDevice.current()
        let rawName = dev.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let deviceName = rawName.isEmpty ? "Apple Watch" : rawName

        return WatchDeviceIdentity(
            deviceType: "watch",
            osName: "watchOS",
            osVersion: WatchConfig.osVersion,
            deviceName: deviceName,
            appVersion: WatchConfig.appVersion,
            deviceId: WatchDeviceKey.shared.deviceId()
        )
    }

    static func applyDeviceIdentityHeaders(_ request: inout URLRequest) {
        let id = currentDeviceIdentity()
        request.setValue(canonicalSurface, forHTTPHeaderField: "X-Imperal-Surface")
        request.setValue(canonicalSurface, forHTTPHeaderField: "X-Client-Surface")
        request.setValue(WatchConfig.authProtocolVersion, forHTTPHeaderField: "X-Imperal-Auth-Protocol")
        request.setValue(id.deviceType, forHTTPHeaderField: "X-Imperal-Device-Type")
        request.setValue(id.osName, forHTTPHeaderField: "X-Imperal-OS-Name")
        request.setValue(id.osVersion, forHTTPHeaderField: "X-Imperal-OS-Version")
        request.setValue(id.deviceName, forHTTPHeaderField: "X-Imperal-Device-Name")
        request.setValue(id.appVersion, forHTTPHeaderField: "X-Imperal-App-Version")
        request.setValue(id.deviceId, forHTTPHeaderField: "X-Imperal-Device-Id")
        request.setValue(WatchConfig.userAgent, forHTTPHeaderField: "User-Agent")
    }

    /// Single canonical owner of Bearer + device identity + `X-Imperal-Proof` headers on Apple Watch.
    /// Call AFTER setting `request.httpBody` so the PoP body digest covers the final payload.
    static func authorizeRequest(_ request: inout URLRequest, token: String, attachPop: Bool = true) {
        let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            request.setValue("Bearer \(trimmed)", forHTTPHeaderField: "Authorization")
        }
        applyDeviceIdentityHeaders(&request)
        if attachPop {
            WatchDeviceKey.shared.attachPopHeader(to: &request)
        }
    }

    private func applySurfaceHeaders(_ request: inout URLRequest) {
        Self.applyDeviceIdentityHeaders(&request)
    }

    // MARK: - Standalone RFC 8628 Device Flow (PKCE S256)

    func startDeviceAuth(gatewayUrl: String, account: String? = nil) async throws -> WatchDeviceAuthChallenge {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/auth/cli/device/authorize") else {
            throw WatchGatewayError.invalidUrl
        }

        let (verifier, challenge) = generatePkcePair()
        let identity = Self.currentDeviceIdentity()

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        var bodyObj: [String: Any] = [
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "client_kind": Self.canonicalSurface,
            "client_name": identity.deviceName,
            "surface": Self.canonicalSurface,
            "auth_protocol": WatchConfig.authProtocolVersion,
        ]
        if let rawAccount = account?.trimmingCharacters(in: .whitespacesAndNewlines), !rawAccount.isEmpty {
            bodyObj["account"] = String(rawAccount.prefix(254))
        }
        if let pk = WatchDeviceKey.shared.publicKeyB64Url() {
            bodyObj["p256_pk_b64"] = pk
        }
        for (k, v) in identity.bodyFields {
            bodyObj[k] = v
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: bodyObj)
        Self.authorizeRequest(&request, token: "")

        let (data, resp) = try await session.data(for: request)
        guard let http = resp as? HTTPURLResponse else {
            throw WatchGatewayError.httpError(0, "No response")
        }
        guard (200...299).contains(http.statusCode) else {
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let deviceCode = (json["device_code"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              let userCode = (json["user_code"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !deviceCode.isEmpty, !userCode.isEmpty else {
            throw WatchGatewayError.httpError(http.statusCode, "Invalid device code response")
        }

        let verificationUri = ((json["verification_uri"] as? String) ?? "\(WatchConfig.defaultPanelUrl)/device")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let verificationUriComplete = (json["verification_uri_complete"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let expiresIn = (json["expires_in"] as? Int) ?? 600
        let interval = max(2, (json["interval"] as? Int) ?? 5)

        return WatchDeviceAuthChallenge(
            deviceCode: deviceCode,
            userCode: userCode,
            verificationUri: verificationUri,
            verificationUriComplete: verificationUriComplete,
            expiresIn: expiresIn,
            interval: interval,
            codeVerifier: verifier
        )
    }

    func pollDeviceToken(
        deviceCode: String,
        codeVerifier: String,
        gatewayUrl: String
    ) async throws -> WatchDevicePollResult {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/auth/cli/device/token") else {
            throw WatchGatewayError.invalidUrl
        }

        let identity = Self.currentDeviceIdentity()
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        var bodyObj: [String: Any] = [
            "device_code": deviceCode,
            "code_verifier": codeVerifier,
            "surface": Self.canonicalSurface,
            "auth_protocol": WatchConfig.authProtocolVersion,
        ]
        if let pk = WatchDeviceKey.shared.publicKeyB64Url() {
            bodyObj["p256_pk_b64"] = pk
        }
        for (k, v) in identity.bodyFields {
            bodyObj[k] = v
        }
        request.httpBody = try JSONSerialization.data(withJSONObject: bodyObj)
        Self.authorizeRequest(&request, token: "")

        let (data, resp) = try await session.data(for: request)
        guard let http = resp as? HTTPURLResponse else {
            throw WatchGatewayError.httpError(0, "No response")
        }

        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let errCode = ((json["error"] as? String) ?? (json["detail"] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        if errCode == "authorization_pending" {
            return .pending
        }
        if errCode == "slow_down" {
            return .slowDown
        }
        if errCode == "expired_token" {
            return .expired
        }
        if errCode == "access_denied" {
            return .denied("Access denied")
        }

        if (200...299).contains(http.statusCode),
           let access = (json["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !access.isEmpty {
            let refresh = ((json["refresh_token"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let userObj = json["user"] as? [String: Any]
            let email = (json["email"] as? String) ?? (userObj?["email"] as? String)
            let nickname = (json["nickname"] as? String) ?? (userObj?["nickname"] as? String)
            return .authorized(
                WatchAuthTokens(
                    accessToken: access,
                    refreshToken: refresh,
                    email: email,
                    nickname: nickname
                )
            )
        }

        if !errCode.isEmpty {
            return .denied(errCode)
        }
        return .denied("HTTP \(http.statusCode)")
    }

    private func generatePkcePair() -> (verifier: String, challenge: String) {
        var bytes = [UInt8](repeating: 0, count: 32)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        let verifier = base64UrlEncode(Data(bytes))
        let digest = SHA256.hash(data: Data(verifier.utf8))
        let challenge = base64UrlEncode(Data(digest))
        return (verifier, challenge)
    }

    private func base64UrlEncode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    // MARK: - Profile & Voices

    func fetchMe(
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> WatchUserProfile {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/auth/me") else {
            throw WatchGatewayError.invalidUrl
        }
        let (data, http) = try await sendWithAuthRetry(
            initialToken: token,
            onRefreshToken: onRefreshToken
        ) { _ in
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            return req
        }
        guard (200...299).contains(http.statusCode) else {
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }
        let json = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
        let email = ((json["email"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let nickname = (json["nickname"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        return WatchUserProfile(email: email, nickname: nickname)
    }

    func fetchVoices(
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async -> [WatchVoiceOption] {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/voice/voices") else { return [] }
        do {
            let (data, http) = try await sendWithAuthRetry(
                initialToken: token,
                onRefreshToken: onRefreshToken
            ) { _ in
                var req = URLRequest(url: url)
                req.httpMethod = "GET"
                req.setValue("application/json", forHTTPHeaderField: "Accept")
                return req
            }
            guard (200...299).contains(http.statusCode) else { return [] }
            guard let raw = try? JSONSerialization.jsonObject(with: data) else { return [] }
            let list: [[String: Any]]
            if let arr = raw as? [[String: Any]] {
                list = arr
            } else if let obj = raw as? [String: Any] {
                list = (obj["voices"] as? [[String: Any]])
                    ?? (obj["items"] as? [[String: Any]])
                    ?? (obj["data"] as? [[String: Any]])
                    ?? []
            } else {
                list = []
            }

            var seen = Set<String>()
            var result: [WatchVoiceOption] = []
            for item in list {
                let id = ((item["id"] as? String)
                    ?? (item["voice_id"] as? String)
                    ?? (item["name"] as? String)
                    ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                guard !id.isEmpty, !seen.contains(id) else { continue }
                seen.insert(id)
                let label = ((item["label"] as? String)
                    ?? (item["display_name"] as? String)
                    ?? (item["name"] as? String)
                    ?? id)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let detail = (item["language"] as? String)
                    ?? (item["accent"] as? String)
                    ?? (item["description"] as? String)
                result.append(WatchVoiceOption(id: id, label: label.isEmpty ? id : label, detail: detail))
            }
            return result
        } catch {
            return []
        }
    }

    // MARK: - Voice STT

    func transcribe(
        audioData: Data,
        filename: String,
        mimeType: String,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> String {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/voice/stt") else {
            throw WatchGatewayError.invalidUrl
        }

        let boundary = "WebbeeWatchBoundary-\(UUID().uuidString)"
        var body = Data()
        body.append("--\(boundary)\r\n".data(using: .utf8)!)
        body.append("Content-Disposition: form-data; name=\"audio\"; filename=\"\(filename)\"\r\n".data(using: .utf8)!)
        body.append("Content-Type: \(mimeType)\r\n\r\n".data(using: .utf8)!)
        body.append(audioData)
        body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        let (data, http) = try await sendWithAuthRetry(
            initialToken: token,
            onRefreshToken: onRefreshToken
        ) { _ in
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            request.httpBody = body
            return request
        }

        guard (200...299).contains(http.statusCode) else {
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }

        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let text = (json["text"] as? String)
                ?? (json["transcript"] as? String)
                ?? ""
            return text.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return ""
    }

    // MARK: - Chat Send + Real-Time SSE Streaming

    func createVoiceLiveTicket(
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> (ticket: String, wsUrl: String?, wsPath: String?) {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/voice/live/ticket") else {
            throw WatchGatewayError.invalidUrl
        }
        let (data, http) = try await sendWithAuthRetry(
            initialToken: token,
            onRefreshToken: onRefreshToken
        ) { _ in
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            return req
        }
        guard (200...299).contains(http.statusCode) else {
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let ticket = (json["ticket"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !ticket.isEmpty else {
            throw WatchGatewayError.emptyReply
        }
        let wsUrl = (json["ws_url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let wsPath = ((json["ws_path"] as? String) ?? (json["path"] as? String))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (ticket, wsUrl, wsPath)
    }

    /// Parallel read-only SSE observer for `/v1/chat/turn/{id}/stream` used alongside `WS /v1/voice/live`
    /// so Apple Watch immediately renders Guide commentary (`guide`) and live action steps (`tool_call`, `step_started`, etc.)
    /// and can also recover the final reply if the WebSocket stalls mid-tool-call.
    func observeTurnActivitySSE(
        assistantId: String,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil,
        onActivity: (@Sendable (WatchTurnActivityEvent) -> Void)? = nil,
        onDoneText: (@Sendable (String) -> Void)? = nil
    ) async {
        guard !assistantId.isEmpty, !token.isEmpty else { return }
        let base = normalizedBase(gatewayUrl)
        if let finalText = try? await streamTurnSSE(
            assistantId: assistantId,
            base: base,
            token: token,
            onRefreshToken: onRefreshToken,
            onPartial: nil,
            onActivity: onActivity
        ) {
            let clean = finalText.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                onDoneText?(clean)
            }
        }
    }

    /// Resumes an already-created turn (`assistantId`) over HTTPS SSE + `/live` polling + history recovery.
    /// Used when `WS /v1/voice/live` disconnects or stalls during a long tool execution (e.g. checking mail).
    func recoverTurnReply(
        assistantId: String,
        conversationId: String?,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil,
        onPartialUpdate: (@Sendable (String) -> Void)? = nil,
        onActivityEvent: (@Sendable (WatchTurnActivityEvent) -> Void)? = nil
    ) async throws -> WatchChatReply {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        guard !assistantId.isEmpty else { throw WatchGatewayError.emptyReply }
        let base = normalizedBase(gatewayUrl)
        var activeToken = token

        var sseAccumulated = ""
        var sseCursor = "0-0"
        if let streamed = try await streamTurnSSE(
            assistantId: assistantId,
            base: base,
            token: activeToken,
            onRefreshToken: {
                if let refreshed = await onRefreshToken?() {
                    activeToken = refreshed
                    return refreshed
                }
                return nil
            },
            onPartial: { textSoFar, nextCursor in
                if textSoFar.count > sseAccumulated.count {
                    sseAccumulated = textSoFar
                    onPartialUpdate?(sseAccumulated)
                }
                if let nextCursor, !nextCursor.isEmpty {
                    sseCursor = nextCursor
                }
            },
            onActivity: onActivityEvent
        ) {
            let clean = streamed.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                return WatchChatReply(
                    text: clean,
                    conversationId: conversationId,
                    assistantMessageId: assistantId
                )
            }
        }

        return try await pollTurnLiveAndHistory(
            assistantId: assistantId,
            resolvedConvId: conversationId,
            base: base,
            initialToken: activeToken,
            initialAccumulated: sseAccumulated,
            initialCursor: sseCursor,
            onRefreshToken: onRefreshToken,
            onPartialUpdate: onPartialUpdate,
            onActivityEvent: onActivityEvent
        )
    }

    func sendAndStreamReply(
        text: String,
        conversationId: String?,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil,
        onTurnCreated: (@Sendable (String?, String?) -> Void)? = nil,
        onPartialUpdate: (@Sendable (String) -> Void)? = nil,
        onActivityEvent: (@Sendable (WatchTurnActivityEvent) -> Void)? = nil
    ) async throws -> WatchChatReply {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        let base = normalizedBase(gatewayUrl)
        guard let sendUrl = URL(string: "\(base)/v1/chat/send") else {
            throw WatchGatewayError.invalidUrl
        }

        var payload: [String: Any] = [
            "text": text,
            "surface": Self.canonicalSurface,
            "voice_mode": "live",
        ]
        if let cid = conversationId, !cid.isEmpty {
            payload["conversation_id"] = cid
        }
        var bodyData = try JSONSerialization.data(withJSONObject: payload)

        var activeToken = token
        var (sendData, sendHttp) = try await sendWithAuthRetry(
            initialToken: activeToken,
            onRefreshToken: {
                if let refreshed = await onRefreshToken?() {
                    activeToken = refreshed
                    return refreshed
                }
                return nil
            }
        ) { authToken in
            activeToken = authToken
            var req = URLRequest(url: sendUrl)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            req.httpBody = bodyData
            return req
        }

        // Auto-recover if a cached/stale conversation_id was deleted or rejected (HTTP 404):
        // retry once without conversation_id so Watch starts a fresh conversation transparently.
        var effectiveConvId = conversationId
        if sendHttp.statusCode == 404, effectiveConvId != nil {
            NSLog("[WatchGatewayClient] Stale conversation_id=%@ returned 404; retrying without conversation_id", effectiveConvId ?? "")
            effectiveConvId = nil
            payload.removeValue(forKey: "conversation_id")
            bodyData = try JSONSerialization.data(withJSONObject: payload)
            (sendData, sendHttp) = try await sendWithAuthRetry(
                initialToken: activeToken,
                onRefreshToken: {
                    if let refreshed = await onRefreshToken?() {
                        activeToken = refreshed
                        return refreshed
                    }
                    return nil
                }
            ) { authToken in
                activeToken = authToken
                var req = URLRequest(url: sendUrl)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("application/json", forHTTPHeaderField: "Accept")
                req.httpBody = bodyData
                return req
            }
        }

        guard (200...299).contains(sendHttp.statusCode) else {
            throw WatchGatewayError.httpError(sendHttp.statusCode, extractErrorMessage(from: sendData))
        }

        guard let sendJson = try? JSONSerialization.jsonObject(with: sendData) as? [String: Any] else {
            throw WatchGatewayError.emptyReply
        }

        let resolvedConvId = (sendJson["conversation_id"] as? String) ?? effectiveConvId
        let assistantId = (sendJson["assistant_message_id"] as? String) ?? ""

        if let immediate = (sendJson["reply"] as? String) ?? (sendJson["response"] as? String),
           !immediate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let trimmed = immediate.trimmingCharacters(in: .whitespacesAndNewlines)
            // Contract: onTurnCreated(conversationId, assistantMessageId)
            onTurnCreated?(resolvedConvId, assistantId.isEmpty ? nil : assistantId)
            onPartialUpdate?(trimmed)
            return WatchChatReply(
                text: trimmed,
                conversationId: resolvedConvId,
                assistantMessageId: assistantId.isEmpty ? nil : assistantId
            )
        }

        guard !assistantId.isEmpty else {
            throw WatchGatewayError.emptyReply
        }

        // Contract: onTurnCreated(conversationId, assistantMessageId)
        onTurnCreated?(resolvedConvId, assistantId)

        // Primary path: real-time SSE `/v1/chat/turn/{assistantId}/stream`
        var sseAccumulated = ""
        var sseCursor = "0-0"
        if let streamed = try await streamTurnSSE(
            assistantId: assistantId,
            base: base,
            token: activeToken,
            onRefreshToken: onRefreshToken,
            onPartial: { textSoFar, nextCursor in
                if textSoFar.count > sseAccumulated.count {
                    sseAccumulated = textSoFar
                    onPartialUpdate?(sseAccumulated)
                }
                if let nextCursor, !nextCursor.isEmpty {
                    sseCursor = nextCursor
                }
            },
            onActivity: onActivityEvent
        ) {
            let clean = streamed.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                return WatchChatReply(
                    text: clean,
                    conversationId: resolvedConvId,
                    assistantMessageId: assistantId
                )
            }
        }

        // Fallback path: poll `/v1/chat/turn/{assistantId}/live` + persisted history recovery
        return try await pollTurnLiveAndHistory(
            assistantId: assistantId,
            resolvedConvId: resolvedConvId,
            base: base,
            initialToken: activeToken,
            initialAccumulated: sseAccumulated,
            initialCursor: sseCursor,
            onRefreshToken: onRefreshToken,
            onPartialUpdate: onPartialUpdate,
            onActivityEvent: onActivityEvent
        )
    }

    private func pollTurnLiveAndHistory(
        assistantId: String,
        resolvedConvId: String?,
        base: String,
        initialToken: String,
        initialAccumulated: String,
        initialCursor: String,
        onRefreshToken: (@Sendable () async -> String?)?,
        onPartialUpdate: (@Sendable (String) -> Void)?,
        onActivityEvent: (@Sendable (WatchTurnActivityEvent) -> Void)?
    ) async throws -> WatchChatReply {
        var activeToken = initialToken
        var accumulated = initialAccumulated
        var cursor = initialCursor
        let deadline = Date().addingTimeInterval(150)

        while Date() < deadline {
            try Task.checkCancellation()

            var comps = URLComponents(string: "\(base)/v1/chat/turn/\(assistantId)/live")
            comps?.queryItems = [URLQueryItem(name: "after", value: cursor)]
            guard let liveUrl = comps?.url else { break }

            let (liveData, liveHttp) = try await sendWithAuthRetry(
                initialToken: activeToken,
                onRefreshToken: {
                    if let refreshed = await onRefreshToken?() {
                        activeToken = refreshed
                        return refreshed
                    }
                    return nil
                }
            ) { authToken in
                activeToken = authToken
                var liveReq = URLRequest(url: liveUrl)
                liveReq.httpMethod = "GET"
                liveReq.setValue("application/json", forHTTPHeaderField: "Accept")
                return liveReq
            }

            if (200...299).contains(liveHttp.statusCode),
               let obj = try? JSONSerialization.jsonObject(with: liveData) as? [String: Any] {
                if let nextCursor = (obj["cursor"] as? String) ?? (obj["last_id"] as? String),
                   !nextCursor.isEmpty {
                    cursor = nextCursor
                }

                if let fullText = (obj["text"] as? String) ?? (obj["content"] as? String),
                   fullText.count > accumulated.count {
                    accumulated = fullText
                    onPartialUpdate?(accumulated)
                } else if let delta = obj["delta"] as? String, !delta.isEmpty {
                    accumulated += delta
                    onPartialUpdate?(accumulated)
                }

                if let events = obj["events"] as? [[String: Any]] {
                    for evt in events {
                        if let eid = evt["id"] as? String, !eid.isEmpty {
                            cursor = eid
                        }
                        let kind = (evt["event"] as? String) ?? (evt["type"] as? String) ?? ""
                        let dataObj = (evt["data"] as? [String: Any]) ?? evt
                        if let jsonBytes = try? JSONSerialization.data(withJSONObject: dataObj),
                           let jsonStr = String(data: jsonBytes, encoding: .utf8),
                           let parsed = try parseSSEFrame(
                               event: kind,
                               dataString: jsonStr,
                               accumulated: &accumulated,
                               onActivity: onActivityEvent
                           ) {
                            onPartialUpdate?(accumulated)
                            if parsed.isDone {
                                let trimmed = parsed.finalText.trimmingCharacters(in: .whitespacesAndNewlines)
                                if !trimmed.isEmpty {
                                    return WatchChatReply(
                                        text: trimmed,
                                        conversationId: resolvedConvId,
                                        assistantMessageId: assistantId
                                    )
                                }
                            }
                        }
                    }
                }

                if let err = obj["error"] as? String, !err.isEmpty {
                    throw WatchGatewayError.httpError(500, err)
                }

                let isDone = (obj["done"] as? Bool == true)
                    || ((obj["status"] as? String) == "completed")
                    || ((obj["status"] as? String) == "done")
                if isDone {
                    let trimmed = accumulated.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        return WatchChatReply(
                            text: trimmed,
                            conversationId: resolvedConvId,
                            assistantMessageId: assistantId
                        )
                    }
                    break
                }
            }

            try await Task.sleep(nanoseconds: 350_000_000)
        }

        // Last-resort recovery from persisted conversation messages
        if let cid = resolvedConvId, !cid.isEmpty,
           let recovered = await fetchAssistantMessageFromHistory(
               conversationId: cid,
               assistantMessageId: assistantId,
               base: base,
               token: activeToken
           ),
           !recovered.isEmpty {
            onPartialUpdate?(recovered)
            return WatchChatReply(
                text: recovered,
                conversationId: cid,
                assistantMessageId: assistantId
            )
        }

        let trimmed = accumulated.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            return WatchChatReply(
                text: trimmed,
                conversationId: resolvedConvId,
                assistantMessageId: assistantId
            )
        }
        throw WatchGatewayError.timeout
    }

    // MARK: - Voice TTS

    func speakText(
        text: String,
        token: String,
        gatewayUrl: String,
        voice: String? = nil,
        mode: String = "live",
        stream: Bool = true,
        turnId: String? = nil,
        onRefreshToken: (@Sendable () async -> String?)? = nil
    ) async throws -> Data {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        let base = normalizedBase(gatewayUrl)
        var standardPayload: [String: Any] = [
            "text": text,
            "surface": Self.canonicalSurface,
        ]
        if let voice, !voice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            standardPayload["voice"] = voice.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        var livePayload = standardPayload
        livePayload["mode"] = "live"
        livePayload["stream"] = stream
        if let turnId, !turnId.isEmpty {
            livePayload["turn_id"] = turnId
        }

        let candidates: [(path: String, body: Data)]
        if mode == "live" {
            candidates = [
                ("/v1/voice/speak/live", try JSONSerialization.data(withJSONObject: livePayload)),
                ("/v1/voice/speak", try JSONSerialization.data(withJSONObject: standardPayload)),
            ]
        } else {
            candidates = [
                ("/v1/voice/speak", try JSONSerialization.data(withJSONObject: standardPayload)),
            ]
        }

        var lastError: Error = WatchGatewayError.invalidUrl
        for (idx, candidate) in candidates.enumerated() {
            guard let url = URL(string: "\(base)\(candidate.path)") else { continue }
            let (data, http) = try await sendWithAuthRetry(
                initialToken: token,
                onRefreshToken: onRefreshToken
            ) { _ in
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("audio/mpeg, audio/*, application/json", forHTTPHeaderField: "Accept")
                req.httpBody = candidate.body
                return req
            }

            if (200...299).contains(http.statusCode) {
                let contentType = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
                if contentType.contains("application/json"),
                   let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let b64 = (json["audio_base64"] as? String) ?? (json["audio"] as? String),
                   let decoded = Data(base64Encoded: b64),
                   !decoded.isEmpty {
                    return decoded
                }
                if !data.isEmpty {
                    return data
                }
            }

            let errMsg = extractErrorMessage(from: data)
            lastError = WatchGatewayError.httpError(http.statusCode, errMsg)
            NSLog("[WatchGatewayClient] TTS %@ failed HTTP %d: %@", candidate.path, http.statusCode, errMsg)
            // Fall back to standard /v1/voice/speak on 404/405 or transient 5xx (e.g. live Redis ACL error)
            let canFallback = (http.statusCode == 404 || http.statusCode == 405 || http.statusCode >= 500)
            if canFallback && idx + 1 < candidates.count {
                continue
            }
            throw lastError
        }
        throw lastError
    }

    // MARK: - SSE Helper & Auth Retry

    private func streamTurnSSE(
        assistantId: String,
        base: String,
        token: String,
        onRefreshToken: (@Sendable () async -> String?)?,
        onPartial: ((String, String?) -> Void)? = nil,
        onActivity: (@Sendable (WatchTurnActivityEvent) -> Void)? = nil
    ) async throws -> String? {
        var currentToken = token
        var cursor = "0-0"
        var accumulated = ""

        for attempt in 0..<2 {
            try Task.checkCancellation()
            var comps = URLComponents(string: "\(base)/v1/chat/turn/\(assistantId)/stream")
            comps?.queryItems = [URLQueryItem(name: "after", value: cursor)]
            guard let streamUrl = comps?.url else { return nil }

            var req = URLRequest(url: streamUrl)
            req.httpMethod = "GET"
            req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
            Self.authorizeRequest(&req, token: currentToken)

            let (bytes, resp): (URLSession.AsyncBytes, URLResponse)
            do {
                (bytes, resp) = try await streamSession.bytes(for: req)
            } catch {
                if attempt == 0 {
                    try? await Task.sleep(nanoseconds: 200_000_000)
                    continue
                }
                return accumulated.isEmpty ? nil : accumulated
            }

            guard let http = resp as? HTTPURLResponse else { return nil }
            if http.statusCode == 401, attempt == 0, let refreshed = await onRefreshToken?(), !refreshed.isEmpty {
                currentToken = refreshed
                continue
            }
            if http.statusCode == 404 || http.statusCode == 405 {
                return nil
            }
            guard (200...299).contains(http.statusCode) else {
                return accumulated.isEmpty ? nil : accumulated
            }

            var currentEvent = "message"
            var currentId: String?
            var dataLines: [String] = []
            var sawDone = false

            do {
                for try await rawLine in bytes.lines {
                    try Task.checkCancellation()
                    let line = rawLine.trimmingCharacters(in: CharacterSet(charactersIn: "\r"))

                    if line.isEmpty {
                        if !dataLines.isEmpty {
                            let joined = dataLines.joined(separator: "\n")
                            if let cid = currentId, !cid.isEmpty {
                                cursor = cid
                            }
                            if let result = try parseSSEFrame(
                                event: currentEvent,
                                dataString: joined,
                                accumulated: &accumulated,
                                onActivity: onActivity
                            ) {
                                onPartial?(accumulated, currentId)
                                if result.isDone {
                                    sawDone = true
                                    return result.finalText
                                }
                            }
                            dataLines.removeAll(keepingCapacity: true)
                            currentEvent = "message"
                            currentId = nil
                        }
                        continue
                    }

                    if line.hasPrefix(":") { continue }
                    if line.hasPrefix("event:") {
                        currentEvent = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
                    } else if line.hasPrefix("id:") {
                        let idVal = String(line.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                        if !idVal.isEmpty { currentId = idVal }
                    } else if line.hasPrefix("data:") {
                        var payload = String(line.dropFirst(5))
                        if payload.hasPrefix(" ") { payload.removeFirst() }
                        dataLines.append(payload)
                    }
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                if attempt == 0 && !sawDone {
                    continue
                }
            }

            if !dataLines.isEmpty {
                let joined = dataLines.joined(separator: "\n")
                if let result = try parseSSEFrame(
                    event: currentEvent,
                    dataString: joined,
                    accumulated: &accumulated,
                    onActivity: onActivity
                ) {
                    onPartial?(accumulated, currentId)
                    if result.isDone {
                        return result.finalText
                    }
                }
            }

            return nil
        }

        return nil
    }

    private func parseSSEFrame(
        event: String,
        dataString: String,
        accumulated: inout String,
        onActivity: (@Sendable (WatchTurnActivityEvent) -> Void)? = nil
    ) throws -> (isDone: Bool, finalText: String)? {
        guard let data = dataString.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }

        let kind = event.isEmpty || event == "message"
            ? ((obj["event"] as? String) ?? (obj["type"] as? String) ?? "message")
            : event

        switch kind.lowercased() {
        case "guide":
            let rawText = (obj["text"] as? String)
                ?? (obj["comment"] as? String)
                ?? (obj["message"] as? String)
                ?? (obj["summary"] as? String)
                ?? ""
            let cleaned = WatchTurnTextFormatter.cleanHumanCommentary(rawText)
            let phase = (obj["phase"] as? String) ?? (obj["guide_kind"] as? String)
            if !cleaned.isEmpty || phase != nil {
                var evt = WatchTurnActivityEvent()
                evt.phase = phase
                evt.guideText = cleaned.isEmpty ? nil : cleaned
                evt.guidePhase = phase
                onActivity?(evt)
            }
            return nil

        case "say":
            let rawText = (obj["text"] as? String)
                ?? (obj["delta"] as? String)
                ?? (obj["content"] as? String)
                ?? (obj["message"] as? String)
                ?? ""
            let cleaned = WatchTurnTextFormatter.cleanHumanCommentary(rawText)
            if !cleaned.isEmpty {
                var evt = WatchTurnActivityEvent()
                evt.phase = (obj["phase"] as? String) ?? "speaking"
                evt.sayText = cleaned
                onActivity?(evt)
            }
            return nil

        case "thinking", "thought", "reasoning":
            let raw = (obj["text"] as? String)
                ?? (obj["thought"] as? String)
                ?? (obj["reasoning"] as? String)
                ?? (obj["message"] as? String)
                ?? ""
            let cleaned = WatchTurnTextFormatter.cleanHumanCommentary(raw)
            if !cleaned.isEmpty {
                var evt = WatchTurnActivityEvent()
                evt.phase = (obj["phase"] as? String) ?? "thinking"
                evt.thinkingText = cleaned
                onActivity?(evt)
            }
            return nil

        case "progress":
            let raw = (obj["message"] as? String)
                ?? (obj["text"] as? String)
                ?? (obj["summary"] as? String)
                ?? (obj["label"] as? String)
                ?? ""
            let cleaned = WatchTurnTextFormatter.cleanHumanCommentary(raw)
            if !cleaned.isEmpty {
                var evt = WatchTurnActivityEvent()
                evt.phase = obj["phase"] as? String
                evt.stepId = (obj["step_id"] as? String) ?? (obj["id"] as? String)
                evt.stepLabel = cleaned
                evt.stepOk = obj["ok"] as? Bool
                onActivity?(evt)
            }
            return nil

        case "step_started", "step_finished", "step":
            let labelRaw = (obj["title"] as? String)
                ?? (obj["label"] as? String)
                ?? (obj["step"] as? String)
                ?? (obj["name"] as? String)
                ?? (obj["message"] as? String)
                ?? (obj["text"] as? String)
                ?? ""
            let label = WatchTurnTextFormatter.cleanHumanCommentary(labelRaw)
            if !label.isEmpty {
                var evt = WatchTurnActivityEvent()
                evt.phase = obj["phase"] as? String
                evt.stepId = (obj["step_id"] as? String) ?? (obj["id"] as? String)
                evt.stepLabel = label
                if let explicitOk = obj["ok"] as? Bool {
                    evt.stepOk = explicitOk
                } else if kind.lowercased() == "step_finished" {
                    evt.stepOk = (obj["error"] == nil)
                }
                onActivity?(evt)
            }
            return nil

        case "tool_call", "tool_result", "tool", "action":
            let toolName = (obj["tool"] as? String)
                ?? (obj["tool_name"] as? String)
                ?? (obj["function"] as? String)
                ?? (obj["name"] as? String)
                ?? (obj["action"] as? String)
                ?? ""
            if !toolName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                var evt = WatchTurnActivityEvent()
                evt.phase = (obj["phase"] as? String) ?? "tools"
                evt.toolId = (obj["call_id"] as? String)
                    ?? (obj["tool_call_id"] as? String)
                    ?? (obj["id"] as? String)
                evt.toolName = toolName
                let summaryRaw = (obj["summary"] as? String)
                    ?? (obj["detail"] as? String)
                    ?? (obj["message"] as? String)
                    ?? (obj["error"] as? String)
                    ?? ""
                let cleanedSummary = WatchTurnTextFormatter.cleanHumanCommentary(summaryRaw)
                evt.toolSummary = cleanedSummary.isEmpty ? nil : cleanedSummary
                if let explicitOk = obj["ok"] as? Bool {
                    evt.toolOk = explicitOk
                } else if kind.lowercased() == "tool_result" {
                    evt.toolOk = (obj["error"] == nil)
                }
                onActivity?(evt)
            }
            return nil

        case "status":
            var evt = WatchTurnActivityEvent()
            evt.phase = (obj["phase"] as? String) ?? (obj["state"] as? String)
            if let guideRaw = (obj["guide_text"] as? String) ?? (obj["guide_comment"] as? String) ?? (obj["guide"] as? String) {
                let cleaned = WatchTurnTextFormatter.cleanHumanCommentary(guideRaw)
                if !cleaned.isEmpty {
                    evt.guideText = cleaned
                    evt.guidePhase = evt.phase
                }
            }
            if let toolName = (obj["tool"] as? String) ?? (obj["tool_name"] as? String),
               !toolName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                evt.toolName = toolName
                evt.toolId = (obj["call_id"] as? String) ?? (obj["id"] as? String)
                evt.toolOk = obj["ok"] as? Bool
            }
            if evt.phase != nil || evt.guideText != nil || evt.toolName != nil {
                onActivity?(evt)
            }
            return nil

        case "token", "delta", "chunk":
            let piece = (obj["delta"] as? String)
                ?? (obj["text"] as? String)
                ?? (obj["content"] as? String)
                ?? ""
            if !piece.isEmpty {
                accumulated += piece
                return (false, accumulated)
            }
            return nil
        case "done":
            let content = (obj["content"] as? String)
                ?? (obj["text"] as? String)
                ?? (obj["reply"] as? String)
                ?? accumulated
            if !content.isEmpty {
                accumulated = content
            }
            return (true, accumulated)
        case "error":
            let msg = (obj["error"] as? String)
                ?? (obj["message"] as? String)
                ?? "Stream error"
            throw WatchGatewayError.httpError(500, msg)
        default:
            return nil
        }
    }

    private func fetchAssistantMessageFromHistory(
        conversationId: String,
        assistantMessageId: String,
        base: String,
        token: String
    ) async -> String? {
        guard let url = URL(string: "\(base)/v1/conversations/\(conversationId)/messages?limit=15") else {
            return nil
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        Self.authorizeRequest(&req, token: token)

        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse,
              (200...299).contains(http.statusCode),
              let raw = try? JSONSerialization.jsonObject(with: data) else {
            return nil
        }

        let messages: [[String: Any]]
        if let arr = raw as? [[String: Any]] {
            messages = arr
        } else if let obj = raw as? [String: Any] {
            messages = (obj["messages"] as? [[String: Any]])
                ?? (obj["items"] as? [[String: Any]])
                ?? []
        } else {
            return nil
        }

        for msg in messages.reversed() {
            let mid = (msg["id"] as? String) ?? (msg["message_id"] as? String) ?? ""
            if !assistantMessageId.isEmpty && mid == assistantMessageId,
               let content = (msg["content"] as? String) ?? (msg["text"] as? String) {
                let clean = content.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty { return clean }
            }
        }
        for msg in messages.reversed() {
            let role = ((msg["role"] as? String) ?? "").lowercased()
            if role == "assistant" || role == "webbee",
               let content = (msg["content"] as? String) ?? (msg["text"] as? String) {
                let clean = content.trimmingCharacters(in: .whitespacesAndNewlines)
                if !clean.isEmpty { return clean }
            }
        }
        return nil
    }

    private func sendWithAuthRetry(
        initialToken: String,
        onRefreshToken: (@Sendable () async -> String?)?,
        buildRequest: (String) -> URLRequest
    ) async throws -> (Data, HTTPURLResponse) {
        var req1 = buildRequest(initialToken)
        Self.authorizeRequest(&req1, token: initialToken)
        let (data1, resp1) = try await session.data(for: req1)
        guard let http1 = resp1 as? HTTPURLResponse else {
            throw WatchGatewayError.httpError(0, "No response")
        }
        if http1.statusCode == 401,
           let refreshed = await onRefreshToken?(),
           !refreshed.isEmpty,
           refreshed != initialToken {
            var req2 = buildRequest(refreshed)
            Self.authorizeRequest(&req2, token: refreshed)
            let (data2, resp2) = try await session.data(for: req2)
            guard let http2 = resp2 as? HTTPURLResponse else {
                throw WatchGatewayError.httpError(0, "No response")
            }
            return (data2, http2)
        }
        return (data1, http1)
    }

    private static var cachedRefreshPolicy: (base: String, fetchedAt: Date, policy: WatchRefreshPolicy)?

    /// Fetches and caches dynamic refresh policy from `GET /v1/auth/.well-known/auth-config` (5-min TTL).
    /// Falls back safely to `WatchRefreshPolicy.fallback` on network errors so refresh never blocks.
    func fetchRefreshPolicy(gatewayUrl: String) async -> WatchRefreshPolicy {
        let base = normalizedBase(gatewayUrl)
        if let cached = Self.cachedRefreshPolicy,
           cached.base == base,
           Date().timeIntervalSince(cached.fetchedAt) < 300 {
            return cached.policy
        }
        guard let url = URL(string: "\(base)/v1/auth/.well-known/auth-config") else {
            return .fallback
        }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 8
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        Self.applyDeviceIdentityHeaders(&req)

        guard let (data, resp) = try? await session.data(for: req),
              let http = resp as? HTTPURLResponse,
              (200...299).contains(http.statusCode),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let refresh = json["refresh"] as? [String: Any] else {
            return Self.cachedRefreshPolicy?.policy ?? .fallback
        }

        let retryable = (refresh["retryable_codes"] as? [String] ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        let terminal = (refresh["terminal_codes"] as? [String] ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
            .filter { !$0.isEmpty }
        let rawRetries = (refresh["max_conflict_retries"] as? Int)
            ?? (refresh["max_conflict_retries"] as? Double).map(Int.init)
            ?? 3
        let clampedRetries = max(1, min(6, rawRetries))
        let rawBackoff = (refresh["conflict_backoff_ms"] as? [NSNumber] ?? [])
            .map { $0.uint64Value }
            .filter { $0 >= 25 && $0 <= 10_000 }
        let backoff = rawBackoff.isEmpty ? [UInt64(180), 420, 850] : Array(rawBackoff.prefix(6))

        let policy = WatchRefreshPolicy(
            retryableCodes: retryable,
            terminalCodes: terminal,
            maxAttempts: clampedRetries + 1,
            backoffScheduleMs: backoff
        )
        Self.cachedRefreshPolicy = (base: base, fetchedAt: Date(), policy: policy)
        return policy
    }

    // MARK: - Live Agent Sessions & Active Confirmations (Autonomous Watch Fallback)

    /// Fetches live agent sessions from canonical `GET /v1/agents/live-sessions` (PoP-signed).
    func fetchLiveAgentSessions(
        gatewayUrl: String,
        token: String,
        onRefreshToken: (() async -> String?)? = nil
    ) async throws -> [WatchRemoteAgentSummary] {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/agents/live-sessions") else {
            throw WatchGatewayError.invalidUrl
        }
        let (data, http) = try await sendWithAuthRetry(
            initialToken: token,
            onRefreshToken: onRefreshToken
        ) { _ in
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.timeoutInterval = 15
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            return req
        }
        guard (200...299).contains(http.statusCode) else {
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }
        guard let raw = try? JSONSerialization.jsonObject(with: data) else {
            return []
        }
        let list: [[String: Any]]
        if let arr = raw as? [[String: Any]] {
            list = arr
        } else if let obj = raw as? [String: Any] {
            list = (obj["sessions"] as? [[String: Any]])
                ?? (obj["items"] as? [[String: Any]])
                ?? (obj["rows"] as? [[String: Any]])
                ?? (obj["live_sessions"] as? [[String: Any]])
                ?? (obj["agents"] as? [[String: Any]])
                ?? (obj["data"] as? [[String: Any]])
                ?? []
        } else {
            return []
        }

        var out: [WatchRemoteAgentSummary] = []
        var seen = Set<String>()
        for obj in list {
            let id = Self.firstNonEmpty(obj, keys: ["id", "session_id", "conversation_id"])
            guard !id.isEmpty, !seen.contains(id) else { continue }
            seen.insert(id)

            let stateRaw = Self.firstNonEmpty(obj, keys: ["state", "status"]).lowercased()
            let actState = Self.firstNonEmpty(obj, keys: ["activity_state"]).lowercased()
            let busy = obj["busy"] as? Bool
            let needsUser = (obj["needs_user"] as? Bool) ?? false

            let isFailed = stateRaw == "fail" || stateRaw == "failed" || stateRaw == "error"
            let isWaiting = needsUser || actState == "waiting" || actState == "waiting_user" || stateRaw == "wait" || stateRaw == "waiting"
            let explicitlyIdle = (busy == false) || actState == "idle"
            let isWorking = !isFailed && !isWaiting && !explicitlyIdle && (
                actState == "working" || busy == true || stateRaw == "work" || stateRaw == "running" || stateRaw == "active"
            )

            let projectObj = obj["project"] as? [String: Any]
            let deviceObj = obj["device"] as? [String: Any]
            let name = Self.firstNonEmpty(obj, keys: ["label", "name", "title", "project"])
                .ifEmpty(Self.firstNonEmpty(projectObj ?? [:], keys: ["name"]))
                .ifEmpty(id)
            let task = Self.firstNonEmpty(obj, keys: ["task", "goal", "summary", "title"])
            let currentAction = Self.firstNonEmpty(obj, keys: ["current_activity", "step", "action", "summary"])
            let thinkingLine = Self.firstNonEmpty(obj, keys: ["thinking", "thought", "reasoning", "live_thinking"])
            let guideLine = Self.firstNonEmpty(obj, keys: ["guide", "guide_text", "guide_summary"])
            let waitingQuestion = Self.firstNonEmpty(obj, keys: ["question", "need", "waiting_question"])

            let done = (obj["done"] as? Double) ?? (obj["done"] as? Int).map(Double.init)
            let all = (obj["all"] as? Double) ?? (obj["all"] as? Int).map(Double.init)
            var progress: Double = 0
            if let p = (obj["progress"] as? Double) ?? (obj["progress"] as? Int).map(Double.init), p.isFinite {
                progress = max(0, min(1, p > 1.0 ? p / 100.0 : p))
            } else if let d = done, let a = all, a > 0 {
                progress = max(0, min(1, d / a))
            }
            let stepLabel: String = {
                if let d = done, let a = all, a > 0 {
                    return "\(Int(d))/\(Int(a))"
                }
                return Self.firstNonEmpty(obj, keys: ["step_label"])
            }()
            let deviceLabel = Self.firstNonEmpty(obj, keys: ["location_label", "machine_name"])
                .ifEmpty(Self.firstNonEmpty(deviceObj ?? [:], keys: ["name", "host"]))
            let surface = Self.firstNonEmpty(obj, keys: ["surface", "client"])

            out.append(WatchRemoteAgentSummary(
                id: id,
                name: name,
                task: task,
                currentAction: currentAction,
                thinkingLine: thinkingLine,
                guideLine: guideLine,
                waitingQuestion: waitingQuestion,
                progress: progress,
                stepLabel: stepLabel,
                deviceLabel: deviceLabel,
                surface: surface,
                isWorking: isWorking,
                isWaiting: isWaiting,
                isFailed: isFailed
            ))
        }
        return out
    }

    /// Fetches active confirmation gates from canonical `GET /v1/confirmations/active` (PoP-signed).
    func fetchActiveConfirmations(
        gatewayUrl: String,
        token: String,
        onRefreshToken: (() async -> String?)? = nil
    ) async throws -> [WatchActiveConfirmationSummary] {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/confirmations/active") else {
            throw WatchGatewayError.invalidUrl
        }
        let (data, http) = try await sendWithAuthRetry(
            initialToken: token,
            onRefreshToken: onRefreshToken
        ) { _ in
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.timeoutInterval = 15
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            return req
        }
        guard (200...299).contains(http.statusCode) else {
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }
        guard let raw = try? JSONSerialization.jsonObject(with: data) else {
            return []
        }
        let list: [[String: Any]]
        if let arr = raw as? [[String: Any]] {
            list = arr
        } else if let obj = raw as? [String: Any] {
            list = (obj["confirmations"] as? [[String: Any]])
                ?? (obj["items"] as? [[String: Any]])
                ?? (obj["gates"] as? [[String: Any]])
                ?? (obj["pending"] as? [[String: Any]])
                ?? (obj["data"] as? [[String: Any]])
                ?? []
        } else {
            return []
        }

        return list.compactMap { obj in
            let id = Self.firstNonEmpty(obj, keys: ["confirmation_id", "id"])
            guard !id.isEmpty else { return nil }
            let status = Self.firstNonEmpty(obj, keys: ["status", "state"]).lowercased()
            let isPending = status.isEmpty || status == "pending" || status == "waiting" || status == "open"
            let action = Self.firstNonEmpty(obj, keys: ["action", "tool", "title"]).ifEmpty("Action")
            let params = obj["params"] as? [String: Any]
            let summary = Self.firstNonEmpty(obj, keys: ["summary", "question", "reason", "description"])
                .ifEmpty(Self.firstNonEmpty(params ?? [:], keys: ["summary", "question"]))
            return WatchActiveConfirmationSummary(
                id: id,
                action: action,
                summary: summary,
                isPending: isPending
            )
        }
    }

    private static func firstNonEmpty(_ dict: [String: Any], keys: [String]) -> String {
        for key in keys {
            if let s = dict[key] as? String {
                let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { return trimmed }
            }
        }
        return ""
    }

    private func extractErrorMessage(from data: Data) -> String {
        if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let detail = json["detail"] as? String, !detail.isEmpty { return detail }
            if let err = json["error"] as? String, !err.isEmpty { return err }
            if let msg = json["message"] as? String, !msg.isEmpty { return msg }
        }
        return String(data: data, encoding: .utf8)?.prefix(120).description ?? ""
    }
}

private extension String {
    func ifEmpty(_ fallback: @autoclosure () -> String) -> String {
        isEmpty ? fallback() : self
    }
}
