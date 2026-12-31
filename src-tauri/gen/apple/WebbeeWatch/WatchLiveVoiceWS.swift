import Foundation

/// Single live action / Guide entry shown on Apple Watch while Webbee is working.
struct WatchActivityItem: Identifiable, Equatable {
    enum Kind: Equatable {
        case guide
        case thinking
        case step
        case tool
    }

    let id: String
    let kind: Kind
    var label: String
    var detail: String?
    var ok: Bool?
}

/// Parsed real-time SSE turn event from `/v1/chat/turn/{id}/stream`.
struct WatchTurnActivityEvent: Sendable {
    var phase: String?
    var guideText: String?
    var guidePhase: String?
    var sayText: String?
    var thinkingText: String?
    var stepId: String?
    var stepLabel: String?
    var stepOk: Bool?
    var toolId: String?
    var toolName: String?
    var toolSummary: String?
    var toolOk: Bool?
}

/// Shared human-readable formatting helpers for Guide commentary, turn phases, and tool labels on Watch.
enum WatchTurnTextFormatter {
    static func cleanHumanCommentary(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }
        let kept = trimmed
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { line in
                guard !line.isEmpty else { return false }
                let low = line.lowercased()
                return !low.hasPrefix("learned:")
                    && !low.hasPrefix("expect:")
                    && !low.hasPrefix("need:")
                    && !low.hasPrefix("risk:")
            }
        return kept.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func formatPhaseLabel(_ phase: String?, isRu: Bool) -> String {
        let p = (phase ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if p.isEmpty { return isRu ? "Думаю…" : "Thinking…" }
        switch p {
        case "context", "preparing", "loading_context":
            return isRu ? "Читаю контекст…" : "Reading context…"
        case "guide", "routing":
            return isRu ? "Webbee оценивает…" : "Webbee reviewing…"
        case "thinking", "planning", "reasoning":
            return isRu ? "Продумываю шаги…" : "Thinking…"
        case "tools", "tool", "executing", "running":
            return isRu ? "Выполняю действие…" : "Running action…"
        case "searching", "search":
            return isRu ? "Ищу данные…" : "Searching…"
        case "drafting", "streaming", "responding", "answering":
            return isRu ? "Формулирую ответ…" : "Writing reply…"
        case "verifying", "checking", "judging":
            return isRu ? "Проверяю факты…" : "Checking facts…"
        case "speaking":
            return isRu ? "Отвечаю…" : "Speaking…"
        case "working":
            return isRu ? "Работаю…" : "Working…"
        default:
            return phase ?? (isRu ? "Работаю…" : "Working…")
        }
    }

    static func formatToolDisplayName(_ tool: String, isRu: Bool) -> String {
        let clean = tool.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.isEmpty { return isRu ? "Действие" : "Action" }
        let low = clean.lowercased()
        if low.contains("web_search") || low.contains("search_web") { return isRu ? "Поиск в сети" : "Web search" }
        if low.contains("read_url") || low.contains("fetch") { return isRu ? "Читаю страницу" : "Reading page" }
        if low.contains("ssh") || low.contains("run_command") { return isRu ? "Команда на сервере" : "Server cmd" }
        if low.contains("memory") || low.contains("recall") || low.contains("history") { return isRu ? "Память" : "Memory" }
        if low.contains("mail") || low.contains("email") { return isRu ? "Почта" : "Mail" }
        if low.contains("task") { return isRu ? "Задачи" : "Tasks" }
        if low.contains("note") { return isRu ? "Заметки" : "Notes" }
        if low.contains("calendar") { return isRu ? "Календарь" : "Calendar" }
        if low.contains("billing") || low.contains("stripe") { return isRu ? "Биллинг" : "Billing" }
        if low.contains("read_file") || low.contains("read_symbol") { return isRu ? "Читаю файл" : "Read file" }
        if low.contains("edit_file") || low.contains("write_file") { return isRu ? "Правлю файл" : "Edit file" }
        if low.contains("grep") || low.contains("search_code") { return isRu ? "Поиск по коду" : "Code search" }
        if let range = clean.range(of: "__") {
            return String(clean[range.upperBound...]).replacingOccurrences(of: "_", with: " ")
        }
        return clean.replacingOccurrences(of: "_", with: " ")
    }

    static func parseSSEActivity(event: String, obj: [String: Any]) -> WatchTurnActivityEvent? {
        let ev = event.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        var out = WatchTurnActivityEvent()
        var hasContent = false

        if let p = (obj["phase"] as? String) ?? (obj["state"] as? String),
           !p.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            out.phase = p.trimmingCharacters(in: .whitespacesAndNewlines)
            hasContent = true
        }

        if ev == "guide" || (obj["kind"] as? String) == "guide" || (obj["type"] as? String) == "guide" {
            let raw = firstString(obj, keys: ["text", "comment", "commentary", "message", "guide", "summary"])
            let clean = cleanHumanCommentary(raw)
            if !clean.isEmpty {
                out.guideText = clean
                out.guidePhase = firstString(obj, keys: ["phase", "guide_kind", "kind"])
                hasContent = true
            }
            return hasContent ? out : nil
        }

        let embeddedGuide = firstString(obj, keys: ["guide_text", "guide_comment", "guide"])
        if !embeddedGuide.isEmpty {
            let clean = cleanHumanCommentary(embeddedGuide)
            if !clean.isEmpty {
                out.guideText = clean
                out.guidePhase = firstString(obj, keys: ["phase", "guide_kind"])
                hasContent = true
            }
        }

        if ev == "thinking" || ev == "thought" || ev == "reasoning" {
            let raw = firstString(obj, keys: ["text", "thought", "reasoning", "message", "content"])
            let clean = cleanHumanCommentary(raw)
            if !clean.isEmpty {
                out.thinkingText = clean
                hasContent = true
            }
            return hasContent ? out : nil
        }

        if ev == "progress" {
            let raw = firstString(obj, keys: ["message", "text", "summary", "label", "detail"])
            let clean = cleanHumanCommentary(raw)
            if !clean.isEmpty {
                out.stepId = nonEmptyOrNil(firstString(obj, keys: ["step_id", "id"]))
                out.stepLabel = clean
                out.stepOk = obj["ok"] as? Bool
                hasContent = true
            }
            return hasContent ? out : nil
        }

        if ev == "step_started" || ev == "step_finished" || ev == "step" {
            let stepId = nonEmptyOrNil(firstString(obj, keys: ["step_id", "id"]))
            let label = cleanHumanCommentary(firstString(obj, keys: ["title", "label", "step", "name", "message", "text"]))
            let summary = cleanHumanCommentary(firstString(obj, keys: ["summary", "result", "detail"]))
            let ok: Bool? = (obj["ok"] as? Bool) ?? (ev == "step_finished" ? (obj["error"] == nil) : nil)
            if !label.isEmpty || !summary.isEmpty || (ev == "step_finished" && stepId != nil) {
                out.stepId = stepId
                out.stepLabel = label.isEmpty ? (summary.isEmpty ? nil : summary) : label
                out.stepOk = ok
                hasContent = true
            }
            return hasContent ? out : nil
        }

        let toolName = firstString(obj, keys: ["tool", "tool_name", "function", "name"])
        if !toolName.isEmpty && (ev == "tool_call" || ev == "tool_result" || ev == "tool" || ev == "action" || ev == "status") {
            let ok: Bool? = (obj["ok"] as? Bool) ?? (ev == "tool_result" ? (obj["error"] == nil) : nil)
            let summary = cleanHumanCommentary(firstString(obj, keys: ["summary", "detail", "message", "reasoning"]))
            out.toolId = nonEmptyOrNil(firstString(obj, keys: ["call_id", "tool_call_id", "id"]))
            out.toolName = toolName
            out.toolSummary = summary.isEmpty ? nil : summary
            out.toolOk = ok
            hasContent = true
            return out
        }

        if ev == "status" {
            let thought = cleanHumanCommentary(firstString(obj, keys: ["thought", "reasoning"]))
            if !thought.isEmpty {
                out.thinkingText = thought
                hasContent = true
            }
        }

        return hasContent ? out : nil
    }

    private static func firstString(_ obj: [String: Any], keys: [String]) -> String {
        for key in keys {
            if let s = obj[key] as? String {
                let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { return trimmed }
            }
        }
        return ""
    }

    private static func nonEmptyOrNil(_ s: String) -> String? {
        s.isEmpty ? nil : s
    }
}

// MARK: - Full-Duplex WS /v1/voice/live Client for watchOS

struct WatchLiveVoiceReady: Sendable {
    let sessionId: String
    let conversationId: String?
    let ttsCodec: String
    let ttsSampleRate: Int
    let sttMode: String
}

struct WatchLiveVoiceTurnStart: Sendable {
    let turnSeq: Int
    let assistantMessageId: String
    let conversationId: String?
    let phase: String
}

struct WatchLiveVoiceTtsStart: Sendable {
    let turnSeq: Int
    let codec: String
    let sampleRate: Int
}

struct WatchLiveVoiceAudioFrame: Sendable {
    let turnSeq: Int
    let payload: Data
    let codec: String
    let sampleRate: Int
}

struct WatchLiveVoiceTurnDone: Sendable {
    let turnSeq: Int
    let cancelled: Bool
    let assistantMessageId: String?
    let finalText: String
    let error: String?
}

struct WatchLiveVoiceProgressEvent: Sendable {
    let turnSeq: Int
    let phase: String?
    let step: String?
    let text: String?
    let tool: String?
    let status: String?
}

struct WatchLiveVoiceHeartbeatEvent: Sendable {
    let turnSeq: Int
    let phase: String?
    let elapsedMs: Int?
}

/// Native `URLSessionWebSocketTask` client for Imperal Gateway's full-duplex `WS /v1/voice/live`.
/// Supports streaming 16 kHz mono PCM16 input, real-time `stt_partial`, `turn_start`, `text_delta`,
/// binary PCM16/MP3 TTS frames (`[uint32 BE turn_seq][audio]`), marathon `steer`/`progress`/`heartbeat`,
/// and instant `barge_in`.
@MainActor
final class WatchLiveVoiceWS {
    var onReady: ((WatchLiveVoiceReady) -> Void)?
    var onSttPartial: ((String, Int) -> Void)?
    var onSttFinal: ((String, Int, Bool) -> Void)?
    var onTurnStart: ((WatchLiveVoiceTurnStart) -> Void)?
    var onPhase: ((String, Int) -> Void)?
    var onSay: ((String, Int) -> Void)?
    var onProgress: ((WatchLiveVoiceProgressEvent) -> Void)?
    var onHeartbeat: ((WatchLiveVoiceHeartbeatEvent) -> Void)?
    var onSteerAck: ((String, Int) -> Void)?
    var onTextDelta: ((String, Int) -> Void)?
    var onTtsStart: ((WatchLiveVoiceTtsStart) -> Void)?
    var onAudioFrame: ((WatchLiveVoiceAudioFrame) -> Void)?
    var onTurnDone: ((WatchLiveVoiceTurnDone) -> Void)?
    var onError: ((String, String) -> Void)?
    var onDisconnect: ((Int?, String?) -> Void)?

    private var session: URLSession?
    private var task: URLSessionWebSocketTask?
    private var receiveLoopTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?
    private var readyContinuation: CheckedContinuation<WatchLiveVoiceReady, Error>?
    private var readyTimeoutTask: Task<Void, Never>?

    private(set) var isConnected: Bool = false
    private var currentCodec: String = "pcm16"
    private var currentSampleRate: Int = 24_000

    func connect(
        gatewayUrl: String,
        token: String,
        ticket: String? = nil,
        wsUrlOverride: String? = nil,
        wsPathOverride: String? = nil,
        conversationId: String?,
        voice: String?,
        mode: String? = "marathon",
        bargeInMode: String? = "steer",
        sessionId: String? = nil,
        timeoutSeconds: TimeInterval = 5.0
    ) async throws -> WatchLiveVoiceReady {
        disconnect(sendBye: false)

        guard let wsUrl = Self.buildWebSocketUrl(
            gatewayUrl: gatewayUrl,
            wsUrlOverride: wsUrlOverride,
            wsPathOverride: wsPathOverride,
            sessionId: sessionId
        ) else {
            throw WatchGatewayError.invalidUrl
        }

        let cleanTicket = (ticket ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var req = URLRequest(url: wsUrl)
        req.timeoutInterval = 120
        if !cleanTicket.isEmpty {
            // Canonical imperal-auth-v2 Live Voice WS auth: ticket in Sec-WebSocket-Protocol (NEVER in query string).
            let subprotocolHeader = "\(WatchConfig.voiceWsSubprotocolVersion), \(WatchConfig.voiceWsTicketSubprotocolPrefix)\(cleanTicket)"
            req.setValue(subprotocolHeader, forHTTPHeaderField: "Sec-WebSocket-Protocol")
            WatchGatewayClient.applyDeviceIdentityHeaders(&req)
        } else {
            req.setValue(WatchConfig.voiceWsSubprotocolVersion, forHTTPHeaderField: "Sec-WebSocket-Protocol")
            WatchGatewayClient.authorizeRequest(&req, token: token)
        }

        let cfg = URLSessionConfiguration.default
        cfg.waitsForConnectivity = false
        cfg.timeoutIntervalForRequest = 120
        cfg.timeoutIntervalForResource = 600
        let urlSession = URLSession(configuration: cfg)
        let wsTask = urlSession.webSocketTask(with: req)
        wsTask.maximumMessageSize = 8 * 1024 * 1024
        self.session = urlSession
        self.task = wsTask
        wsTask.resume()

        var hello: [String: Any] = [
            "type": "hello",
            "surface": WatchConfig.canonicalSurface,
            "voice_mode": "live",
        ]
        if let mode, !mode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            hello["mode"] = mode.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let bargeInMode, !bargeInMode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            hello["barge_in_mode"] = bargeInMode.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let cid = conversationId, !cid.isEmpty {
            hello["conversation_id"] = cid
        }
        if let voice, !voice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            hello["voice"] = voice.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let sid = sessionId?.trimmingCharacters(in: .whitespacesAndNewlines), !sid.isEmpty {
            hello["session_id"] = sid
        }
        if let data = try? JSONSerialization.data(withJSONObject: hello),
           let str = String(data: data, encoding: .utf8) {
            try await wsTask.send(.string(str))
        }

        startReceiveLoop(for: wsTask)

        return try await withCheckedThrowingContinuation { continuation in
            self.readyContinuation = continuation
            self.readyTimeoutTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(timeoutSeconds * 1_000_000_000))
                guard let self, !self.isConnected else { return }
                self.failReady(WatchGatewayError.timeout)
                self.disconnect(sendBye: false)
            }
        }
    }

    func sendPcm16(_ data: Data) {
        guard isConnected, let wsTask = task, !data.isEmpty else { return }
        wsTask.send(.data(data)) { _ in }
    }

    func sendUtteranceEnd() {
        sendJson(["type": "utterance_end"])
    }

    func sendBargeIn() {
        sendJson(["type": "barge_in"])
    }

    func sendText(_ text: String) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        sendJson(["type": "text", "text": clean])
    }

    func sendSteer(_ text: String) {
        let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        sendJson(["type": "steer", "text": clean])
    }

    func disconnect(sendBye: Bool = true) {
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        pingTask?.cancel()
        pingTask = nil
        failReady(CancellationError())
        receiveLoopTask?.cancel()
        receiveLoopTask = nil

        let wasTask = task
        task = nil
        isConnected = false

        if sendBye, let wsTask = wasTask {
            wsTask.send(.string("{\"type\":\"bye\"}")) { _ in }
        }
        wasTask?.cancel(with: .normalClosure, reason: nil)
        session?.invalidateAndCancel()
        session = nil
    }

    private func sendJson(_ payload: [String: Any]) {
        guard isConnected, let wsTask = task,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let str = String(data: data, encoding: .utf8) else {
            return
        }
        wsTask.send(.string(str)) { _ in }
    }

    private func failReady(_ error: Error) {
        readyTimeoutTask?.cancel()
        readyTimeoutTask = nil
        if let cont = readyContinuation {
            readyContinuation = nil
            cont.resume(throwing: error)
        }
    }

    private func startReceiveLoop(for wsTask: URLSessionWebSocketTask) {
        receiveLoopTask?.cancel()
        receiveLoopTask = Task { @MainActor [weak self] in
            guard let self else { return }
            while !Task.isCancelled && self.task === wsTask {
                do {
                    let message = try await wsTask.receive()
                    guard !Task.isCancelled && self.task === wsTask else { break }
                    switch message {
                    case .string(let text):
                        self.handleTextFrame(text)
                    case .data(let data):
                        self.handleBinaryFrame(data)
                    @unknown default:
                        break
                    }
                } catch {
                    if self.task === wsTask {
                        let wasConnected = self.isConnected
                        let rawCloseCode = wsTask.closeCode.rawValue
                        let closeCode: Int? = rawCloseCode != 0 ? rawCloseCode : nil
                        let closeReasonStr: String? = wsTask.closeReason.flatMap {
                            String(data: $0, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                        }
                        let detail = (closeReasonStr?.isEmpty == false ? closeReasonStr : nil) ?? error.localizedDescription
                        self.isConnected = false
                        self.task = nil
                        if !wasConnected {
                            if closeCode == 4401 {
                                self.failReady(WatchGatewayError.httpError(401, detail))
                            } else if closeCode == 4403 {
                                self.failReady(WatchGatewayError.httpError(403, detail))
                            } else {
                                self.failReady(error)
                            }
                        } else if !Task.isCancelled {
                            self.onDisconnect?(closeCode, detail)
                        }
                    }
                    break
                }
            }
        }
    }

    private func startPingLoop() {
        pingTask?.cancel()
        pingTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 10_000_000_000)
                guard !Task.isCancelled, let self, self.isConnected, let wsTask = self.task else { break }
                wsTask.sendPing { error in
                    if let error {
                        NSLog("[WebbeeWatch] WS native ping warning: %@", error.localizedDescription)
                    }
                }
                self.sendJson(["type": "ping"])
            }
        }
    }

    private func handleTextFrame(_ raw: String) {
        guard let data = raw.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return
        }
        let type = (msg["type"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let turnSeq = (msg["turn_seq"] as? Int) ?? Int(msg["turn_seq"] as? Double ?? 0)

        switch type {
        case "ready":
            readyTimeoutTask?.cancel()
            readyTimeoutTask = nil
            isConnected = true
            startPingLoop()
            currentCodec = (msg["tts_codec"] as? String) ?? "pcm16"
            currentSampleRate = (msg["tts_sample_rate"] as? Int) ?? 24_000
            let readyEvt = WatchLiveVoiceReady(
                sessionId: (msg["session_id"] as? String) ?? "",
                conversationId: msg["conversation_id"] as? String,
                ttsCodec: currentCodec,
                ttsSampleRate: currentSampleRate,
                sttMode: (msg["stt_mode"] as? String) ?? "stream"
            )
            if let cont = readyContinuation {
                readyContinuation = nil
                cont.resume(returning: readyEvt)
            }
            onReady?(readyEvt)

        case "stt_partial":
            if let text = msg["text"] as? String, !text.isEmpty {
                onSttPartial?(text, turnSeq)
            }

        case "stt_final":
            let text = (msg["text"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let steered = (msg["steered"] as? Bool) ?? false
            onSttFinal?(text, turnSeq, steered)
            if steered && !text.isEmpty {
                onSteerAck?(text, turnSeq)
            }

        case "steer_ack", "steered":
            let text = ((msg["text"] as? String) ?? (msg["message"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            onSteerAck?(text, turnSeq)

        case "turn_start":
            let evt = WatchLiveVoiceTurnStart(
                turnSeq: turnSeq,
                assistantMessageId: (msg["assistant_message_id"] as? String) ?? "",
                conversationId: msg["conversation_id"] as? String,
                phase: (msg["phase"] as? String) ?? "thinking"
            )
            onTurnStart?(evt)

        case "phase":
            if let phase = msg["phase"] as? String, !phase.isEmpty {
                onPhase?(phase, turnSeq)
            }

        case "progress":
            let phase = (msg["phase"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let step = (msg["step"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let rawText = (msg["text"] as? String)
                ?? (msg["message"] as? String)
                ?? (msg["summary"] as? String)
                ?? ""
            let cleanText = WatchTurnTextFormatter.cleanHumanCommentary(rawText)
            let tool = (msg["tool"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let status = (msg["status"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let phase, !phase.isEmpty {
                onPhase?(phase, turnSeq)
            }
            onProgress?(WatchLiveVoiceProgressEvent(
                turnSeq: turnSeq,
                phase: phase?.isEmpty == false ? phase : nil,
                step: step?.isEmpty == false ? step : nil,
                text: cleanText.isEmpty ? nil : cleanText,
                tool: tool?.isEmpty == false ? tool : nil,
                status: status?.isEmpty == false ? status : nil
            ))

        case "heartbeat":
            let phase = (msg["phase"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let elapsedMs = (msg["elapsed_ms"] as? Int) ?? (msg["elapsed_ms"] as? Double).map { Int($0) }
            if let phase, !phase.isEmpty {
                onPhase?(phase, turnSeq)
            }
            onHeartbeat?(WatchLiveVoiceHeartbeatEvent(
                turnSeq: turnSeq,
                phase: phase?.isEmpty == false ? phase : nil,
                elapsedMs: elapsedMs
            ))

        case "tool_call", "tool_result", "step_started", "step_finished", "status", "thinking":
            let phase = ((msg["phase"] as? String) ?? (msg["state"] as? String))?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let tool = ((msg["tool"] as? String) ?? (msg["tool_name"] as? String) ?? (msg["name"] as? String))?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let step = ((msg["step"] as? String) ?? (msg["title"] as? String) ?? (msg["label"] as? String))?
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let rawText = (msg["text"] as? String)
                ?? (msg["summary"] as? String)
                ?? (msg["message"] as? String)
                ?? (msg["detail"] as? String)
                ?? ""
            let cleanText = WatchTurnTextFormatter.cleanHumanCommentary(rawText)
            let status: String?
            if let explicit = msg["status"] as? String, !explicit.isEmpty {
                status = explicit
            } else if type == "tool_result" || type == "step_finished" {
                status = (msg["error"] == nil) ? "done" : "error"
            } else {
                status = nil
            }
            if let phase, !phase.isEmpty {
                onPhase?(phase, turnSeq)
            }
            onProgress?(WatchLiveVoiceProgressEvent(
                turnSeq: turnSeq,
                phase: phase?.isEmpty == false ? phase : (type == "thinking" ? "thinking" : "tools"),
                step: step?.isEmpty == false ? step : nil,
                text: cleanText.isEmpty ? nil : cleanText,
                tool: tool?.isEmpty == false ? tool : nil,
                status: status
            ))

        case "guide", "say":
            let rawSay = (msg["text"] as? String)
                ?? (msg["delta"] as? String)
                ?? (msg["content"] as? String)
                ?? (msg["message"] as? String)
                ?? ""
            let cleanSay = WatchTurnTextFormatter.cleanHumanCommentary(rawSay)
            if !cleanSay.isEmpty {
                onSay?(cleanSay, turnSeq)
            }

        case "text_delta":
            if let delta = msg["delta"] as? String, !delta.isEmpty {
                onTextDelta?(delta, turnSeq)
            }

        case "tts_start":
            currentCodec = (msg["codec"] as? String) ?? currentCodec
            currentSampleRate = (msg["sample_rate"] as? Int) ?? currentSampleRate
            onTtsStart?(WatchLiveVoiceTtsStart(
                turnSeq: turnSeq,
                codec: currentCodec,
                sampleRate: currentSampleRate
            ))

        case "turn_done":
            onTurnDone?(WatchLiveVoiceTurnDone(
                turnSeq: turnSeq,
                cancelled: (msg["cancelled"] as? Bool) ?? false,
                assistantMessageId: msg["assistant_message_id"] as? String,
                finalText: (msg["final_text"] as? String) ?? "",
                error: msg["error"] as? String
            ))

        case "error":
            let code = (msg["code"] as? String) ?? "ws_error"
            let message = (msg["message"] as? String) ?? "Live voice error"
            if !isConnected {
                failReady(WatchGatewayError.httpError(500, message))
            }
            onError?(code, message)

        default:
            break
        }
    }

    private func handleBinaryFrame(_ data: Data) {
        guard data.count > 4 else { return }
        let b0 = UInt32(data[data.startIndex])
        let b1 = UInt32(data[data.startIndex + 1])
        let b2 = UInt32(data[data.startIndex + 2])
        let b3 = UInt32(data[data.startIndex + 3])
        let turnSeq = Int((b0 << 24) | (b1 << 16) | (b2 << 8) | b3)
        let payload = data.subdata(in: (data.startIndex + 4)..<data.endIndex)
        guard !payload.isEmpty else { return }
        onAudioFrame?(WatchLiveVoiceAudioFrame(
            turnSeq: turnSeq,
            payload: payload,
            codec: currentCodec,
            sampleRate: currentSampleRate
        ))
    }

    static func buildWebSocketUrl(
        gatewayUrl: String,
        wsUrlOverride: String? = nil,
        wsPathOverride: String? = nil,
        sessionId: String? = nil
    ) -> URL? {
        let rawOverride = (wsUrlOverride ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let baseRaw: String
        if !rawOverride.isEmpty {
            baseRaw = rawOverride
        } else {
            baseRaw = WatchConfig.normalizedGatewayBase(gatewayUrl)
        }
        let base = baseRaw.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        let wsBase: String
        if base.hasPrefix("https://") {
            wsBase = "wss://" + base.dropFirst("https://".count)
        } else if base.hasPrefix("http://") {
            wsBase = "ws://" + base.dropFirst("http://".count)
        } else if base.hasPrefix("wss://") || base.hasPrefix("ws://") {
            wsBase = base
        } else {
            wsBase = "wss://" + base
        }

        let cleanPath: String
        if let p = wsPathOverride?.trimmingCharacters(in: .whitespacesAndNewlines), !p.isEmpty {
            cleanPath = p.hasPrefix("/") ? p : "/\(p)"
        } else {
            cleanPath = "/v1/voice/live"
        }

        let target: String
        if wsBase.contains("/v1/voice/live") {
            target = wsBase
        } else {
            target = "\(wsBase)\(cleanPath)"
        }
        guard var comps = URLComponents(string: target) else { return nil }
        // Strip any legacy `ticket` query parameter so secrets never appear in URLs or server logs.
        var queryItems = (comps.queryItems ?? []).filter { $0.name.lowercased() != "ticket" }
        if let sid = sessionId?.trimmingCharacters(in: .whitespacesAndNewlines), !sid.isEmpty {
            queryItems.removeAll { $0.name == "session_id" }
            queryItems.append(URLQueryItem(name: "session_id", value: sid))
        }
        comps.queryItems = queryItems.isEmpty ? nil : queryItems
        return comps.url
    }
}
