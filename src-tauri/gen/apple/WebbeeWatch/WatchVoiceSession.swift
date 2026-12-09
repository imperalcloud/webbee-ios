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

enum WatchVoiceMode: String, CaseIterable {
    case live
    case push

    var title: String {
        switch self {
        case .live: return "Live"
        case .push: return "Tap"
        }
    }
}

@MainActor
final class WatchVoiceSession: NSObject, ObservableObject, AVAudioRecorderDelegate, AVAudioPlayerDelegate {
    @Published var phase: WatchVoicePhase = .idle
    @Published var mode: WatchVoiceMode = .live
    @Published var audioLevel: Float = 0.0
    @Published var lastUserText: String = ""
    @Published var lastReplyText: String = ""
    @Published var conversationId: String? = nil

    private let authStore: WatchAuthStore
    private let gateway = WatchGatewayClient()

    private var recorder: AVAudioRecorder?
    private var player: AVAudioPlayer?
    private var recordingURL: URL?
    private var meterTimer: Timer?
    private var activeTask: Task<Void, Never>?

    // VAD tracking for hands-free Live mode
    private var recordingStartedAt: Date = Date()
    private var speechDetected = false
    private var speechStartedAt: Date?
    private var lastSpeechAt: Date?

    // Thresholds tuned for Apple Watch mic
    private let speechPowerThresholdDb: Float = -34.0
    private let silenceCommitSeconds: TimeInterval = 0.85
    private let minSpeechSeconds: TimeInterval = 0.22
    private let maxUtteranceSeconds: TimeInterval = 35.0

    init(authStore: WatchAuthStore) {
        self.authStore = authStore
        super.init()
    }

    func togglePrimaryAction() {
        switch phase {
        case .idle, .error:
            startListening()
        case .listening:
            finishListeningAndProcess()
        case .speaking:
            // Barge-in: stop speaking and immediately listen again
            stopPlayback()
            startListening()
        case .transcribing, .thinking:
            // Cancel current turn
            stopAll()
        }
    }

    func setMode(_ newMode: WatchVoiceMode) {
        mode = newMode
        WKInterfaceDevice.current().play(.click)
    }

    func stopAll() {
        activeTask?.cancel()
        activeTask = nil
        stopMeterTimer()
        if let rec = recorder {
            rec.stop()
            rec.deleteRecording()
            recorder = nil
        }
        stopPlayback()
        audioLevel = 0
        phase = .idle
        WKInterfaceDevice.current().play(.stop)
    }

    func startListening() {
        guard authStore.isAuthenticated else {
            authStore.requestSyncFromPhone()
            phase = .error("Open Webbee on iPhone")
            WKInterfaceDevice.current().play(.failure)
            return
        }

        stopPlayback()
        activeTask?.cancel()
        activeTask = nil

        let session = AVAudioSession.sharedInstance()
        session.requestRecordPermission { [weak self] granted in
            Task { @MainActor [weak self] in
                guard let self else { return }
                if !granted {
                    self.phase = .error("Mic access required")
                    WKInterfaceDevice.current().play(.failure)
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

            let settings: [String: Any] = [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: 16_000,
                AVNumberOfChannelsKey: 1,
                AVEncoderAudioQualityKey: AVAudioQuality.medium.rawValue,
                AVEncoderBitRateKey: 32_000,
            ]

            let rec = try AVAudioRecorder(url: url, settings: settings)
            rec.delegate = self
            rec.isMeteringEnabled = true
            rec.prepareToRecord()
            guard rec.record() else {
                phase = .error("Recorder failed")
                WKInterfaceDevice.current().play(.failure)
                return
            }

            recorder = rec
            recordingStartedAt = Date()
            speechDetected = false
            speechStartedAt = nil
            lastSpeechAt = nil
            audioLevel = 0.08
            phase = .listening
            WKInterfaceDevice.current().play(.start)
            startMeterTimer()
        } catch {
            phase = .error("Audio error")
            WKInterfaceDevice.current().play(.failure)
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

        if mode == .live {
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
                    // Restart silently if user didn't speak
                    stopAll()
                }
                return
            }

            if speechDetected,
               let startSpeech = speechStartedAt,
               let lastSpeech = lastSpeechAt {
                let speechDur = lastSpeech.timeIntervalSince(startSpeech)
                let silenceDur = now.timeIntervalSince(lastSpeech)
                if speechDur >= minSpeechSeconds && silenceDur >= silenceCommitSeconds {
                    finishListeningAndProcess()
                }
            }
        } else if elapsed >= maxUtteranceSeconds {
            finishListeningAndProcess()
        }
    }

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
        let continueLive = (mode == .live)

        phase = .transcribing
        WKInterfaceDevice.current().play(.directionUp)

        activeTask = Task { [weak self] in
            guard let self else { return }
            do {
                guard let freshToken = await self.authStore.ensureFreshAccessToken(force: false),
                      !freshToken.isEmpty else {
                    throw WatchGatewayError.missingToken
                }
                let refreshCallback: @Sendable () async -> String? = { [weak self] in
                    guard let self else { return nil }
                    return await MainActor.run { self.authStore }.ensureFreshAccessToken(force: true)
                }

                let transcript = try await gateway.transcribe(
                    audioData: audioData,
                    filename: "watch.m4a",
                    mimeType: "audio/mp4",
                    token: freshToken,
                    gatewayUrl: gatewayUrl,
                    onRefreshToken: refreshCallback
                )
                try Task.checkCancellation()

                guard !transcript.isEmpty else {
                    if continueLive {
                        self.startListening()
                    } else {
                        self.phase = .idle
                    }
                    return
                }

                self.lastUserText = transcript
                self.phase = .thinking

                let latestToken = await self.authStore.ensureFreshAccessToken(force: false) ?? freshToken
                let reply = try await gateway.sendAndAwaitReply(
                    text: transcript,
                    conversationId: currentConvId,
                    token: latestToken,
                    gatewayUrl: gatewayUrl,
                    onRefreshToken: refreshCallback
                )
                try Task.checkCancellation()

                if let cid = reply.conversationId, !cid.isEmpty {
                    self.conversationId = cid
                }
                self.lastReplyText = reply.text

                // Synthesize spoken answer
                let ttsToken = await self.authStore.ensureFreshAccessToken(force: false) ?? latestToken
                let ttsBytes = try await gateway.speakText(
                    text: reply.text,
                    token: ttsToken,
                    gatewayUrl: gatewayUrl,
                    mode: "live",
                    stream: true,
                    turnId: reply.assistantMessageId,
                    onRefreshToken: refreshCallback
                )
                try Task.checkCancellation()

                self.playReplyAudio(ttsBytes)
            } catch is CancellationError {
                self.phase = .idle
            } catch {
                self.phase = .error(error.localizedDescription)
                WKInterfaceDevice.current().play(.failure)
            }
        }
    }

    private func playReplyAudio(_ data: Data) {
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .spokenAudio)
            try session.setActive(true)

            let audioPlayer = try AVAudioPlayer(data: data)
            audioPlayer.delegate = self
            audioPlayer.prepareToPlay()
            player = audioPlayer
            phase = .speaking
            WKInterfaceDevice.current().play(.success)
            audioPlayer.play()
        } catch {
            // Even if speaker fails, reply text is visible on screen
            phase = .idle
        }
    }

    private func stopPlayback() {
        if let p = player {
            p.stop()
            player = nil
        }
    }

    private func cleanupTempRecording() {
        if let url = recordingURL {
            try? FileManager.default.removeItem(at: url)
            recordingURL = nil
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.player = nil
            if self.mode == .live && self.phase == .speaking {
                // Seamless hands-free loop: listen for the next turn
                self.startListening()
            } else {
                self.phase = .idle
            }
        }
    }
}
