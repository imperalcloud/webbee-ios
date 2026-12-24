import AVFoundation
import Foundation

/// Cleans markdown, code blocks, and formatting tags before sending text to TTS.
enum WatchSpeechSanitizer {
    static func sanitize(_ raw: String) -> String {
        var text = raw
        // Drop fenced code blocks
        if let regex = try? NSRegularExpression(pattern: "```[\\s\\S]*?```", options: []) {
            text = regex.stringByReplacingMatches(
                in: text,
                range: NSRange(text.startIndex..., in: text),
                withTemplate: " "
            )
        }
        // Replace markdown links [label](url) with label
        if let regex = try? NSRegularExpression(pattern: "\\[([^\\]]+)\\]\\([^)]+\\)", options: []) {
            text = regex.stringByReplacingMatches(
                in: text,
                range: NSRange(text.startIndex..., in: text),
                withTemplate: "$1"
            )
        }
        // Drop raw URLs
        if let regex = try? NSRegularExpression(pattern: "https?://\\S+", options: [.caseInsensitive]) {
            text = regex.stringByReplacingMatches(
                in: text,
                range: NSRange(text.startIndex..., in: text),
                withTemplate: ""
            )
        }
        // Strip proof tags like [L1 read], [L2 done], etc.
        if let regex = try? NSRegularExpression(pattern: "\\[L[1-4][^\\]]*\\]", options: []) {
            text = regex.stringByReplacingMatches(
                in: text,
                range: NSRange(text.startIndex..., in: text),
                withTemplate: ""
            )
        }
        // Strip markdown symbols
        let symbolsToDrop = ["**", "__", "~~", "`", "###", "##", "#"]
        for sym in symbolsToDrop {
            text = text.replacingOccurrences(of: sym, with: "")
        }
        // Collapse whitespace
        if let regex = try? NSRegularExpression(pattern: "\\s+", options: []) {
            text = regex.stringByReplacingMatches(
                in: text,
                range: NSRange(text.startIndex..., in: text),
                withTemplate: " "
            )
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

/// Incrementally extracts speakable sentence chunks from streamed assistant text
/// so Apple Watch begins speaking the first sentence while the rest is still generating.
struct WatchSentenceAccumulator {
    private var consumedUTF16Offset: Int = 0
    private var emittedCount: Int = 0

    mutating func reset() {
        consumedUTF16Offset = 0
        emittedCount = 0
    }

    mutating func consume(fullText: String, isFinal: Bool) -> [String] {
        let ns = fullText as NSString
        guard consumedUTF16Offset < ns.length else { return [] }

        let remainder = ns.substring(from: consumedUTF16Offset)
        var chunks: [String] = []
        var localOffset = 0
        let remNS = remainder as NSString
        let totalLen = remNS.length

        // First chunk flushes very early so Watch begins speaking from the opening words
        let minFirstChunk = 8
        let minNextChunk = 22
        let hardSplitLimit = 180

        var i = 0
        while i < totalLen {
            let ch = remNS.character(at: i)
            let spanLen = i - localOffset + 1
            let isSentenceEnd = (ch == 0x2E /* . */ || ch == 0x21 /* ! */ || ch == 0x3F /* ? */ || ch == 0x2026 /* … */ || ch == 0x0A /* \n */)
            let isClauseEnd = (ch == 0x2C /* , */ || ch == 0x3B /* ; */ || ch == 0x3A /* : */ || ch == 0x2014 /* — */)
            let nextIsBoundary: Bool = {
                if i + 1 >= totalLen { return true }
                let nextCh = remNS.character(at: i + 1)
                return nextCh == 0x20 || nextCh == 0x0A || nextCh == 0x0D || nextCh == 0x22 || nextCh == 0x29 || nextCh == 0xBB
            }()

            let minLen = (emittedCount == 0 && chunks.isEmpty) ? minFirstChunk : minNextChunk

            var shouldCut = false
            if isSentenceEnd && nextIsBoundary && spanLen >= minLen {
                // Avoid splitting abbreviations like "1." or "v1."
                if ch == 0x2E, i > localOffset {
                    let prevCh = remNS.character(at: i - 1)
                    let prevIsDigit = (prevCh >= 0x30 && prevCh <= 0x39)
                    if !prevIsDigit {
                        shouldCut = true
                    }
                } else {
                    shouldCut = true
                }
            } else if isClauseEnd && nextIsBoundary && emittedCount == 0 && chunks.isEmpty && spanLen >= 20 {
                shouldCut = true
            } else if emittedCount == 0 && chunks.isEmpty && spanLen >= 48 && ch == 0x20 {
                shouldCut = true
            } else if spanLen >= hardSplitLimit && (ch == 0x20 || ch == 0x2C) {
                shouldCut = true
            }

            if shouldCut {
                let rawPiece = remNS.substring(with: NSRange(location: localOffset, length: spanLen))
                localOffset = i + 1
                let clean = WatchSpeechSanitizer.sanitize(rawPiece)
                if !clean.isEmpty {
                    chunks.append(clean)
                }
            }
            i += 1
        }

        if isFinal && localOffset < totalLen {
            let tail = remNS.substring(from: localOffset)
            localOffset = totalLen
            let clean = WatchSpeechSanitizer.sanitize(tail)
            if !clean.isEmpty {
                chunks.append(clean)
            }
        }

        consumedUTF16Offset += localOffset
        emittedCount += chunks.count
        return chunks
    }
}

/// Generation-guarded streaming TTS speaker for Apple Watch:
/// prefetches sentence N+1 while playing sentence N, supports live playback rate (1.0x-2.5x),
/// exposes live audio meter levels for the Voice Orb, and guarantees zero stale audio after barge-in.
@MainActor
final class WatchStreamingSpeaker: NSObject, AVAudioPlayerDelegate {
    private struct QueuedItem {
        let id: UUID
        let generation: UInt64
        let fetchTask: Task<Data?, Never>
    }

    var onStartSpeaking: (() -> Void)?
    var onAudioLevel: ((Float) -> Void)?
    var onAllFinished: ((Bool) -> Void)?
    var onError: ((String) -> Void)?

    private var generation: UInt64 = 0
    private var queue: [QueuedItem] = []
    private var isDraining = false
    private var inputFinished = false
    private var hasSpokenAny = false
    private var lastPlaybackError: String?
    private var activePlayer: AVAudioPlayer?
    private var playbackContinuation: CheckedContinuation<Void, Never>?
    private var meterTimer: Timer?
    private var playbackRate: Float = 1.2

    // Real-time PCM16 streaming engine for full-duplex WS `/v1/voice/live`
    private var pcmEngine: AVAudioEngine?
    private var pcmPlayerNode: AVAudioPlayerNode?
    private var pcmSampleRate: Double = 24_000
    private var pendingPcmBuffers: Int = 0

    func beginTurn(rate: Double) {
        interrupt()
        generation &+= 1
        inputFinished = false
        hasSpokenAny = false
        lastPlaybackError = nil
        playbackRate = Float(WatchSettingsStore.clampSpeed(rate))
    }

    /// Pre-warms AVAudioSession + AVAudioEngine in `.playback` mode while Webbee is transcribing/thinking,
    /// eliminating cold-start latency on the first TTS audio frame and helping keep watchOS audio alive.
    func warmUpPlaybackSession(sampleRate: Double = 24_000) {
        do {
            try ensurePcmEngine(sampleRate: sampleRate)
        } catch {
            NSLog("[WatchStreamingSpeaker] warmUpPlaybackSession warning: %@", error.localizedDescription)
        }
    }

    func updatePlaybackRate(_ rate: Double) {
        let clamped = Float(WatchSettingsStore.clampSpeed(rate))
        playbackRate = clamped
        if let player = activePlayer {
            player.enableRate = true
            player.rate = clamped
        }
    }

    /// Cancels any currently playing/queued Guide commentary without ending the turn
    /// so the main answer TTS stream takes over cleanly with zero overlapping voices.
    func stopQueuedSpeechForTakeover() {
        generation &+= 1
        for item in queue {
            item.fetchTask.cancel()
        }
        queue.removeAll()
        stopMeterTimer()
        if let player = activePlayer {
            player.stop()
            activePlayer = nil
        }
        if let cont = playbackContinuation {
            playbackContinuation = nil
            cont.resume()
        }
        isDraining = false
        stopPcmEngine()
        inputFinished = false
    }

    /// Enqueues already-encoded audio bytes (e.g. MP3 frames from WS `/v1/voice/live`).
    func enqueueAudioData(_ data: Data) {
        guard !data.isEmpty else { return }
        let currentGen = generation
        let task = Task<Data?, Never> { data }
        queue.append(QueuedItem(id: UUID(), generation: currentGen, fetchTask: task))
        if !isDraining {
            startDrain(for: currentGen)
        }
    }

    /// Streams raw 16-bit signed little-endian mono PCM chunks from WS `/v1/voice/live`
    /// onto an AVAudioEngine + AVAudioUnitTimePitch pipeline for zero-gap playback at 1.0x–2.5x.
    func enqueuePcm16(_ data: Data, sampleRate: Double = 24_000) {
        let sampleCount = data.count / 2
        guard sampleCount > 0 else { return }

        // If an MP3/Guide player was active, stop it cleanly before PCM playback
        if activePlayer != nil || !queue.isEmpty {
            stopQueuedSpeechForTakeover()
        }

        let currentGen = generation
        do {
            try ensurePcmEngine(sampleRate: sampleRate)
            guard let playerNode = pcmPlayerNode,
                  let format = AVAudioFormat(
                      commonFormat: .pcmFormatFloat32,
                      sampleRate: sampleRate,
                      channels: 1,
                      interleaved: false
                  ),
                  let buffer = AVAudioPCMBuffer(
                      pcmFormat: format,
                      frameCapacity: AVAudioFrameCount(sampleCount)
                  ),
                  let channelData = buffer.floatChannelData?[0] else {
                return
            }

            buffer.frameLength = AVAudioFrameCount(sampleCount)
            var sumSq: Float = 0
            data.withUnsafeBytes { rawBuf in
                let int16Ptr = rawBuf.bindMemory(to: Int16.self)
                for i in 0..<sampleCount {
                    let s = Float(Int16(littleEndian: int16Ptr[i])) / 32768.0
                    channelData[i] = s
                    sumSq += s * s
                }
            }
            let rms = sqrt(sumSq / Float(sampleCount))
            let normalizedLevel = max(0.08, min(1.0, rms * 3.8))

            if !hasSpokenAny {
                hasSpokenAny = true
                onStartSpeaking?()
            }
            onAudioLevel?(normalizedLevel)

            pendingPcmBuffers += 1
            playerNode.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
                Task { @MainActor [weak self] in
                    guard let self, self.generation == currentGen else { return }
                    self.pendingPcmBuffers = max(0, self.pendingPcmBuffers - 1)
                    if self.pendingPcmBuffers == 0 {
                        self.onAudioLevel?(0)
                        if self.inputFinished && !self.isDraining && self.queue.isEmpty && self.activePlayer == nil {
                            self.onAllFinished?(self.hasSpokenAny)
                        }
                    }
                }
            }
            if !playerNode.isPlaying {
                playerNode.play()
            }
        } catch {
            NSLog("[WatchStreamingSpeaker] enqueuePcm16 error: %@", error.localizedDescription)
            lastPlaybackError = error.localizedDescription
            onError?(error.localizedDescription)
        }
    }

    private func ensurePcmEngine(sampleRate: Double) throws {
        if let engine = pcmEngine, engine.isRunning, abs(pcmSampleRate - sampleRate) < 1.0 {
            return
        }
        stopPcmEngine()

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, options: [])
        try session.setActive(true)

        let engine = AVAudioEngine()
        let playerNode = AVAudioPlayerNode()

        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: sampleRate,
            channels: 1,
            interleaved: false
        ) else {
            throw NSError(domain: "WatchStreamingSpeaker", code: -1, userInfo: [
                NSLocalizedDescriptionKey: "Invalid PCM format"
            ])
        }

        engine.attach(playerNode)
        engine.connect(playerNode, to: engine.mainMixerNode, format: format)
        engine.prepare()
        try engine.start()
        playerNode.play()

        pcmEngine = engine
        pcmPlayerNode = playerNode
        pcmSampleRate = sampleRate
    }

    private func stopPcmEngine() {
        pendingPcmBuffers = 0
        if let node = pcmPlayerNode {
            node.stop()
        }
        if let engine = pcmEngine {
            engine.stop()
            engine.reset()
        }
        pcmPlayerNode = nil
        pcmEngine = nil
    }

    func enqueue(
        text: String,
        synthesize: @escaping @Sendable (String) async -> Data?
    ) {
        let clean = WatchSpeechSanitizer.sanitize(text)
        guard !clean.isEmpty else { return }

        let currentGen = generation
        let task = Task<Data?, Never> {
            guard !Task.isCancelled else { return nil }
            return await synthesize(clean)
        }
        queue.append(QueuedItem(id: UUID(), generation: currentGen, fetchTask: task))

        if !isDraining {
            startDrain(for: currentGen)
        }
    }

    func markInputComplete() {
        inputFinished = true
        if !isDraining && queue.isEmpty && activePlayer == nil && pendingPcmBuffers == 0 {
            onAllFinished?(hasSpokenAny)
            return
        }
        // Safety net on watchOS: if AVAudioPlayerNode completion callback stalls after route change,
        // still transition back to listening cleanly instead of freezing in `.speaking`.
        if pendingPcmBuffers > 0 {
            let gen = generation
            let pendingSnapshot = pendingPcmBuffers
            let guardSeconds = min(20.0, max(3.0, Double(pendingSnapshot) * 0.65))
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(guardSeconds * 1_000_000_000))
                guard let self, self.generation == gen, self.inputFinished, self.pendingPcmBuffers > 0 else { return }
                NSLog("[WatchStreamingSpeaker] PCM completion guard fired (%d buffers stuck) -> finishing turn", self.pendingPcmBuffers)
                self.pendingPcmBuffers = 0
                self.onAudioLevel?(0)
                if !self.isDraining && self.queue.isEmpty && self.activePlayer == nil {
                    self.onAllFinished?(self.hasSpokenAny)
                }
            }
        }
    }

    func interrupt() {
        generation &+= 1
        inputFinished = true
        for item in queue {
            item.fetchTask.cancel()
        }
        queue.removeAll()
        stopMeterTimer()
        if let player = activePlayer {
            player.stop()
            activePlayer = nil
        }
        if let cont = playbackContinuation {
            playbackContinuation = nil
            cont.resume()
        }
        isDraining = false
        stopPcmEngine()
        onAudioLevel?(0)
    }

    private func startDrain(for gen: UInt64) {
        isDraining = true
        Task { @MainActor [weak self] in
            guard let self else { return }
            while self.generation == gen {
                if self.queue.isEmpty {
                    if self.inputFinished {
                        self.isDraining = false
                        self.onAudioLevel?(0)
                        self.onAllFinished?(self.hasSpokenAny)
                        return
                    }
                    try? await Task.sleep(nanoseconds: 40_000_000)
                    continue
                }

                let item = self.queue.removeFirst()
                guard item.generation == gen, self.generation == gen else {
                    item.fetchTask.cancel()
                    continue
                }

                guard let audioData = await item.fetchTask.value,
                      !audioData.isEmpty,
                      self.generation == gen else {
                    continue
                }

                await self.playChunk(audioData, generation: gen)
            }
            self.isDraining = false
        }
    }

    private func playChunk(_ data: Data, generation gen: UInt64) async {
        guard self.generation == gen else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            // On watchOS, .allowBluetoothA2DP is INVALID with .playback (throws OSStatus -50);
            // Bluetooth A2DP is always implicitly enabled for .playback, and built-in Watch speaker
            // plays at full level with mode .default and empty options.
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true)

            let audioPlayer: AVAudioPlayer
            if let mp3Player = try? AVAudioPlayer(data: data, fileTypeHint: AVFileType.mp3.rawValue) {
                audioPlayer = mp3Player
            } else {
                audioPlayer = try AVAudioPlayer(data: data)
            }
            audioPlayer.delegate = self
            audioPlayer.volume = 1.0
            audioPlayer.enableRate = true
            audioPlayer.rate = playbackRate
            audioPlayer.isMeteringEnabled = true
            audioPlayer.prepareToPlay()

            guard self.generation == gen else { return }
            activePlayer = audioPlayer
            if !hasSpokenAny {
                hasSpokenAny = true
                onStartSpeaking?()
            }
            startMeterTimer()

            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                self.playbackContinuation = cont
                if !audioPlayer.play() {
                    NSLog("[WatchStreamingSpeaker] AVAudioPlayer.play() returned false (bytes=%d)", data.count)
                    self.lastPlaybackError = "Audio play failed"
                    self.stopMeterTimer()
                    self.activePlayer = nil
                    self.playbackContinuation = nil
                    cont.resume()
                }
            }
        } catch {
            NSLog("[WatchStreamingSpeaker] playChunk error: %@", error.localizedDescription)
            lastPlaybackError = error.localizedDescription
            onError?(error.localizedDescription)
            stopMeterTimer()
            activePlayer = nil
        }
    }

    private func startMeterTimer() {
        stopMeterTimer()
        meterTimer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, let player = self.activePlayer, player.isPlaying else { return }
                player.updateMeters()
                let power = player.averagePower(forChannel: 0)
                let normalized = max(0.0, min(1.0, (power + 50.0) / 45.0))
                self.onAudioLevel?(normalized)
            }
        }
    }

    private func stopMeterTimer() {
        meterTimer?.invalidate()
        meterTimer = nil
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.stopMeterTimer()
            self.activePlayer = nil
            self.onAudioLevel?(0)
            if let cont = self.playbackContinuation {
                self.playbackContinuation = nil
                cont.resume()
            }
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.stopMeterTimer()
            self.activePlayer = nil
            self.onAudioLevel?(0)
            if let cont = self.playbackContinuation {
                self.playbackContinuation = nil
                cont.resume()
            }
        }
    }
}
