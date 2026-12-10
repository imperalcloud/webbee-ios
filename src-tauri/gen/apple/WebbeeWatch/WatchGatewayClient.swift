import CryptoKit
import Foundation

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

/// Direct HTTPS client from Apple Watch to `auth.imperal.io` with canonical `ios-watch` surface.
/// Supports standalone RFC 8628 device-code sign-in, `/v1/auth/me`, `/v1/voice/voices`,
/// `/v1/voice/stt`, SSE streaming `/v1/chat/send` + `/v1/chat/turn/{id}/stream`, and `/v1/voice/speak/live`.
final class WatchGatewayClient {
    static let canonicalSurface = "ios-watch"

    private let session: URLSession

    init() {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 45
        cfg.timeoutIntervalForResource = 120
        cfg.waitsForConnectivity = true
        self.session = URLSession(configuration: cfg)
    }

    private func normalizedBase(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = trimmed.isEmpty ? "https://auth.imperal.io" : trimmed
        return base.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
    }

    private func applySurfaceHeaders(_ request: inout URLRequest) {
        request.setValue(Self.canonicalSurface, forHTTPHeaderField: "X-Imperal-Surface")
        request.setValue(Self.canonicalSurface, forHTTPHeaderField: "X-Client-Surface")
        request.setValue("WebbeeWatch/0.2.2", forHTTPHeaderField: "User-Agent")
    }

    // MARK: - Standalone RFC 8628 Device Flow (PKCE S256)

    func startDeviceAuth(gatewayUrl: String) async throws -> WatchDeviceAuthChallenge {
        let base = normalizedBase(gatewayUrl)
        guard let url = URL(string: "\(base)/v1/auth/cli/device/authorize") else {
            throw WatchGatewayError.invalidUrl
        }

        let (verifier, challenge) = generatePkcePair()

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        applySurfaceHeaders(&request)
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "client_name": "Webbee Apple Watch",
            "surface": Self.canonicalSurface,
        ])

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

        let verificationUri = ((json["verification_uri"] as? String) ?? "https://panel.imperal.io/device")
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

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        applySurfaceHeaders(&request)
        request.httpBody = try JSONSerialization.data(withJSONObject: [
            "device_code": deviceCode,
            "code_verifier": codeVerifier,
        ])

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
        ) { authToken in
            var req = URLRequest(url: url)
            req.httpMethod = "GET"
            req.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            self.applySurfaceHeaders(&req)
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
            ) { authToken in
                var req = URLRequest(url: url)
                req.httpMethod = "GET"
                req.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
                req.setValue("application/json", forHTTPHeaderField: "Accept")
                self.applySurfaceHeaders(&req)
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
        ) { authToken in
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Accept")
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            self.applySurfaceHeaders(&request)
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

    func sendAndStreamReply(
        text: String,
        conversationId: String?,
        token: String,
        gatewayUrl: String,
        onRefreshToken: (@Sendable () async -> String?)? = nil,
        onTurnCreated: (@Sendable (String?, String?) -> Void)? = nil,
        onPartialUpdate: (@Sendable (String) -> Void)? = nil
    ) async throws -> WatchChatReply {
        guard !token.isEmpty else { throw WatchGatewayError.missingToken }
        let base = normalizedBase(gatewayUrl)
        guard let sendUrl = URL(string: "\(base)/v1/chat/send") else {
            throw WatchGatewayError.invalidUrl
        }

        var payload: [String: Any] = [
            "text": text,
            "surface": Self.canonicalSurface,
        ]
        if let cid = conversationId, !cid.isEmpty {
            payload["conversation_id"] = cid
        }
        let bodyData = try JSONSerialization.data(withJSONObject: payload)

        var activeToken = token
        let (sendData, sendHttp) = try await sendWithAuthRetry(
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
            req.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.setValue("application/json", forHTTPHeaderField: "Accept")
            self.applySurfaceHeaders(&req)
            req.httpBody = bodyData
            return req
        }

        guard (200...299).contains(sendHttp.statusCode) else {
            throw WatchGatewayError.httpError(sendHttp.statusCode, extractErrorMessage(from: sendData))
        }

        guard let sendJson = try? JSONSerialization.jsonObject(with: sendData) as? [String: Any] else {
            throw WatchGatewayError.emptyReply
        }

        let resolvedConvId = (sendJson["conversation_id"] as? String) ?? conversationId
        let assistantId = (sendJson["assistant_message_id"] as? String) ?? ""

        if let immediate = (sendJson["reply"] as? String) ?? (sendJson["response"] as? String),
           !immediate.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let trimmed = immediate.trimmingCharacters(in: .whitespacesAndNewlines)
            onTurnCreated?(assistantId.isEmpty ? nil : assistantId, resolvedConvId)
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

        onTurnCreated?(assistantId, resolvedConvId)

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
            }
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

        // Fallback path: poll `/v1/chat/turn/{assistantId}/live`
        var accumulated = sseAccumulated
        var cursor = sseCursor
        let deadline = Date().addingTimeInterval(65)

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
                liveReq.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
                liveReq.setValue("application/json", forHTTPHeaderField: "Accept")
                self.applySurfaceHeaders(&liveReq)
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
                        if kind == "token" || kind == "delta" || kind == "chunk" {
                            if let d = (dataObj["delta"] as? String) ?? (dataObj["text"] as? String) {
                                accumulated += d
                                onPartialUpdate?(accumulated)
                            }
                        } else if kind == "done" {
                            if let finalText = (dataObj["content"] as? String) ?? (dataObj["text"] as? String),
                               !finalText.isEmpty {
                                accumulated = finalText
                                onPartialUpdate?(accumulated)
                            }
                            let trimmed = accumulated.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !trimmed.isEmpty {
                                return WatchChatReply(
                                    text: trimmed,
                                    conversationId: resolvedConvId,
                                    assistantMessageId: assistantId
                                )
                            }
                        } else if kind == "error" {
                            let errMsg = (dataObj["error"] as? String) ?? (dataObj["message"] as? String) ?? "Turn error"
                            throw WatchGatewayError.httpError(500, errMsg)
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

            try await Task.sleep(nanoseconds: 250_000_000)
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
        let candidatePaths = (mode == "live")
            ? ["/v1/voice/speak/live", "/v1/voice/speak"]
            : ["/v1/voice/speak"]

        var payload: [String: Any] = [
            "text": text,
            "mode": mode,
            "stream": stream,
            "surface": Self.canonicalSurface,
        ]
        if let voice, !voice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            payload["voice"] = voice.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let turnId, !turnId.isEmpty {
            payload["turn_id"] = turnId
        }
        let bodyData = try JSONSerialization.data(withJSONObject: payload)

        var lastError: Error = WatchGatewayError.invalidUrl
        for (idx, path) in candidatePaths.enumerated() {
            guard let url = URL(string: "\(base)\(path)") else { continue }
            let (data, http) = try await sendWithAuthRetry(
                initialToken: token,
                onRefreshToken: onRefreshToken
            ) { authToken in
                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("audio/mpeg, audio/*, application/json", forHTTPHeaderField: "Accept")
                self.applySurfaceHeaders(&req)
                req.httpBody = bodyData
                return req
            }

            if (200...299).contains(http.statusCode) {
                let contentType = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
                if contentType.contains("application/json"),
                   let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                   let b64 = (json["audio_base64"] as? String) ?? (json["audio"] as? String),
                   let decoded = Data(base64Encoded: b64) {
                    return decoded
                }
                return data
            }

            if http.statusCode == 404 && idx + 1 < candidatePaths.count {
                lastError = WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
                continue
            }
            throw WatchGatewayError.httpError(http.statusCode, extractErrorMessage(from: data))
        }
        throw lastError
    }

    // MARK: - SSE Helper & Auth Retry

    private func streamTurnSSE(
        assistantId: String,
        base: String,
        token: String,
        onRefreshToken: (@Sendable () async -> String?)?,
        onPartial: ((String, String?) -> Void)? = nil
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
            req.setValue("Bearer \(currentToken)", forHTTPHeaderField: "Authorization")
            req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
            applySurfaceHeaders(&req)

            let (bytes, resp): (URLSession.AsyncBytes, URLResponse)
            do {
                (bytes, resp) = try await session.bytes(for: req)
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
                                accumulated: &accumulated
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
                    accumulated: &accumulated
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
        accumulated: inout String
    ) throws -> (isDone: Bool, finalText: String)? {
        guard let data = dataString.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }

        let kind = event.isEmpty || event == "message"
            ? ((obj["event"] as? String) ?? (obj["type"] as? String) ?? "message")
            : event

        switch kind {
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
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        applySurfaceHeaders(&req)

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
        let req1 = buildRequest(initialToken)
        let (data1, resp1) = try await session.data(for: req1)
        guard let http1 = resp1 as? HTTPURLResponse else {
            throw WatchGatewayError.httpError(0, "No response")
        }
        if http1.statusCode == 401,
           let refreshed = await onRefreshToken?(),
           !refreshed.isEmpty,
           refreshed != initialToken {
            let req2 = buildRequest(refreshed)
            let (data2, resp2) = try await session.data(for: req2)
            guard let http2 = resp2 as? HTTPURLResponse else {
                throw WatchGatewayError.httpError(0, "No response")
            }
            return (data2, http2)
        }
        return (data1, http1)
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
