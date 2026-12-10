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
/// - Hands-free Live mode (adaptive VAD silence commit) & Tap-to-talk mode
/// - Instant barge-in (tap orb while speaking to interrupt TTS and start listening immediately)
/// - Sentence-by-sentence streaming TTS during SSE generation with 1.0x–2.5x pitch-preserving playback speed
/// - Real-time mic & speaker audio level telemetry for the Watch Voice Orb
@MainActor
final class WatchVoiceSession: NSObject, ObservableObject, AVAudioRecorderDelegate {
    @Published var phase: WatchVoicePhase = .idle
    @Published var audioLevel: Float = 0.0
    @Published var lastUserText: String = ""
    @Published var lastReplyText: String = ""
    @Published var conversationId: String? = nil
    @Published var turnCount: Int = 0

    let authStore: WatchAuthStore
    let settings: WatchSettingsStore

    private let gateway = WatchGatewayClient()
    private let speaker = WatchStreamingSpeaker()

    private var recorder: AVAudioRecorder?
    private var recordingURL: URL?
    private var meterTimer: Timer?
    private var activeTask: Task<Void, Never>?
    private var replayTask: Task<Void, Never>?
    private var isStoppedManually = false

    // VAD tracking for hands-free Live mode
    private var recordingStartedAt: Date = Date()
    private var speechDetected = false
    private var speechStartedAt: Date?
    private var lastSpeechAt: Date?

    // Thresholds tuned for Apple Watch mic
    private let speechPowerThresholdDb: Float = -35.0
    private let minSpeechSeconds: TimeInterval = 0.22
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
    }

    private func configureSpeakerCallbacks() {
        speaker.onStartSpeaking = { [weak self] in
            guard let self else { return }
            self.phase = .speaking
            self.playHaptic(.success)
        }
        speaker.onAudioLevel = { [weak self] level in
            guard let self else { return }
            if self.phase == .speaking {
                self.audioLevel = level
            }
        }
        speaker.onAllFinished = { [weak self] _ in
            guard let self else { return }
            self.audioLevel = 0
            guard !self.isStoppedManually else {
                self.phase = .idle
                return
            }
            if self.settings.mode == .live && self.phase == .speaking {
                // Seamless hands-free loop: listen for the next turn automatically
                self.startListening()
            } else if self.phase == .speaking || self.phase == .thinking {
                self.phase = .idle
            }
        }
    }

    private func playHaptic(_ type: WKHapticType) {
        guard settings.hapticsEnabled else { return }
        WKInterfaceDevice.current().play(type)
    }

    // MARK: - User Actions

    func togglePrimaryAction() {
        switch phase {
        case .idle, .error:
            startListening()
        case .listening:
            finishListeningAndProcess()
        case .speaking:
            // Instant barge-in: stop speaking and immediately listen again
            speaker.interrupt()
            replayTask?.cancel()
            replayTask = nil
            startListening()
        case .transcribing, .thinking:
            // Cancel current turn
            stopAll()
        }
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
        turnCount = 0
        playHaptic(.click)
    }

    func stopAll(playStopHaptic: Bool = true) {
        isStoppedManually = true
        activeTask?.cancel()
        activeTask = nil
        replayTask?.cancel()
        replayTask = nil
        stopMeterTimer()
        if let rec = recorder {
            rec.stop()
            rec.deleteRecording()
            recorder = nil
        }
        cleanupTempRecording()
        speaker.interrupt()
        audioLevel = 0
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

        let gw = authStore.gatewayUrl
        let selectedVoice = settings.voiceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let rate = settings.playbackSpeed

        speaker.beginTurn(rate: rate)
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
            self.speaker.enqueue(text: text) { [gateway = self.gateway] chunkText in
                try? await gateway.speakText(
                    text: chunkText,
                    token: token,
                    gatewayUrl: gw,
                    voice: selectedVoice.isEmpty ? nil : selectedVoice,
                    mode: "live",
                    stream: true,
                    turnId: nil,
                    onRefreshToken: refreshCb
                )
            }
            self.speaker.markInputComplete()
        }
    }

    // MARK: - Listening & VAD

    func startListening() {
        guard authStore.isAuthenticated else {
            phase = .error(isRu ? "Войди в Webbee" : "Sign in first")
            playHaptic(.failure)
            return
        }

        isStoppedManually = false
        speaker.interrupt()
        replayTask?.cancel()
        replayTask = nil
        activeTask?.cancel()
        activeTask = nil

        let session = AVAudioSession.sharedInstance()
        session.requestRecordPermission { [weak self] granted in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if !granted {
                    self.phase = .error(self.isRu ? "Нужен доступ к микрофону" : "Mic access required")
                    self.playHaptic(.failure)
                    return
                }
                self.beginRecording()
            }
        }
    }

    private func beginRecording() {
        do {
            let session = AVAudioSession.sharedInstance()
            let categoryOptions: AVAudioSession.CategoryOptions
            if #available(watchOS 11.0, *) {
                categoryOptions = [.allowBluetoothHFP]
            } else {
                categoryOptions = []
            }
            try session.setCategory(
                .playAndRecord,
                mode: .voiceChat,
                options: categoryOptions
            )
            try session.setActive(true)

            let url = FileManager.default.temporaryDirectory
                .appendingPathComponent("webbee_watch_\(UUID().uuidString).m4a")
            recordingURL = url

            let recSettings: [String: Any] = [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 16_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
                AVEncoderBitRateKey: 32_000,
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
            audioLevel = 0.1
            phase = .listening
            playHaptic(.start)
            startMeterTimer()
        } catch {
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
        let power = rec.averagePower(forChannel: 0) // -160 .. 0 dB
        // Normalize [-55 .. -5] dB -> [0 .. 1]
        let normalized = max(0.0, min(1.0, (power + 55.0) / 50.0))
        audioLevel = normalized

        let now = Date()
        let elapsed = now.timeIntervalSince(recordingStartedAt)

        if settings.mode == .live {
            if power >= speechPowerThresholdDb {
                if !speechDetected {
                    speechDetected = true
                    speechStartedAt = now
                }
                lastSpeechAt = now
            }

            if elapsed >= maxUtteranceSeconds {
                if speechDetected {
                    finishListeningAndProcess()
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
                let silenceThreshold = settings.vadPause.silenceSeconds
                if speechDur >= minSpeechSeconds && silenceDur >= silenceThreshold {
                    finishListeningAndProcess()
                }
            }
        } else if elapsed >= maxUtteranceSeconds {
            finishListeningAndProcess()
        }
    }

    // MARK: - Turn Processing (STT -> SSE Stream -> Streaming Sentence TTS)

    private func finishListeningAndProcess() {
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
        let continueLive = (settings.mode == .live)
        let shouldSpeak = settings.autoSpeak
        let selectedVoice = settings.voiceId.trimmingCharacters(in: .whitespacesAndNewlines)
        let playbackRate = settings.playbackSpeed

        phase = .transcribing
        playHaptic(.directionUp)

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                guard let freshToken = await self.authStore.ensureFreshAccessToken(force: false),
                      !freshToken.isEmpty else {
                    throw WatchGatewayError.missingToken
                }
                let refreshCallback: @Sendable () async -> String? = { [weak self] in
                    guard let self else { return nil }
                    return await self.authStore.ensureFreshAccessToken(force: true)
                }

                let transcript = try await self.gateway.transcribe(
                    audioData: audioData,
                    filename: "watch.m4a",
                    mimeType: "audio/mp4",
                    token: freshToken,
                    gatewayUrl: gatewayUrl,
                    onRefreshToken: refreshCallback
                )
                try Task.checkCancellation()

                guard !transcript.isEmpty else {
                    if continueLive && !self.isStoppedManually {
                        self.startListening()
                    } else {
                        self.phase = .idle
                    }
                    return
                }

                self.lastUserText = transcript
                self.lastReplyText = ""
                self.phase = .thinking

                let latestToken = await self.authStore.ensureFreshAccessToken(force: false) ?? freshToken

                var accumulator = WatchSentenceAccumulator()
                var activeTurnId: String? = nil

                if shouldSpeak {
                    self.speaker.beginTurn(rate: playbackRate)
                }

                let enqueueSentence: (String) -> Void = { [weak self] sentence in
                    guard let self, shouldSpeak, !self.isStoppedManually else { return }
                    let turnIdSnapshot = activeTurnId
                    self.speaker.enqueue(text: sentence) { [gateway = self.gateway] chunkText in
                        guard let ttsToken = await self.authStore.ensureFreshAccessToken(force: false) else {
                            return nil
                        }
                        return try? await gateway.speakText(
                            text: chunkText,
                            token: ttsToken,
                            gatewayUrl: gatewayUrl,
                            voice: selectedVoice.isEmpty ? nil : selectedVoice,
                            mode: "live",
                            stream: true,
                            turnId: turnIdSnapshot,
                            onRefreshToken: refreshCallback
                        )
                    }
                }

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
                                for sentence in readySentences {
                                    enqueueSentence(sentence)
                                }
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

                if shouldSpeak {
                    let tailSentences = accumulator.consume(fullText: reply.text, isFinal: true)
                    for sentence in tailSentences {
                        enqueueSentence(sentence)
                    }
                    self.speaker.markInputComplete()
                } else {
                    self.playHaptic(.success)
                    if continueLive && !self.isStoppedManually {
                        self.startListening()
                    } else {
                        self.phase = .idle
                    }
                }
            } catch is CancellationError {
                self.speaker.interrupt()
                self.phase = .idle
            } catch {
                self.speaker.interrupt()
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
