import AVFoundation
import Foundation

/// Lightweight real-time 16 kHz mono Int16 little-endian PCM microphone streamer
/// with adaptive VAD for Apple Watch full-duplex `WS /v1/voice/live`.
///
/// Captures directly from `AVAudioEngine.inputNode`, converts to 16 kHz PCM16 via
/// `AVAudioConverter`, computes normalized live RMS audio levels for the Watch orb,
/// and detects end-of-utterance silence in Live mode.
final class WatchPcmMicCapture {
    var onPcm16Chunk: ((Data) -> Void)?
    var onAudioLevel: ((Float) -> Void)?
    var onVadUtteranceEnd: (() -> Void)?

    private var engine: AVAudioEngine?
    private var converter: AVAudioConverter?
    private var targetFormat: AVAudioFormat?
    private var isRunning = false
    private var isLiveMode = true
    private var silenceThresholdSeconds: TimeInterval = 0.90

    // Adaptive VAD state (accessed on audio render callback serial queue)
    private let stateQueue = DispatchQueue(label: "io.imperal.webbee.watch.pcm.vad")
    private var startedAt: Date = Date()
    private var speechDetected = false
    private var speechStartedAt: Date?
    private var lastSpeechAt: Date?
    private var noiseFloorRms: Float = 0.008
    private var noiseSamples: Int = 0
    private var committedCurrentUtterance = false

    private let minSpeechSeconds: TimeInterval = 0.20
    private let maxUtteranceSeconds: TimeInterval = 35.0
    private let minRmsThreshold: Float = 0.018
    private let maxRmsThreshold: Float = 0.085

    func start(liveMode: Bool, silenceSeconds: TimeInterval) throws {
        stop()

        let session = AVAudioSession.sharedInstance()
        let categoryOptions: AVAudioSession.CategoryOptions
        if #available(watchOS 11.0, *) {
            categoryOptions = [.allowBluetoothHFP]
        } else {
            categoryOptions = []
        }
        try session.setCategory(.playAndRecord, mode: .default, options: categoryOptions)
        try session.setActive(true)

        let audioEngine = AVAudioEngine()
        let inputNode = audioEngine.inputNode
        let inputFormat = inputNode.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw NSError(
                domain: "WatchPcmMicCapture",
                code: -1,
                userInfo: [NSLocalizedDescriptionKey: "Invalid Watch microphone audio format"]
            )
        }

        guard let dstFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 16_000,
            channels: 1,
            interleaved: true
        ), let audioConverter = AVAudioConverter(from: inputFormat, to: dstFormat) else {
            throw NSError(
                domain: "WatchPcmMicCapture",
                code: -2,
                userInfo: [NSLocalizedDescriptionKey: "Unable to initialize 16kHz PCM16 converter"]
            )
        }

        self.isLiveMode = liveMode
        self.silenceThresholdSeconds = max(0.55, min(2.0, silenceSeconds))
        self.converter = audioConverter
        self.targetFormat = dstFormat
        stateQueue.sync {
            self.startedAt = Date()
            self.speechDetected = false
            self.speechStartedAt = nil
            self.lastSpeechAt = nil
            self.noiseFloorRms = 0.008
            self.noiseSamples = 0
            self.committedCurrentUtterance = false
        }

        let bufferSize: AVAudioFrameCount = 1024
        inputNode.installTap(onBus: 0, bufferSize: bufferSize, format: inputFormat) { [weak self] buffer, _ in
            self?.processInputBuffer(buffer)
        }

        audioEngine.prepare()
        try audioEngine.start()
        self.engine = audioEngine
        self.isRunning = true
    }

    func stop() {
        isRunning = false
        if let eng = engine {
            eng.inputNode.removeTap(onBus: 0)
            eng.stop()
            eng.reset()
        }
        engine = nil
        converter = nil
        targetFormat = nil
    }

    private func processInputBuffer(_ buffer: AVAudioPCMBuffer) {
        guard isRunning, let converter, let targetFormat else { return }

        // Compute RMS on input float channel if available
        let rms = computeRms(buffer)
        let normalizedLevel = max(0.04, min(1.0, rms * 8.5))

        // Convert to 16 kHz mono Int16 PCM
        let ratio = targetFormat.sampleRate / max(1.0, buffer.format.sampleRate)
        let outFrames = AVAudioFrameCount(max(16, Int(ceil(Double(buffer.frameLength) * ratio)) + 16))
        guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outFrames) else {
            return
        }

        var didSupplyInput = false
        var convError: NSError?
        let status = converter.convert(to: outBuffer, error: &convError) { _, outStatus in
            if didSupplyInput {
                outStatus.pointee = .noDataNow
                return nil
            }
            didSupplyInput = true
            outStatus.pointee = .haveData
            return buffer
        }

        var pcmData: Data?
        if (status == .haveData || status == .inputRanDry),
           outBuffer.frameLength > 0,
           let int16Ptr = outBuffer.int16ChannelData?[0] {
            let byteCount = Int(outBuffer.frameLength) * MemoryLayout<Int16>.size
            pcmData = Data(bytes: int16Ptr, count: byteCount)
        }

        var shouldCommit = false
        stateQueue.sync {
            guard !self.committedCurrentUtterance else { return }
            let now = Date()
            let elapsed = now.timeIntervalSince(self.startedAt)

            if self.isLiveMode {
                if !self.speechDetected && self.noiseSamples < 6 {
                    let clamped = min(0.035, rms)
                    self.noiseFloorRms = self.noiseSamples == 0
                        ? clamped
                        : (self.noiseFloorRms * 0.65 + clamped * 0.35)
                    self.noiseSamples += 1
                }

                let adaptiveThreshold = max(
                    self.minRmsThreshold,
                    min(self.maxRmsThreshold, self.noiseFloorRms * 2.4 + 0.008)
                )

                if rms >= adaptiveThreshold {
                    if !self.speechDetected {
                        self.speechDetected = true
                        self.speechStartedAt = now
                    }
                    self.lastSpeechAt = now
                } else if self.speechDetected,
                          let speechStart = self.speechStartedAt,
                          let lastSpeech = self.lastSpeechAt {
                    let speechDuration = lastSpeech.timeIntervalSince(speechStart)
                    let silenceDuration = now.timeIntervalSince(lastSpeech)
                    if speechDuration >= self.minSpeechSeconds && silenceDuration >= self.silenceThresholdSeconds {
                        self.committedCurrentUtterance = true
                        shouldCommit = true
                    }
                } else if !self.speechDetected && elapsed > 0.6 {
                    self.noiseFloorRms = self.noiseFloorRms * 0.90 + min(0.035, rms) * 0.10
                }
            }

            if elapsed >= self.maxUtteranceSeconds {
                self.committedCurrentUtterance = true
                shouldCommit = true
            }
        }

        let levelCb = onAudioLevel
        let pcmCb = onPcm16Chunk
        let vadCb = onVadUtteranceEnd
        DispatchQueue.main.async {
            levelCb?(normalizedLevel)
            if let data = pcmData, !data.isEmpty {
                pcmCb?(data)
            }
            if shouldCommit {
                vadCb?()
            }
        }
    }

    private func computeRms(_ buffer: AVAudioPCMBuffer) -> Float {
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }
        if let floatData = buffer.floatChannelData?[0] {
            var sumSq: Float = 0
            for i in 0..<count {
                let s = floatData[i]
                sumSq += s * s
            }
            return sqrt(sumSq / Float(count))
        }
        if let int16Data = buffer.int16ChannelData?[0] {
            var sumSq: Float = 0
            for i in 0..<count {
                let s = Float(int16Data[i]) / 32768.0
                sumSq += s * s
            }
            return sqrt(sumSq / Float(count))
        }
        return 0
    }
}
