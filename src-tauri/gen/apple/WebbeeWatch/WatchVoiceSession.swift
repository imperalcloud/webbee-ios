import AVFoundation
import Combine
import Foundation
import WatchKit

enum WatchVoicePhase: Equatable {
    case idle
    case listening
    case transcribing
    case thinking
    case speaking
    case error(String)
}

/// Core Live Conversation engine for standalone WebbeeWatch:
/// - Primary path: full-duplex `WS /v1/voice/live` (streaming 16 kHz PCM16 mic + real-time `stt_partial`,
///   server-spoken Guide `opening`/`going` beats, streaming 24 kHz PCM16/MP3 TTS, instant `barge_in`)
///   paired with parallel read-only SSE `/v1/chat/turn/{id}/stream` for live Guide commentary & action steps.
/// - Resilient fallback: `AVAudioRecorder` -> `/v1/voice/stt` -> SSE `/v1/chat/send` + streaming sentence TTS
///   (with live Guide voice & takeover so voices never overlap).
@MainActor
final class WatchVoiceSession: NSObject, ObservableObject, AVAudioRecorderDelegate, WKExtendedRuntimeSessionDelegate {
    @Published var phase: WatchVoicePhase = .idle
    @Published var audioLevel: Float = 0.0
    @Published var lastUserText: String = ""
    @Published var lastReplyText: String = ""
    @Published var livePhaseLabel: String = ""
    @Published var currentGuideText: String = ""
    @Published var activityItems: [WatchActivityItem] = []
    @Published var isFullDuplexWS: Bool = false
    @Published var isMarathonWorking: Bool = false
    @Published var isSteeringMicActive: Bool = false
    @Published var queuedSteerText: String = ""
    @Published var conversationId: String? = nil
    @Published var turnCount: Int = 0

    let authStore: WatchAuthStore
    let settings: WatchSettingsStore

    private let gateway = WatchGatewayClient()
    private let speaker = WatchStreamingSpeaker()
    private let liveWS = WatchLiveVoiceWS()
    private let pcmMic = WatchPcmMicCapture()
    private var extendedSession: WKExtendedRuntimeSession?

    // Fallback HTTP/SSE recorder
    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var meterTimer: Timer?
    private var activeTask: Task<Void, Never>?
    private var replayTask: Task<Void, Never>?
    private var sseObserverTask: Task<Void, Never>?
    private var isStoppedManually = false

    // Active WS turn state
    private var wsTurnHasAudio = false
    private var wsTurnActive = false
    private var wsActiveTurnSeq: Int = 0
    private var wsActiveAssistantId: String? = nil
    private var wsActiveUserText: String = ""
    private var wsLastServerEventAt: Date = Date()
    private var wsTurnWatchdogTask: Task<Void, Never>?
    private var wsRecoveryTask: Task<Void, Never>?
    private var wsRecovering = false
    private var spokenGuideTexts = Set<String>()

    // Fallback VAD tracking for hands-free Live mode
    private var recordingStartedAt: Date = Date()
    private var speechDetected = false
    private var speechStartedAt: Date?
    private var lastSpeechAt: Date?
    private var noiseFloorDb: Float = -54.0
    private var noiseSampleCount: Int = 0
    private var lastTtsError: String?

    private let minSpeechPowerThresholdDb: Float = -46.0
    private let maxSpeechPowerThresholdDb: Float = -28.0
    private let speechMarginOverNoiseDb: Float = 8.5
    private let minSpeechSeconds: TimeInterval = 0.18
    private let maxUtteranceSeconds: TimeInterval = 35.0

    var isRu: Bool {
        settings.resolvedIsRu(syncedPhoneLanguage: authStore.language)
    }

    var mode: WatchVoiceMode {
        settings.mode
    }

    init(authStore: WatchAuthStore, settings: WatchSettingsStore) {
        self.authStore = authStore
        self.settings = settings
        super.init()
        configureSpeakerCallbacks()
        configureLiveWsCallbacks()
        configurePcmMicCallbacks()
    }

    private func configureSpeakerCallbacks() {
        speaker.onStartSpeaking = { [weak self] in
            guard let self else { return }
            self.lastTtsError = nil
            self.phase = .speaking
            self.playHaptic(.success)
        }
        speaker.onAudioLevel = { [weak self] level in
            guard let self else { return }
            if self.phase == .speaking {
                self.audioLevel = level
            }
        }
        speaker.onError = { [weak self] message in
            guard let self else { return }
            self.lastTtsError = message
        }
        speaker.onAllFinished = { [weak self] didSpeak in
            guard let self else { return }
            self.audioLevel = 0
            guard !self.isStoppedManually else {
                self.endKeepAliveSession()
                self.phase = .idle
                return
            }
            if !didSpeak, let ttsErr = self.lastTtsError, !ttsErr.isEmpty {
                self.endKeepAliveSession()
                self.phase = .error(ttsErr)
                self.playHaptic(.failure)
                return
            }
            if self.settings.mode == .live && (self.phase == .speaking || self.phase == .thinking) {
                self.startListening()
            } else if self.phase == .speaking || self.phase == .thinking {
                self.endKeepAliveSession()
                self.phase = .idle
            }
        }
    }

    private func configurePcmMicCallbacks() {
        pcmMic.onAudioLevel = { [weak self] level in
            guard let self, self.phase == .listening || self.isSteeringMicActive else { return }
            self.audioLevel = level
        }
        pcmMic.onPcm16Chunk = { [weak self] data in
            guard let self, (self.phase == .listening || self.isSteeringMicActive), self.liveWS.isConnected else { return }
            self.liveWS.sendPcm16(data)
        }
        pcmMic.onVadUtteranceEnd = { [weak self] in
            guard let self else { return }
            if self.isSteeringMicActive {
                self.commitWsSteerUtterance()
                return
            }
            guard self.phase == .listening, self.settings.mode == .live else { return }
            self.commitWsUtterance()
        }
    }

    private func configureLiveWsCallbacks() {
        liveWS.onReady = { [weak self] ready in
            guard let self else { return }
            self.isFullDuplexWS = true
            if let cid = ready.conversationId, !cid.isEmpty {
                self.conversationId = cid
            }
        }
        liveWS.onSttPartial = { [weak self] text, _ in
            guard let self, !self.isStoppedManually else { return }
            let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty {
                self.lastUserText = clean
            }
        }
        liveWS.onSttFinal = { [weak self] text, _, steered in
            guard let self, !self.isStoppedManually else { return }
            if steered {
                self.isSteeringMicActive = false
                if !text.isEmpty {
                    self.queuedSteerText = text
                    self.lastUserText = text
                    self.playHaptic(.click)
                }
                return
            }
            if text.isEmpty {
                if self.isSteeringMicActive {
                    self.isSteeringMicActive = false
                    return
                }
                self.wsTurnActive = false
                self.isMarathonWorking = false
                if self.settings.mode == .live {
                    self.startListening()
                } else {
                    self.phase = .idle
                }
                return
            }
            self.lastUserText = text
            self.wsActiveUserText = text
            self.wsActiveAssistantId = nil
            self.wsTurnActive = true
            self.wsLastServerEventAt = Date()
            self.phase = .thinking
            self.isMarathonWorking = true
            self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel("thinking", isRu: self.isRu)
            // Watchdog: if WS stalls after stt_final and never emits turn_start (common on tool turns like mail check),
            // automatically recover via HTTPS/SSE so the Watch never freezes showing only user's words.
            self.armWsTurnWatchdog(timeoutSeconds: 12.0)
        }
        liveWS.onTurnStart = { [weak self] evt in
            guard let self, !self.isStoppedManually else { return }
            self.wsTurnActive = true
            self.isMarathonWorking = true
            self.isSteeringMicActive = false
            self.queuedSteerText = ""
            self.wsActiveTurnSeq = evt.turnSeq
            self.wsActiveAssistantId = evt.assistantMessageId.isEmpty ? nil : evt.assistantMessageId
            self.wsTurnHasAudio = false
            self.wsLastServerEventAt = Date()
            self.lastReplyText = ""
            self.currentGuideText = ""
            self.activityItems = []
            self.spokenGuideTexts.removeAll()
            self.beginKeepAliveSession()
            if let cid = evt.conversationId, !cid.isEmpty {
                self.conversationId = cid
            }
            self.phase = .thinking
            self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel(evt.phase, isRu: self.isRu)
            if self.settings.autoSpeak {
                self.speaker.beginTurn(rate: self.settings.playbackSpeed)
            }
            self.armWsTurnWatchdog(timeoutSeconds: 30.0)
            if !evt.assistantMessageId.isEmpty {
                self.startParallelActivitySSE(assistantId: evt.assistantMessageId)
            }
        }
        liveWS.onPhase = { [weak self] phaseName, _ in
            guard let self, !self.isStoppedManually else { return }
            self.wsLastServerEventAt = Date()
            if !self.isSteeringMicActive {
                self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel(phaseName, isRu: self.isRu)
            }
        }
        liveWS.onProgress = { [weak self] evt in
            guard let self, !self.isStoppedManually else { return }
            self.wsLastServerEventAt = Date()
            self.beginKeepAliveSession()
            if let p = evt.phase, !p.isEmpty, !self.isSteeringMicActive {
                self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel(p, isRu: self.isRu)
            }
            if let txt = evt.text, !txt.isEmpty {
                self.currentGuideText = txt
            }
            let doneFlag: Bool? = evt.status == "done" ? true : (evt.status == "error" ? false : nil)
            if let tool = evt.tool, !tool.isEmpty {
                self.applyActivityEvent(WatchTurnActivityEvent(
                    phase: evt.phase,
                    toolId: "ws-tool-\(tool)",
                    toolName: tool,
                    toolSummary: evt.text,
                    toolOk: doneFlag
                ))
            } else if let step = evt.step, !step.isEmpty {
                self.applyActivityEvent(WatchTurnActivityEvent(
                    phase: evt.phase,
                    stepId: "ws-step-\(step)",
                    stepLabel: evt.text ?? step,
                    stepOk: doneFlag
                ))
            }
        }
        liveWS.onHeartbeat = { [weak self] evt in
            guard let self, !self.isStoppedManually else { return }
            self.wsLastServerEventAt = Date()
            self.beginKeepAliveSession()
            if let p = evt.phase, !p.isEmpty, !self.isSteeringMicActive {
                self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel(p, isRu: self.isRu)
            }
        }
        liveWS.onSteerAck = { [weak self] text, _ in
            guard let self, !self.isStoppedManually else { return }
            self.isSteeringMicActive = false
            if !text.isEmpty {
                self.queuedSteerText = text
                let already = self.activityItems.contains { $0.kind == .guide && $0.label == text }
                if !already {
                    self.appendActivityItem(WatchActivityItem(
                        id: "steer-\(self.activityItems.count)-\(text.hashValue)",
                        kind: .guide,
                        label: text,
                        detail: self.isRu ? "Уточнение принято" : "Follow-up queued",
                        ok: true
                    ))
                }
                self.playHaptic(.click)
            }
        }
        liveWS.onSay = { [weak self] sayText, _ in
            guard let self, !self.isStoppedManually else { return }
            self.wsLastServerEventAt = Date()
            self.currentGuideText = sayText
            if self.lastReplyText.isEmpty {
                self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel("speaking", isRu: self.isRu)
            }
        }
        liveWS.onTextDelta = { [weak self] delta, _ in
            guard let self, !self.isStoppedManually else { return }
            self.wsLastServerEventAt = Date()
            self.lastReplyText += delta
        }
        liveWS.onTtsStart = { [weak self] _ in
            guard let self, !self.isStoppedManually else { return }
            self.wsLastServerEventAt = Date()
            if self.settings.autoSpeak && !self.wsTurnHasAudio {
                self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel("speaking", isRu: self.isRu)
            }
        }
        liveWS.onAudioFrame = { [weak self] frame in
            guard let self, self.settings.autoSpeak, !self.isStoppedManually else { return }
            guard self.wsActiveTurnSeq == 0 || frame.turnSeq == self.wsActiveTurnSeq else { return }
            self.wsLastServerEventAt = Date()
            self.wsTurnHasAudio = true
            if frame.codec.lowercased().contains("pcm") {
                self.speaker.enqueuePcm16(frame.payload, sampleRate: Double(frame.sampleRate))
            } else {
                self.speaker.enqueueAudioData(frame.payload)
            }
        }
        liveWS.onTurnDone = { [weak self] evt in
            guard let self else { return }
            self.cancelWsTurnWatchdog()
            self.sseObserverTask?.cancel()
            self.sseObserverTask = nil
            self.wsTurnActive = false
            self.wsActiveAssistantId = nil
            self.wsActiveUserText = ""
            self.isMarathonWorking = false
            if self.isSteeringMicActive {
                self.pcmMic.stop()
                self.isSteeringMicActive = false
            }
            self.queuedSteerText = ""
            if self.isStoppedManually || evt.cancelled || self.wsRecovering {
                return
            }
            if let err = evt.error, !err.isEmpty {
                self.speaker.interrupt()
                self.phase = .error(err)
                self.playHaptic(.failure)
                return
            }
            if !evt.finalText.isEmpty {
                self.lastReplyText = evt.finalText
            }
            self.turnCount += 1
            self.livePhaseLabel = ""

            if self.settings.autoSpeak {
                if self.wsTurnHasAudio {
                    self.speaker.markInputComplete()
                } else if !self.lastReplyText.isEmpty {
                    // Safety net: WS returned final text without audio frames
                    self.speakReplyViaHttpFallback(text: self.lastReplyText, turnId: evt.assistantMessageId)
                } else {
                    self.finishTurnWithoutSpeech()
                }
            } else {
                self.finishTurnWithoutSpeech()
            }
        }
        liveWS.onError = { [weak self] _, message in
            guard let self, !self.isStoppedManually else { return }
            NSLog("[WebbeeWatch] WS live error: %@", message)
            if self.wsTurnActive && !self.wsRecovering {
                let pendingAssist = self.wsActiveAssistantId
                let pendingText = self.wsActiveUserText.isEmpty ? self.lastUserText : self.wsActiveUserText
                if (pendingAssist != nil && !pendingAssist!.isEmpty) || !pendingText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    NSLog("[WebbeeWatch] WS error mid-turn -> recovering reply over HTTPS/SSE")
                    self.triggerWsTurnRecovery(assistantId: pendingAssist, fallbackUserText: pendingText)
                    return
                }
                self.cancelWsTurnWatchdog()
                self.wsTurnActive = false
                self.isMarathonWorking = false
                self.isSteeringMicActive = false
                self.queuedSteerText = ""
                self.sseObserverTask?.cancel()
                self.sseObserverTask = nil
                self.speaker.interrupt()
                self.phase = .error(message)
                self.playHaptic(.failure)
            }
        }
        liveWS.onDisconnect = { [weak self] closeCode, reason in
            guard let self else { return }
            let wasTurnInFlight = self.wsTurnActive || self.phase == .thinking || self.phase == .transcribing
            let pendingAssist = self.wsActiveAssistantId
            let pendingText = self.wsActiveUserText.isEmpty ? self.lastUserText : self.wsActiveUserText

            self.isFullDuplexWS = false
            self.isSteeringMicActive = false
            self.queuedSteerText = ""
            if let reason {
                NSLog("[WebbeeWatch] WS live disconnected (code=%d): %@", closeCode ?? 0, reason)
            }
            if closeCode == 4401 || closeCode == 4403 {
                self.cancelWsTurnWatchdog()
                self.wsTurnActive = false
                self.isMarathonWorking = false
                self.wsActiveAssistantId = nil
                self.wsActiveUserText = ""
                self.sseObserverTask?.cancel()
                self.sseObserverTask = nil
                self.pcmMic.stop()
                self.speaker.interrupt()
                self.endKeepAliveSession()
                let msg = closeCode == 4401
                    ? (self.isRu ? "Сессия истекла или отозвана (4401)" : "Session expired or revoked (4401)")
                    : (self.isRu ? "Нет доступа к голосу (4403)" : "Voice access forbidden (4403)")
                self.phase = .error(msg)
                self.playHaptic(.failure)
                if closeCode == 4401 {
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        if await self.authStore.ensureFreshAccessToken(force: true) == nil {
                            self.authStore.handleTerminalAuthRevocation(reason: msg)
                        }
                    }
                }
                return
            }
            if wasTurnInFlight && !self.isStoppedManually && !self.wsRecovering {
                self.pcmMic.stop()
                if (pendingAssist != nil && !pendingAssist!.isEmpty) || !pendingText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    NSLog("[WebbeeWatch] WS dropped mid-turn (phase=%@) -> seamless HTTPS/SSE recovery", String(describing: self.phase))
                    self.triggerWsTurnRecovery(assistantId: pendingAssist, fallbackUserText: pendingText)
                    return
                }
                self.cancelWsTurnWatchdog()
                self.wsTurnActive = false
                self.isMarathonWorking = false
                if self.settings.mode == .live {
                    self.beginFallbackRecording()
                } else {
                    self.phase = .idle
                }
                return
            }
            self.isMarathonWorking = false
            if self.phase == .listening && !self.isStoppedManually {
                self.pcmMic.stop()
                self.beginFallbackRecording()
            }
        }
    }

    private func finishTurnWithoutSpeech() {
        playHaptic(.success)
        if settings.mode == .live && !isStoppedManually {
            startListening()
        } else {
            endKeepAliveSession()
            phase = .idle
        }
    }

    // MARK: - Watch Keep-Alive (WKExtendedRuntimeSession prevents wrist-lock / suspend mid-turn)

    private func beginKeepAliveSession() {
        if let existing = extendedSession,
           existing.state == .running || existing.state == .scheduled {
            return
        }
        let session = WKExtendedRuntimeSession()
        session.delegate = self
        extendedSession = session
        session.start()
    }

    private func endKeepAliveSession() {
        if let existing = extendedSession {
            existing.delegate = nil
            if existing.state == .running || existing.state == .scheduled {
                existing.invalidate()
            }
            extendedSession = nil
        }
    }

    nonisolated func extendedRuntimeSessionDidStart(_ extendedRuntimeSession: WKExtendedRuntimeSession) {
        NSLog("[WebbeeWatch] WKExtendedRuntimeSession started — screen/audio keep-alive active")
    }

    nonisolated func extendedRuntimeSessionWillExpire(_ extendedRuntimeSession: WKExtendedRuntimeSession) {
        NSLog("[WebbeeWatch] WKExtendedRuntimeSession expiring")
        Task { @MainActor [weak self] in
            guard let self else { return }
            if self.extendedSession === extendedRuntimeSession {
                self.extendedSession = nil
            }
            if !self.isStoppedManually && self.phase != .idle {
                self.beginKeepAliveSession()
            }
        }
    }

    nonisolated func extendedRuntimeSession(
        _ extendedRuntimeSession: WKExtendedRuntimeSession,
        didInvalidateWith reason: WKExtendedRuntimeSessionInvalidationReason,
        error: (any Error)?
    ) {
        NSLog("[WebbeeWatch] WKExtendedRuntimeSession invalidated reason=%d err=%@", reason.rawValue, error?.localizedDescription ?? "none")
        Task { @MainActor [weak self] in
            guard let self else { return }
            if self.extendedSession === extendedRuntimeSession {
                self.extendedSession = nil
            }
        }
    }

    private func playHaptic(_ type: WKHapticType) {
        guard settings.hapticsEnabled else { return }
        WKInterfaceDevice.current().play(type)
    }

    private func cancelWsTurnWatchdog() {
        wsTurnWatchdogTask?.cancel()
        wsTurnWatchdogTask = nil
    }

    /// Watches an active WS turn; if the WebSocket goes silent during a long tool turn (e.g. checking email)
    /// or fails to emit `turn_start` after `stt_final`, seamlessly hands over to HTTPS SSE recovery.
    private func armWsTurnWatchdog(timeoutSeconds: TimeInterval) {
        cancelWsTurnWatchdog()
        wsLastServerEventAt = Date()
        wsTurnWatchdogTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                guard let self, !Task.isCancelled else { return }
                guard !self.isStoppedManually, self.wsTurnActive, !self.wsRecovering else { return }
                let silentFor = Date().timeIntervalSince(self.wsLastServerEventAt)
                if silentFor >= timeoutSeconds {
                    let assist = self.wsActiveAssistantId
                    let userText = self.wsActiveUserText.isEmpty ? self.lastUserText : self.wsActiveUserText
                    NSLog("[WebbeeWatch] WS turn silent for %.1fs (assist=%@) -> triggering HTTPS/SSE recovery", silentFor, assist ?? "nil")
                    if (assist != nil && !assist!.isEmpty) || !userText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        self.triggerWsTurnRecovery(assistantId: assist, fallbackUserText: userText)
                    } else {
                        self.wsTurnActive = false
                        self.isMarathonWorking = false
                        if self.settings.mode == .live {
                            self.beginFallbackRecording()
                        } else {
                            self.phase = .idle
                        }
                    }
                    return
                }
            }
        }
    }

    /// Seamless HTTPS/SSE fallback when WS `/v1/voice/live` drops or stalls mid-turn (e.g. during mail/tool checks).
    private func triggerWsTurnRecovery(assistantId: String?, fallbackUserText: String) {
        guard !wsRecovering, !isStoppedManually else { return }
        wsRecovering = true
        cancelWsTurnWatchdog()
        sseObserverTask?.cancel()
        sseObserverTask = nil
        wsRecoveryTask?.cancel()

        // Disconnect stale WS so its late frames never clash with our HTTPS recovery
        liveWS.disconnect(sendBye: false)
        isFullDuplexWS = false
        wsTurnActive = false
        isMarathonWorking = true
        phase = .thinking
        livePhaseLabel = isRu ? "Получаю ответ…" : "Fetching reply…"

        let gatewayUrl = authStore.gatewayUrl
        let currentConvId = conversationId
        let selectedVoice = settings.voiceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let shouldSpeak = settings.autoSpeak
        let rate = settings.playbackSpeed
        let cleanText = fallbackUserText.trimmingCharacters(in: .whitespacesAndNewlines)

        wsRecoveryTask = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                self.wsRecovering = false
                self.isMarathonWorking = false
                self.wsActiveAssistantId = nil
                self.wsActiveUserText = ""
            }
            do {
                guard let initialToken = await self.authStore.ensureFreshAccessToken(force: false),
                      !initialToken.isEmpty else {
                    self.phase = .error(self.isRu ? "Нужен вход" : "Sign in required")
                    self.playHaptic(.failure)
                    return
                }
                let refreshCallback: @Sendable () async -> String? = { [weak self] in
                    guard let self else { return nil }
                    return await self.authStore.ensureFreshAccessToken(force: true)
                }

                var accumulator = WatchSentenceAccumulator()
                var activeTurnId: String? = assistantId
                var mainAnswerStarted = false
                if shouldSpeak {
                    self.speaker.beginTurn(rate: rate)
                    self.speaker.warmUpPlaybackSession()
                    self.lastTtsError = nil
                }

                let enqueueSentence: (String) -> Void = { [weak self] sentence in
                    guard let self, shouldSpeak, !self.isStoppedManually else { return }
                    let turnIdSnapshot = activeTurnId
                    self.speaker.enqueue(text: sentence) { [weak self, gateway = self.gateway] chunkText in
                        guard let self, let ttsToken = await self.authStore.ensureFreshAccessToken(force: false) else {
                            return nil
                        }
                        do {
                            return try await gateway.speakText(
                                text: chunkText,
                                token: ttsToken,
                                gatewayUrl: gatewayUrl,
                                voice: selectedVoice.isEmpty ? nil : selectedVoice,
                                mode: "live",
                                stream: true,
                                turnId: turnIdSnapshot,
                                onRefreshToken: refreshCallback
                            )
                        } catch {
                            await MainActor.run { [weak self] in
                                self?.lastTtsError = error.localizedDescription
                            }
                            return nil
                        }
                    }
                }

                let onPartial: @Sendable (String) -> Void = { [weak self] partial in
                    Task { @MainActor [weak self] in
                        guard let self, !self.isStoppedManually else { return }
                        self.lastReplyText = partial
                        if shouldSpeak {
                            let readySentences = accumulator.consume(fullText: partial, isFinal: false)
                            if !readySentences.isEmpty {
                                if !mainAnswerStarted {
                                    mainAnswerStarted = true
                                    self.speaker.stopQueuedSpeechForTakeover()
                                }
                                for sentence in readySentences {
                                    enqueueSentence(sentence)
                                }
                            }
                        }
                    }
                }

                let onActivity: @Sendable (WatchTurnActivityEvent) -> Void = { [weak self] actEvt in
                    Task { @MainActor [weak self] in
                        guard let self, !self.isStoppedManually else { return }
                        self.applyActivityEvent(actEvt)
                        if shouldSpeak && !mainAnswerStarted,
                           let spokenBeat = actEvt.sayText ?? actEvt.guideText,
                           !spokenBeat.isEmpty,
                           !self.spokenGuideTexts.contains(spokenBeat) {
                            self.spokenGuideTexts.insert(spokenBeat)
                            enqueueSentence(spokenBeat)
                        }
                    }
                }

                let reply: WatchChatReply
                if let aid = assistantId, !aid.isEmpty {
                    reply = try await self.gateway.recoverTurnReply(
                        assistantId: aid,
                        conversationId: currentConvId,
                        token: initialToken,
                        gatewayUrl: gatewayUrl,
                        onRefreshToken: refreshCallback,
                        onPartialUpdate: onPartial,
                        onActivityEvent: onActivity
                    )
                } else {
                    guard !cleanText.isEmpty else {
                        self.finishTurnWithoutSpeech()
                        return
                    }
                    reply = try await self.gateway.sendAndStreamReply(
                        text: cleanText,
                        conversationId: currentConvId,
                        token: initialToken,
                        gatewayUrl: gatewayUrl,
                        onRefreshToken: refreshCallback,
                        onTurnCreated: { [weak self] cid, newAssistId in
                            Task { @MainActor [weak self] in
                                guard let self else { return }
                                if let cid, !cid.isEmpty { self.conversationId = cid }
                                activeTurnId = newAssistId
                            }
                        },
                        onPartialUpdate: onPartial,
                        onActivityEvent: onActivity
                    )
                }
                try Task.checkCancellation()

                if let cid = reply.conversationId, !cid.isEmpty {
                    self.conversationId = cid
                }
                if let aid = reply.assistantMessageId, !aid.isEmpty {
                    activeTurnId = aid
                }
                self.lastReplyText = reply.text
                self.turnCount += 1
                self.livePhaseLabel = ""

                if shouldSpeak {
                    let tailSentences = accumulator.consume(fullText: reply.text, isFinal: true)
                    if !tailSentences.isEmpty && !mainAnswerStarted {
                        mainAnswerStarted = true
                        self.speaker.stopQueuedSpeechForTakeover()
                    }
                    for sentence in tailSentences {
                        enqueueSentence(sentence)
                    }
                    self.speaker.markInputComplete()
                } else {
                    self.finishTurnWithoutSpeech()
                }
            } catch is CancellationError {
                self.speaker.interrupt()
                self.endKeepAliveSession()
                self.phase = .idle
            } catch {
                self.speaker.interrupt()
                self.endKeepAliveSession()
                self.phase = .error(error.localizedDescription)
                self.playHaptic(.failure)
            }
        }
    }

    // MARK: - Parallel SSE Observer (Guide commentary + live action steps)

    private func startParallelActivitySSE(assistantId: String) {
        sseObserverTask?.cancel()
        let gw = authStore.gatewayUrl
        sseObserverTask = Task { [weak self] in
            guard let self else { return }
            guard let token = await self.authStore.ensureFreshAccessToken(force: false), !token.isEmpty else {
                return
            }
            let refreshCb: @Sendable () async -> String? = { [weak self] in
                guard let self else { return nil }
                return await self.authStore.ensureFreshAccessToken(force: true)
            }
            // Note: WS /v1/voice/live already speaks Guide opening/going beats inside WS binary audio,
            // so this parallel SSE observer updates Watch UI only (zero duplicate speech), and acts as
            // a live safety net if WS fails to deliver `turn_done` after the tool finishes.
            await self.gateway.observeTurnActivitySSE(
                assistantId: assistantId,
                token: token,
                gatewayUrl: gw,
                onRefreshToken: refreshCb,
                onActivity: { [weak self] evt in
                    Task { @MainActor [weak self] in
                        guard let self else { return }
                        self.wsLastServerEventAt = Date()
                        self.applyActivityEvent(evt)
                    }
                },
                onDoneText: { [weak self] finalText in
                    Task { @MainActor [weak self] in
                        guard let self, !self.isStoppedManually else { return }
                        // Give WS 2.5s to deliver its own audio + turn_done cleanly; if it doesn't, finish & speak via HTTP TTS.
                        try? await Task.sleep(nanoseconds: 2_500_000_000)
                        guard !Task.isCancelled, !self.isStoppedManually, self.wsTurnActive, !self.wsRecovering,
                              self.wsActiveAssistantId == assistantId else {
                            return
                        }
                        NSLog("[WebbeeWatch] Parallel SSE saw done while WS stayed open without turn_done -> completing turn via HTTP TTS")
                        self.cancelWsTurnWatchdog()
                        self.wsTurnActive = false
                        self.wsActiveAssistantId = nil
                        self.wsActiveUserText = ""
                        self.isMarathonWorking = false
                        self.lastReplyText = finalText
                        self.turnCount += 1
                        self.livePhaseLabel = ""
                        if self.settings.autoSpeak {
                            self.speakReplyViaHttpFallback(text: finalText, turnId: assistantId)
                        } else {
                            self.finishTurnWithoutSpeech()
                        }
                    }
                }
            )
        }
    }

    private func applyActivityEvent(_ evt: WatchTurnActivityEvent) {
        guard !isStoppedManually else { return }
        if let p = evt.phase, !p.isEmpty {
            livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel(p, isRu: isRu)
        }
        if let g = evt.guideText, !g.isEmpty {
            currentGuideText = g
            let alreadyExists = activityItems.contains { $0.kind == .guide && $0.label == g }
            if !alreadyExists {
                appendActivityItem(WatchActivityItem(
                    id: "guide-\(activityItems.count)-\(g.hashValue)",
                    kind: .guide,
                    label: g,
                    detail: evt.guidePhase,
                    ok: true
                ))
            }
        }
        if let say = evt.sayText, !say.isEmpty {
            currentGuideText = say
            let alreadyExists = activityItems.contains { $0.kind == .guide && $0.label == say }
            if !alreadyExists {
                appendActivityItem(WatchActivityItem(
                    id: "say-\(activityItems.count)-\(say.hashValue)",
                    kind: .guide,
                    label: say,
                    detail: "say",
                    ok: true
                ))
            }
        }
        if let th = evt.thinkingText, !th.isEmpty {
            let clean = String(th.prefix(110))
            if let last = activityItems.last, last.kind == .thinking && last.label == clean {
                return
            }
            appendActivityItem(WatchActivityItem(
                id: "think-\(activityItems.count)-\(clean.hashValue)",
                kind: .thinking,
                label: clean,
                detail: nil,
                ok: true
            ))
        }
        if let stepLabel = evt.stepLabel ?? (evt.stepId != nil ? "" : nil) {
            let sid = evt.stepId ?? "step-\(activityItems.count)"
            if let idx = activityItems.firstIndex(where: { $0.id == sid }) {
                if !stepLabel.isEmpty { activityItems[idx].label = stepLabel }
                if let ok = evt.stepOk { activityItems[idx].ok = ok }
            } else if !stepLabel.isEmpty {
                appendActivityItem(WatchActivityItem(
                    id: sid,
                    kind: .step,
                    label: stepLabel,
                    detail: nil,
                    ok: evt.stepOk
                ))
            }
        }
        if let toolName = evt.toolName, !toolName.isEmpty {
            let tid = evt.toolId ?? "tool-\(toolName)-\(activityItems.count)"
            let display = WatchTurnTextFormatter.formatToolDisplayName(toolName, isRu: isRu)
            if let idx = activityItems.firstIndex(where: { $0.id == tid }) {
                if let ok = evt.toolOk { activityItems[idx].ok = ok }
                if let summary = evt.toolSummary, !summary.isEmpty {
                    activityItems[idx].detail = summary
                }
            } else {
                appendActivityItem(WatchActivityItem(
                    id: tid,
                    kind: .tool,
                    label: display,
                    detail: evt.toolSummary,
                    ok: evt.toolOk
                ))
            }
        }
    }

    private func appendActivityItem(_ item: WatchActivityItem) {
        activityItems.append(item)
        if activityItems.count > 10 {
            activityItems.removeFirst(activityItems.count - 10)
        }
    }

    // MARK: - User Actions

    func togglePrimaryAction() {
        switch phase {
        case .idle, .error:
            startListening()
        case .listening:
            if settings.mode == .live {
                stopAll()
            } else {
                if isFullDuplexWS && liveWS.isConnected {
                    commitWsUtterance()
                } else {
                    finishFallbackRecordingAndProcess()
                }
            }
        case .thinking:
            if isFullDuplexWS && liveWS.isConnected && wsTurnActive {
                toggleFollowUpQuestion()
            } else {
                stopAll()
            }
        case .transcribing, .speaking:
            stopAll()
        }
    }

    /// Streams a non-cancelling follow-up question into the active marathon task over WS `/v1/voice/live`.
    func toggleFollowUpQuestion() {
        guard isFullDuplexWS && liveWS.isConnected && wsTurnActive else { return }
        if isSteeringMicActive {
            commitWsSteerUtterance()
            return
        }
        do {
            beginKeepAliveSession()
            try pcmMic.start(
                liveMode: true,
                silenceSeconds: settings.vadPause.silenceSeconds
            )
            isSteeringMicActive = true
            audioLevel = 0.08
            livePhaseLabel = isRu ? "Слушаю уточнение…" : "Listening for follow-up…"
            playHaptic(.start)
        } catch {
            NSLog("[WebbeeWatch] toggleFollowUpQuestion mic error: %@", error.localizedDescription)
            isSteeringMicActive = false
            playHaptic(.failure)
        }
    }

    private func commitWsSteerUtterance() {
        pcmMic.stop()
        isSteeringMicActive = false
        audioLevel = 0
        livePhaseLabel = isRu ? "Передаю уточнение…" : "Sending follow-up…"
        liveWS.sendUtteranceEnd()
    }

    func setMode(_ newMode: WatchVoiceMode) {
        settings.mode = newMode
        playHaptic(.click)
    }

    @discardableResult
    func cyclePlaybackSpeed() -> Double {
        let next = settings.cyclePlaybackSpeed()
        speaker.updatePlaybackRate(next)
        playHaptic(.click)
        return next
    }

    func updatePlaybackSpeed(_ speed: Double) {
        settings.playbackSpeed = WatchSettingsStore.clampSpeed(speed)
        speaker.updatePlaybackRate(settings.playbackSpeed)
    }

    func startNewConversation() {
        stopAll(playStopHaptic: false)
        conversationId = nil
        lastUserText = ""
        lastReplyText = ""
        currentGuideText = ""
        livePhaseLabel = ""
        activityItems = []
        turnCount = 0
        playHaptic(.click)
    }

    func stopAll(playStopHaptic: Bool = true) {
        isStoppedManually = true
        if wsTurnActive && liveWS.isConnected {
            liveWS.sendBargeIn()
        }
        wsTurnActive = false
        wsActiveAssistantId = nil
        wsActiveUserText = ""
        wsRecovering = false
        cancelWsTurnWatchdog()
        wsRecoveryTask?.cancel()
        wsRecoveryTask = nil
        isMarathonWorking = false
        isSteeringMicActive = false
        queuedSteerText = ""
        activeTask?.cancel()
        activeTask = nil
        replayTask?.cancel()
        replayTask = nil
        sseObserverTask?.cancel()
        sseObserverTask = nil
        pcmMic.stop()
        liveWS.disconnect(sendBye: true)
        isFullDuplexWS = false
        stopMeterTimer()
        if let rec = recorder {
            rec.stop()
            rec.deleteRecording()
            recorder = nil
        }
        cleanupTempRecording()
        speaker.interrupt()
        endKeepAliveSession()
        audioLevel = 0
        livePhaseLabel = ""
        phase = .idle
        if playStopHaptic {
            playHaptic(.stop)
        }
    }

    func loadAvailableVoices(force: Bool = false) async {
        guard authStore.isAuthenticated else { return }
        if !force && !settings.availableVoices.isEmpty { return }
        settings.isLoadingVoices = true
        defer { settings.isLoadingVoices = false }

        guard let token = await authStore.ensureFreshAccessToken(force: false), !token.isEmpty else {
            return
        }
        let gw = authStore.gatewayUrl
        let refreshCb: @Sendable () async -> String? = { [weak self] in
            guard let self else { return nil }
            return await self.authStore.ensureFreshAccessToken(force: true)
        }
        let voices = await gateway.fetchVoices(
            token: token,
            gatewayUrl: gw,
            onRefreshToken: refreshCb
        )
        if !voices.isEmpty {
            settings.availableVoices = voices
        }
    }

    func replayLastReply() {
        let text = lastReplyText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, authStore.isAuthenticated else { return }
        stopAll(playStopHaptic: false)
        isStoppedManually = false
        phase = .thinking
        speakReplyViaHttpFallback(text: text, turnId: nil)
    }

    private func speakReplyViaHttpFallback(text: String, turnId: String?) {
        let gw = authStore.gatewayUrl
        let selectedVoice = settings.voiceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let rate = settings.playbackSpeed

        speaker.beginTurn(rate: rate)
        lastTtsError = nil
        replayTask?.cancel()
        replayTask = Task { [weak self] in
            guard let self else { return }
            guard let token = await self.authStore.ensureFreshAccessToken(force: false), !token.isEmpty else {
                self.phase = .error(self.isRu ? "Нужен вход" : "Sign in required")
                return
            }
            let refreshCb: @Sendable () async -> String? = { [weak self] in
                guard let self else { return nil }
                return await self.authStore.ensureFreshAccessToken(force: true)
            }
            self.speaker.enqueue(text: text) { [weak self, gateway = self.gateway] chunkText in
                do {
                    return try await gateway.speakText(
                        text: chunkText,
                        token: token,
                        gatewayUrl: gw,
                        voice: selectedVoice.isEmpty ? nil : selectedVoice,
                        mode: "live",
                        stream: true,
                        turnId: turnId,
                        onRefreshToken: refreshCb
                    )
                } catch {
                    await MainActor.run { [weak self] in
                        self?.lastTtsError = error.localizedDescription
                    }
                    return nil
                }
            }
            self.speaker.markInputComplete()
        }
    }

    // MARK: - Listening Entrypoint (Full-Duplex WS Primary -> Recorder Fallback)

    func startListening() {
        guard authStore.isAuthenticated else {
            phase = .error(isRu ? "Войди в Webbee" : "Sign in first")
            playHaptic(.failure)
            return
        }

        isStoppedManually = false
        beginKeepAliveSession()
        speaker.interrupt()
        replayTask?.cancel()
        replayTask = nil
        activeTask?.cancel()
        activeTask = nil
        sseObserverTask?.cancel()
        sseObserverTask = nil

        let session = AVAudioSession.sharedInstance()
        session.requestRecordPermission { [weak self] granted in
            Task { @MainActor [weak self] in
                guard let self, !self.isStoppedManually else { return }
                if !granted {
                    self.phase = .error(self.isRu ? "Нужен доступ к микрофону" : "Mic access required")
                    self.playHaptic(.failure)
                    return
                }
                self.beginPreferredListening()
            }
        }
    }

    private func beginPreferredListening() {
        // Fast path: reuse already-open full-duplex WS connection between live turns
        if liveWS.isConnected {
            startWsMicCapture()
            return
        }

        phase = .thinking
        livePhaseLabel = isRu ? "Подключаю Live…" : "Connecting Live…"

        let gw = authStore.gatewayUrl
        let currentConvId = conversationId
        let selectedVoice = settings.voiceId.trimmingCharacters(in: .whitespacesAndNewlines)

        activeTask = Task { [weak self] in
            guard let self else { return }
            guard let token = await self.authStore.ensureFreshAccessToken(force: false), !token.isEmpty else {
                self.phase = .error(self.isRu ? "Нужен вход" : "Sign in required")
                self.playHaptic(.failure)
                return
            }
            let refreshCb: @Sendable () async -> String? = { [weak self] in
                guard let self else { return nil }
                return await self.authStore.ensureFreshAccessToken(force: true)
            }

            do {
                let ticketInfo = try? await self.gateway.createVoiceLiveTicket(
                    token: token,
                    gatewayUrl: gw,
                    onRefreshToken: refreshCb
                )
                try Task.checkCancellation()
                let ready = try await self.liveWS.connect(
                    gatewayUrl: gw,
                    token: token,
                    ticket: ticketInfo?.ticket,
                    wsUrlOverride: ticketInfo?.wsUrl,
                    wsPathOverride: ticketInfo?.wsPath,
                    conversationId: currentConvId,
                    voice: selectedVoice.isEmpty ? nil : selectedVoice,
                    mode: "marathon",
                    bargeInMode: "steer",
                    timeoutSeconds: 4.5
                )
                try Task.checkCancellation()
                guard !self.isStoppedManually else {
                    self.liveWS.disconnect(sendBye: true)
                    return
                }
                self.isFullDuplexWS = true
                if let cid = ready.conversationId, !cid.isEmpty {
                    self.conversationId = cid
                }
                self.livePhaseLabel = ""
                self.startWsMicCapture()
            } catch is CancellationError {
                self.phase = .idle
            } catch {
                NSLog("[WebbeeWatch] WS connect unavailable, using HTTP/SSE fallback: %@", error.localizedDescription)
                guard !self.isStoppedManually else { return }
                self.isFullDuplexWS = false
                self.livePhaseLabel = ""
                self.beginFallbackRecording()
            }
        }
    }

    private func startWsMicCapture() {
        do {
            try pcmMic.start(
                liveMode: settings.mode == .live,
                silenceSeconds: settings.vadPause.silenceSeconds
            )
            audioLevel = 0.08
            phase = .listening
            playHaptic(.start)
        } catch {
            NSLog("[WebbeeWatch] WatchPcmMicCapture failed, falling back to AVAudioRecorder: %@", error.localizedDescription)
            liveWS.disconnect(sendBye: false)
            isFullDuplexWS = false
            beginFallbackRecording()
        }
    }

    private func commitWsUtterance() {
        pcmMic.stop()
        beginKeepAliveSession()
        audioLevel = 0
        wsTurnActive = true
        wsTurnHasAudio = false
        wsActiveAssistantId = nil
        wsActiveUserText = lastUserText
        phase = .transcribing
        livePhaseLabel = isRu ? "Распознаю…" : "Understanding…"
        if settings.autoSpeak {
            speaker.beginTurn(rate: settings.playbackSpeed)
            speaker.warmUpPlaybackSession()
        }
        armWsTurnWatchdog(timeoutSeconds: 14.0)
        liveWS.sendUtteranceEnd()
    }

    // MARK: - Fallback Recording + VAD (when WS /v1/voice/live is unreachable)

    private func beginFallbackRecording() {
        do {
            let session = AVAudioSession.sharedInstance()
            let categoryOptions: AVAudioSession.CategoryOptions
            if #available(watchOS 11.0, *) {
                categoryOptions = [.allowBluetoothHFP]
            } else {
                categoryOptions = []
            }
            try session.setCategory(.playAndRecord, mode: .default, options: categoryOptions)
            try session.setActive(true)

            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("webbee_watch_\(UUID().uuidString).m4a")
            recordingURL = url

            let recSettings: [String: Any] = [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 24_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.high.rawValue,
                AVEncoderBitRateKey: 64_000,
            ]

            let rec = try AVAudioRecorder(url: url, settings: recSettings)
            rec.delegate = self
            rec.isMeteringEnabled = true
            rec.prepareToRecord()
            guard rec.record() else {
                phase = .error(isRu ? "Ошибка записи" : "Recorder failed")
                playHaptic(.failure)
                return
            }

            recorder = rec
            recordingStartedAt = Date()
            speechDetected = false
            speechStartedAt = nil
            lastSpeechAt = nil
            noiseFloorDb = -54.0
            noiseSampleCount = 0
            audioLevel = 0.08
            phase = .listening
            playHaptic(.start)
            startMeterTimer()
        } catch {
            NSLog("[WebbeeWatch] beginFallbackRecording failed: %@", error.localizedDescription)
            phase = .error(isRu ? "Ошибка аудио" : "Audio error")
            playHaptic(.failure)
        }
    }

    private func startMeterTimer() {
        stopMeterTimer()
        meterTimer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.pollMeters()
            }
        }
    }

    private func stopMeterTimer() {
        meterTimer?.invalidate()
        meterTimer = nil
    }

    private func pollMeters() {
        guard phase == .listening, let rec = recorder, rec.isRecording else { return }
        rec.updateMeters()
        let avgPower = rec.averagePower(forChannel: 0)
        let peakPower = rec.peakPower(forChannel: 0)
        let effectiveDb = max(avgPower, peakPower - 6.0)
        let normalized = max(0.0, min(1.0, (effectiveDb + 58.0) / 48.0))
        audioLevel = normalized

        let now = Date()
        let elapsed = now.timeIntervalSince(recordingStartedAt)

        if settings.mode == .live {
            if !speechDetected && avgPower > -120.0 {
                if noiseSampleCount < 4 {
                    noiseFloorDb = noiseSampleCount == 0
                        ? min(-38.0, avgPower)
                        : (noiseFloorDb * 0.65 + min(-38.0, avgPower) * 0.35)
                    noiseSampleCount += 1
                } else if avgPower < noiseFloorDb + 4.0 {
                    noiseFloorDb = noiseFloorDb * 0.92 + avgPower * 0.08
                }
            }

            let adaptiveThreshold = max(
                minSpeechPowerThresholdDb,
                min(maxSpeechPowerThresholdDb, noiseFloorDb + speechMarginOverNoiseDb)
            )
            let isSpeechFrame = (effectiveDb >= adaptiveThreshold) || (peakPower >= adaptiveThreshold + 5.0)

            if isSpeechFrame {
                if !speechDetected {
                    speechDetected = true
                    speechStartedAt = now
                }
                lastSpeechAt = now
            }

            if elapsed >= maxUtteranceSeconds {
                if speechDetected {
                    finishFallbackRecordingAndProcess()
                } else {
                    stopAll(playStopHaptic: false)
                }
                return
            }

            if speechDetected,
               let startSpeech = speechStartedAt,
               let lastSpeech = lastSpeechAt {
                let speechDur = lastSpeech.timeIntervalSince(startSpeech)
                let silenceDur = now.timeIntervalSince(lastSpeech)
                if speechDur >= minSpeechSeconds && silenceDur >= settings.vadPause.silenceSeconds {
                    finishFallbackRecordingAndProcess()
                }
            }
        } else if elapsed >= maxUtteranceSeconds {
            finishFallbackRecordingAndProcess()
        }
    }

    private func finishFallbackRecordingAndProcess() {
        stopMeterTimer()
        audioLevel = 0
        guard let rec = recorder else {
            phase = .idle
            return
        }
        rec.stop()
        recorder = nil

        guard let url = recordingURL,
              let audioData = try? Data(contentsOf: url),
              audioData.count > 256 else {
            cleanupTempRecording()
            phase = .idle
            return
        }
        cleanupTempRecording()

        let gatewayUrl = authStore.gatewayUrl
        let currentConvId = conversationId
        let selectedVoice = settings.voiceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let shouldSpeak = settings.autoSpeak
        let rate = settings.playbackSpeed
        let continueLive = settings.mode == .live

        phase = .transcribing
        lastReplyText = ""
        currentGuideText = ""
        activityItems = []
        spokenGuideTexts.removeAll()
        livePhaseLabel = isRu ? "Распознаю…" : "Understanding…"

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                guard let initialToken = await self.authStore.ensureFreshAccessToken(force: false),
                      !initialToken.isEmpty else {
                    self.phase = .error(self.isRu ? "Нужен вход" : "Sign in required")
                    self.playHaptic(.failure)
                    return
                }
                let refreshCallback: @Sendable () async -> String? = { [weak self] in
                    guard let self else { return nil }
                    return await self.authStore.ensureFreshAccessToken(force: true)
                }

                let transcript = try await self.gateway.transcribe(
                    audioData: audioData,
                    filename: "watch.m4a",
                    mimeType: "audio/mp4",
                    token: initialToken,
                    gatewayUrl: gatewayUrl,
                    onRefreshToken: refreshCallback
                )
                try Task.checkCancellation()

                if transcript.isEmpty {
                    if continueLive && !self.isStoppedManually {
                        self.startListening()
                    } else {
                        self.phase = .idle
                    }
                    return
                }

                self.lastUserText = transcript
                self.phase = .thinking
                self.livePhaseLabel = WatchTurnTextFormatter.formatPhaseLabel("thinking", isRu: self.isRu)

                var accumulator = WatchSentenceAccumulator()
                var activeTurnId: String? = nil
                var mainAnswerStarted = false
                if shouldSpeak {
                    self.speaker.beginTurn(rate: rate)
                    self.speaker.warmUpPlaybackSession()
                    self.lastTtsError = nil
                }

                let enqueueSentence: (String) -> Void = { [weak self] sentence in
                    guard let self, shouldSpeak, !self.isStoppedManually else { return }
                    let turnIdSnapshot = activeTurnId
                    self.speaker.enqueue(text: sentence) { [weak self, gateway = self.gateway] chunkText in
                        guard let self, let ttsToken = await self.authStore.ensureFreshAccessToken(force: false) else {
                            return nil
                        }
                        do {
                            return try await gateway.speakText(
                                text: chunkText,
                                token: ttsToken,
                                gatewayUrl: gatewayUrl,
                                voice: selectedVoice.isEmpty ? nil : selectedVoice,
                                mode: "live",
                                stream: true,
                                turnId: turnIdSnapshot,
                                onRefreshToken: refreshCallback
                            )
                        } catch {
                            await MainActor.run { [weak self] in
                                self?.lastTtsError = error.localizedDescription
                            }
                            return nil
                        }
                    }
                }

                let latestToken = await self.authStore.ensureFreshAccessToken(force: false) ?? initialToken
                let reply = try await self.gateway.sendAndStreamReply(
                    text: transcript,
                    conversationId: currentConvId,
                    token: latestToken,
                    gatewayUrl: gatewayUrl,
                    onRefreshToken: refreshCallback,
                    onTurnCreated: { [weak self] cid, assistantMsgId in
                        Task { @MainActor [weak self] in
                            guard let self else { return }
                            if let cid, !cid.isEmpty {
                                self.conversationId = cid
                            }
                            activeTurnId = assistantMsgId
                        }
                    },
                    onPartialUpdate: { [weak self] partial in
                        Task { @MainActor [weak self] in
                            guard let self, !self.isStoppedManually else { return }
                            self.lastReplyText = partial
                            if shouldSpeak {
                                let readySentences = accumulator.consume(fullText: partial, isFinal: false)
                                if !readySentences.isEmpty {
                                    if !mainAnswerStarted {
                                        mainAnswerStarted = true
                                        self.speaker.stopQueuedSpeechForTakeover()
                                    }
                                    for sentence in readySentences {
                                        enqueueSentence(sentence)
                                    }
                                }
                            }
                        }
                    },
                    onActivityEvent: { [weak self] actEvt in
                        Task { @MainActor [weak self] in
                            guard let self, !self.isStoppedManually else { return }
                            self.applyActivityEvent(actEvt)
                            // In HTTP/SSE fallback (WS not active), speak early `say` or Guide beats live before main reply begins
                            if shouldSpeak && !mainAnswerStarted,
                               let spokenBeat = actEvt.sayText ?? actEvt.guideText,
                               !spokenBeat.isEmpty,
                               !self.spokenGuideTexts.contains(spokenBeat) {
                                self.spokenGuideTexts.insert(spokenBeat)
                                enqueueSentence(spokenBeat)
                            }
                        }
                    }
                )
                try Task.checkCancellation()

                if let cid = reply.conversationId, !cid.isEmpty {
                    self.conversationId = cid
                }
                if let aid = reply.assistantMessageId, !aid.isEmpty {
                    activeTurnId = aid
                }
                self.lastReplyText = reply.text
                self.turnCount += 1
                self.livePhaseLabel = ""

                if shouldSpeak {
                    let tailSentences = accumulator.consume(fullText: reply.text, isFinal: true)
                    if !tailSentences.isEmpty && !mainAnswerStarted {
                        mainAnswerStarted = true
                        self.speaker.stopQueuedSpeechForTakeover()
                    }
                    for sentence in tailSentences {
                        enqueueSentence(sentence)
                    }
                    self.speaker.markInputComplete()
                } else {
                    self.finishTurnWithoutSpeech()
                }
            } catch is CancellationError {
                self.speaker.interrupt()
                self.endKeepAliveSession()
                self.phase = .idle
            } catch {
                self.speaker.interrupt()
                self.endKeepAliveSession()
                self.phase = .error(error.localizedDescription)
                self.playHaptic(.failure)
            }
        }
    }

    private func cleanupTempRecording() {
        if let url = recordingURL {
            try? FileManager.default.removeItem(at: url)
            recordingURL = nil
        }
    }
}
