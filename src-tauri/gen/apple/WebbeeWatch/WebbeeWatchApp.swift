import SwiftUI

@main
struct WebbeeWatchApp: App {
    @StateObject private var authStore = WatchAuthStore()
    @StateObject private var settings = WatchSettingsStore()

    var body: some Scene {
        WindowGroup {
            WatchRootView(authStore: authStore, settings: settings)
        }
    }
}

struct WatchRootView: View {
    @ObservedObject var authStore: WatchAuthStore
    @ObservedObject var settings: WatchSettingsStore
    @StateObject private var voice: WatchVoiceSession
    @State private var showSettings = false
    @State private var previewApplied = false

    init(authStore: WatchAuthStore, settings: WatchSettingsStore) {
        self.authStore = authStore
        self.settings = settings
        _voice = StateObject(wrappedValue: WatchVoiceSession(authStore: authStore, settings: settings))
    }

    private var isRu: Bool {
        voice.isRu
    }

    var body: some View {
        ZStack {
            backgroundBackdrop

            if !authStore.isAuthenticated {
                unauthenticatedView
            } else {
                voiceStageView
            }
        }
        .onAppear {
            authStore.activateSession()
            applyDebugSimulatorPreviewIfRequested()
        }
        .task(id: authStore.isAuthenticated) {
            guard authStore.isAuthenticated else { return }
            await authStore.refreshProfileIfNeeded()
            await voice.loadAvailableVoices()
        }
        .sheet(isPresented: $showSettings) {
            WatchSettingsView(authStore: authStore, settings: settings, voice: voice)
        }
    }

    // MARK: - Backdrop

    private var backgroundBackdrop: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            RadialGradient(
                colors: [orbPrimaryColor.opacity(authStore.isAuthenticated ? 0.22 : 0.16), Color.clear],
                center: .top,
                startRadius: 4,
                endRadius: 150
            )
            .ignoresSafeArea()
            .animation(.easeInOut(duration: 0.45), value: voice.phase)
        }
    }

    // MARK: - Standalone + Paired Sign-In View

    private var unauthenticatedView: some View {
        ScrollView {
            VStack(spacing: 6) {
                ZStack {
                    Circle()
                        .fill(
                            LinearGradient(
                                colors: [
                                    Color(red: 0.42, green: 0.39, blue: 1.0),
                                    Color(red: 0.22, green: 0.74, blue: 0.97),
                                ],
                                startPoint: .topLeading,
                                endPoint: .bottomTrailing
                            )
                        )
                        .frame(width: 34, height: 34)
                        .shadow(color: Color(red: 0.42, green: 0.39, blue: 1.0).opacity(0.45), radius: 6, y: 1)

                    Image(systemName: "waveform")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundColor(.white)
                }

                Text("Webbee")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(.white)

                switch authStore.deviceAuthState {
                case .idle:
                    Text(
                        isRu
                            ? "Войди по коду или синхр. iPhone."
                            : "Sign in with code or sync iPhone."
                    )
                    .font(.caption2)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)

                    Button {
                        authStore.startStandaloneDeviceSignIn()
                    } label: {
                        Label(
                            isRu ? "Войти по коду" : "Sign in with Code",
                            systemImage: "key.fill"
                        )
                        .font(.footnote.weight(.semibold))
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.42, green: 0.39, blue: 1.0))

                    Button {
                        authStore.requestSyncFromPhone()
                    } label: {
                        Label(
                            authStore.isSyncing
                                ? (isRu ? "Синхронизация…" : "Syncing…")
                                : (isRu ? "Синхр. iPhone" : "Sync iPhone"),
                            systemImage: "arrow.triangle.2.circlepath"
                        )
                        .font(.caption.weight(.medium))
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.bordered)
                    .disabled(authStore.isSyncing)

                case .requesting:
                    VStack(spacing: 5) {
                        ProgressView()
                        Text(isRu ? "Получаю код входа…" : "Requesting code…")
                            .font(.caption2)
                            .foregroundColor(.secondary)
                    }
                    .padding(.vertical, 4)

                case .waiting(let userCode, let verificationUri):
                    VStack(spacing: 4) {
                        Text(isRu ? "Введи код в Webbee" : "Enter code in Webbee")
                            .font(.caption2)
                            .foregroundColor(.secondary)

                        Text(userCode)
                            .font(.system(size: 18, weight: .bold, design: .monospaced))
                            .foregroundColor(.white)
                            .minimumScaleFactor(0.75)
                            .lineLimit(1)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .frame(maxWidth: .infinity)
                            .background(Color.white.opacity(0.11))
                            .overlay(
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .stroke(Color(red: 0.42, green: 0.39, blue: 1.0).opacity(0.6), lineWidth: 1)
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))

                        Text(compactVerificationHost(verificationUri))
                            .font(.caption2)
                            .foregroundColor(Color(red: 0.22, green: 0.74, blue: 0.97))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)

                        HStack(spacing: 4) {
                            ProgressView()
                                .scaleEffect(0.65)
                            Text(isRu ? "Жду…" : "Waiting…")
                                .font(.caption2)
                                .foregroundColor(.secondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                        }

                        Button(role: .cancel) {
                            authStore.cancelStandaloneDeviceSignIn()
                        } label: {
                            Text(isRu ? "Отмена" : "Cancel")
                                .font(.caption2.weight(.medium))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)
                    }

                case .authorized:
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundColor(Color(red: 0.06, green: 0.73, blue: 0.51))
                        Text(isRu ? "Подключено" : "Connected")
                            .font(.footnote.weight(.semibold))
                    }

                case .expired:
                    Text(isRu ? "Код истёк. Запроси новый." : "Code expired. Try again.")
                        .font(.caption2)
                        .foregroundColor(Color(red: 0.98, green: 0.45, blue: 0.45))
                        .multilineTextAlignment(.center)

                    Button {
                        authStore.startStandaloneDeviceSignIn()
                    } label: {
                        Text(isRu ? "Новый код" : "New Code")
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.42, green: 0.39, blue: 1.0))

                case .failed(let msg):
                    Text(msg)
                        .font(.caption2)
                        .foregroundColor(Color(red: 0.98, green: 0.45, blue: 0.45))
                        .multilineTextAlignment(.center)

                    Button {
                        authStore.startStandaloneDeviceSignIn()
                    } label: {
                        Text(isRu ? "Повторить" : "Retry")
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(Color(red: 0.42, green: 0.39, blue: 1.0))
                }

                if let err = authStore.lastSyncError, !err.isEmpty {
                    Text(err)
                        .font(.caption2)
                        .foregroundColor(Color(red: 0.98, green: 0.45, blue: 0.45))
                        .multilineTextAlignment(.center)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
        }
    }

    // MARK: - Live Conversation Stage

    private var voiceStageView: some View {
        ScrollView {
            VStack(spacing: 4) {
                // Ultra-clean single top control bar: Mode pill | Speed pill | Settings gear
                HStack(spacing: 5) {
                    Button {
                        voice.setMode(voice.mode == .live ? .push : .live)
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: voice.mode == .live ? "waveform" : "hand.tap.fill")
                                .font(.system(size: 10, weight: .semibold))
                            Text(voice.mode.title(isRu: isRu))
                                .font(.caption2.weight(.semibold))
                        }
                        .foregroundColor(.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(
                            Capsule()
                                .fill(
                                    voice.mode == .live
                                        ? Color(red: 0.42, green: 0.39, blue: 1.0).opacity(0.9)
                                        : Color.white.opacity(0.16)
                                )
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isRu ? "Переключить режим" : "Switch voice mode")

                    Button {
                        _ = voice.cyclePlaybackSpeed()
                    } label: {
                        Text(settings.formattedSpeed)
                            .font(.caption2.monospacedDigit().weight(.semibold))
                            .foregroundColor(Color(red: 0.22, green: 0.74, blue: 0.97))
                            .padding(.horizontal, 7)
                            .padding(.vertical, 4)
                            .background(Capsule().fill(Color.white.opacity(0.11)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isRu ? "Скорость речи" : "Speech speed")

                    Spacer(minLength: 2)

                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "gearshape.fill")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundColor(.white.opacity(0.85))
                            .frame(width: 24, height: 24)
                            .background(Circle().fill(Color.white.opacity(0.12)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isRu ? "Настройки" : "Settings")
                }

                // Hero Interactive Voice Orb (reacts to live mic + TTS audio levels, supports barge-in)
                Button {
                    voice.togglePrimaryAction()
                } label: {
                    ZStack {
                        // Outer soft pulse halo
                        Circle()
                            .fill(orbPrimaryColor.opacity(haloOpacity))
                            .frame(width: 72, height: 72)
                            .scaleEffect(orbScale)
                            .animation(.easeOut(duration: 0.12), value: voice.audioLevel)
                            .animation(.easeInOut(duration: 0.35), value: voice.phase)

                        // Subtle ring
                        Circle()
                            .stroke(orbSecondaryColor.opacity(ringOpacity), lineWidth: 1.5)
                            .frame(width: 60, height: 60)
                            .scaleEffect(0.92 + CGFloat(voice.audioLevel) * 0.18)
                            .animation(.easeOut(duration: 0.12), value: voice.audioLevel)

                        // Core orb
                        Circle()
                            .fill(
                                LinearGradient(
                                    colors: [orbPrimaryColor, orbSecondaryColor],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .frame(width: 50, height: 50)
                            .shadow(color: orbPrimaryColor.opacity(0.45), radius: 8, x: 0, y: 2)

                        Image(systemName: orbSymbolName)
                            .font(.system(size: 19, weight: .semibold))
                            .foregroundColor(.white)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(statusLabel)

                // Live equalizer bars while listening or speaking
                if voice.phase == .listening || voice.phase == .speaking {
                    WatchAudioBars(level: voice.audioLevel, tint: orbSecondaryColor)
                        .frame(height: 10)
                }

                // Concise status label
                Text(statusLabel)
                    .font(.caption2.weight(.medium))
                    .foregroundColor(statusColor)
                    .multilineTextAlignment(.center)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)

                // Context-aware quick action row
                if voice.phase != .idle {
                    Button(role: .destructive) {
                        voice.stopAll()
                    } label: {
                        Label(isRu ? "Стоп" : "Stop", systemImage: "stop.fill")
                            .font(.caption2.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                } else if !voice.lastReplyText.isEmpty {
                    HStack(spacing: 6) {
                        Button {
                            voice.replayLastReply()
                        } label: {
                            Label(isRu ? "Повтор" : "Replay", systemImage: "speaker.wave.2")
                                .font(.caption2.weight(.medium))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)

                        Button {
                            voice.startNewConversation()
                        } label: {
                            Image(systemName: "plus.bubble")
                                .font(.caption2.weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)
                        .accessibilityLabel(isRu ? "Новый диалог" : "New chat")
                    }
                }

                // Latest user prompt + streaming Webbee reply (Digital Crown scrollable)
                if !voice.lastReplyText.isEmpty || !voice.lastUserText.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        if !voice.lastUserText.isEmpty {
                            Text(voice.lastUserText)
                                .font(.caption2)
                                .foregroundColor(.secondary)
                                .lineLimit(2)
                        }
                        if !voice.lastReplyText.isEmpty {
                            Text(voice.lastReplyText)
                                .font(.footnote)
                                .foregroundColor(.white)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(9)
                    .background(Color.white.opacity(0.08))
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .stroke(Color.white.opacity(0.08), lineWidth: 0.75)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 10)
        }
    }

    // MARK: - Helpers & Visual Tokens

    private func compactVerificationHost(_ rawUrl: String) -> String {
        if let url = URL(string: rawUrl), let host = url.host {
            let path = url.path
            return path.isEmpty || path == "/" ? host : "\(host)\(path)"
        }
        return rawUrl.replacingOccurrences(of: "https://", with: "")
    }

    private var orbPrimaryColor: Color {
        switch voice.phase {
        case .idle: return Color(red: 0.42, green: 0.39, blue: 1.0)
        case .listening: return Color(red: 0.94, green: 0.27, blue: 0.38)
        case .transcribing, .thinking: return Color(red: 0.96, green: 0.62, blue: 0.04)
        case .speaking: return Color(red: 0.06, green: 0.73, blue: 0.51)
        case .error: return Color(red: 0.94, green: 0.27, blue: 0.27)
        }
    }

    private var orbSecondaryColor: Color {
        switch voice.phase {
        case .idle: return Color(red: 0.22, green: 0.74, blue: 0.97)
        case .listening: return Color(red: 0.98, green: 0.45, blue: 0.09)
        case .transcribing, .thinking: return Color(red: 0.55, green: 0.36, blue: 0.96)
        case .speaking: return Color(red: 0.14, green: 0.83, blue: 0.85)
        case .error: return Color(red: 0.72, green: 0.11, blue: 0.11)
        }
    }

    private var orbSymbolName: String {
        switch voice.phase {
        case .idle: return "mic.fill"
        case .listening: return "waveform"
        case .transcribing, .thinking: return "sparkles"
        case .speaking: return "speaker.wave.2.fill"
        case .error: return "exclamationmark.triangle.fill"
        }
    }

    private var orbScale: CGFloat {
        switch voice.phase {
        case .listening:
            return 0.86 + CGFloat(voice.audioLevel) * 0.28
        case .speaking:
            return 0.92 + CGFloat(voice.audioLevel) * 0.22
        case .transcribing, .thinking:
            return 0.96
        default:
            return 0.88
        }
    }

    private var haloOpacity: Double {
        switch voice.phase {
        case .listening: return 0.32 + Double(voice.audioLevel) * 0.32
        case .speaking: return 0.28 + Double(voice.audioLevel) * 0.3
        case .transcribing, .thinking: return 0.26
        default: return 0.18
        }
    }

    private var ringOpacity: Double {
        switch voice.phase {
        case .listening, .speaking: return 0.55
        case .transcribing, .thinking: return 0.35
        default: return 0.22
        }
    }

    private var statusLabel: String {
        let ru = isRu
        switch voice.phase {
        case .idle:
            return voice.mode == .live
                ? (ru ? "Нажми для Live" : "Tap for Live")
                : (ru ? "Нажми и говори" : "Tap to talk")
        case .listening:
            return voice.mode == .live
                ? (ru ? "Слушаю…" : "Listening…")
                : (ru ? "Нажми для отправки" : "Tap to send")
        case .transcribing:
            return ru ? "Распознаю…" : "Understanding…"
        case .thinking:
            return ru ? "Думаю…" : "Thinking…"
        case .speaking:
            return ru ? "Говорю… · тап перебить" : "Speaking… · tap to interrupt"
        case .error(let msg):
            return msg
        }
    }

    private var statusColor: Color {
        if case .error = voice.phase {
            return Color(red: 0.98, green: 0.45, blue: 0.45)
        }
        return .secondary
    }

    // MARK: - Debug-only Simulator Visual Verification Hook

    private func applyDebugSimulatorPreviewIfRequested() {
        #if DEBUG
        guard !previewApplied else { return }
        let args = ProcessInfo.processInfo.arguments
        if args.contains("--preview-device-code") {
            previewApplied = true
            authStore.accessToken = ""
            authStore.refreshToken = ""
            authStore.deviceAuthState = .waiting(
                userCode: "WB7K-4Q9M",
                verificationUri: "https://panel.imperal.io/device"
            )
        } else if args.contains("--preview-live-stage") {
            previewApplied = true
            authStore.accessToken = "preview-token"
            authStore.userEmail = "admin@imperal.io"
            voice.phase = .speaking
            voice.audioLevel = 0.62
            voice.lastUserText = isRu ? "Какие задачи сейчас в работе?" : "What tasks are running right now?"
            voice.lastReplyText = isRu
                ? "У тебя всё стабильно: шлюз и ядро работают ровно, активных инцидентов нет."
                : "Everything looks healthy: gateway and kernel are steady with zero incidents."
        } else if args.contains("--preview-settings") {
            previewApplied = true
            authStore.accessToken = "preview-token"
            authStore.userEmail = "admin@imperal.io"
            showSettings = true
        }
        #endif
    }
}

private struct WatchAudioBars: View {
    let level: Float
    let tint: Color

    private let weights: [CGFloat] = [0.45, 0.85, 1.0, 0.72, 0.92, 0.55]

    var body: some View {
        HStack(spacing: 3) {
            ForEach(0..<weights.count, id: \.self) { idx in
                let clamped = CGFloat(max(0.12, min(1.0, level)))
                let h = max(3, min(14, 3 + clamped * 11 * weights[idx]))
                Capsule()
                    .fill(tint.opacity(0.85))
                    .frame(width: 3, height: h)
            }
        }
        .animation(.easeOut(duration: 0.1), value: level)
    }
}
