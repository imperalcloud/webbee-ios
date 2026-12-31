import SwiftUI

/// Canonical dark-theme color tokens synced with @imperal/design-tokens v0.11.0.
enum ImperalWatchTokens {
    static let surface0 = Color(red: 0.035, green: 0.035, blue: 0.043)      // --imp-color-surface-0
    static let surfaceCard = Color(red: 0.078, green: 0.078, blue: 0.082)   // --imp-color-surface-card
    static let borderSubtle = Color(red: 0.196, green: 0.196, blue: 0.227)  // --imp-color-border-subtle
    static let text = Color(red: 0.980, green: 0.980, blue: 0.980)          // --imp-color-text
    static let textMuted = Color(red: 0.631, green: 0.631, blue: 0.667)     // --imp-color-text-muted
    static let primary = Color(red: 0.145, green: 0.388, blue: 0.922)       // --imp-color-primary (--imp-blue-600)
    static let accent = Color(red: 0.376, green: 0.647, blue: 0.980)        // --imp-color-accent (--imp-blue-400)
    static let info = Color(red: 0.576, green: 0.773, blue: 0.992)          // --imp-color-info (--imp-blue-300)
    static let guide = Color(red: 0.655, green: 0.545, blue: 0.980)         // Guide commentary tint
    static let success = Color(red: 0.290, green: 0.871, blue: 0.502)       // --imp-color-success (--imp-green-400)
    static let warning = Color(red: 0.980, green: 0.800, blue: 0.082)       // --imp-color-warning (--imp-yellow-400)
    static let danger = Color(red: 0.973, green: 0.443, blue: 0.443)        // --imp-color-danger (--imp-red-400)
    static let dangerFill = Color(red: 0.937, green: 0.267, blue: 0.267)    // --imp-red-500 (high-energy recording fill)
}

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
    @StateObject private var liveStream = WatchLiveStreamStore()
    @Environment(\.scenePhase) private var scenePhase
    @State private var activeTab: Int = 0
    @State private var showSettings = false
    @State private var showAccountEditor = false
    @State private var accountDraft = ""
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
                TabView(selection: $activeTab) {
                    voiceStageView
                        .tag(0)

                    WatchLiveStreamView(
                        authStore: authStore,
                        liveStream: liveStream,
                        isRu: isRu,
                        onOpenVoice: {
                            withAnimation(.easeInOut(duration: 0.2)) {
                                activeTab = 0
                            }
                        }
                    )
                    .tag(1)
                }
                .tabViewStyle(.page)
            }
        }
        .onAppear {
            authStore.onLiveStreamPayload = { [weak liveStream] payload in
                liveStream?.applyPhonePayload(payload)
            }
            authStore.activateSession()
            applyDebugSimulatorPreviewIfRequested()
            if authStore.isAuthenticated && !isDebugSimulatorPreview {
                liveStream.startPolling(authStore: authStore, isRu: isRu)
            }
        }
        .onDisappear {
            liveStream.stopPolling()
        }
        .onChange(of: scenePhase) { _, newPhase in
            guard authStore.isAuthenticated, !isDebugSimulatorPreview else { return }
            if newPhase == .active {
                liveStream.startPolling(authStore: authStore, isRu: isRu)
                Task {
                    _ = await authStore.ensureFreshAccessToken(force: false)
                }
            } else if newPhase == .background {
                liveStream.stopPolling()
            }
        }
        .onChange(of: voice.phase) { _, _ in
            guard !isDebugSimulatorPreview else { return }
            liveStream.applyLocalVoiceFallbackIfIdle(voice: voice, isRu: isRu)
        }
        .onChange(of: voice.currentGuideText) { _, _ in
            guard !isDebugSimulatorPreview else { return }
            liveStream.applyLocalVoiceFallbackIfIdle(voice: voice, isRu: isRu)
        }
        .onChange(of: voice.activityItems.count) { _, _ in
            guard !isDebugSimulatorPreview else { return }
            liveStream.applyLocalVoiceFallbackIfIdle(voice: voice, isRu: isRu)
        }
        .task(id: authStore.isAuthenticated) {
            guard authStore.isAuthenticated, !isDebugSimulatorPreview else {
                liveStream.stopPolling()
                return
            }
            liveStream.startPolling(authStore: authStore, isRu: isRu)
            _ = await authStore.ensureFreshAccessToken(force: false)
            await authStore.refreshProfileIfNeeded()
            await voice.loadAvailableVoices()
        }
        .sheet(isPresented: $showSettings) {
            WatchSettingsView(authStore: authStore, settings: settings, voice: voice)
        }
        .sheet(isPresented: $showAccountEditor) {
            watchAccountEditorSheet
        }
    }

    private var watchAccountEditorSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 8) {
                    Text(
                        isRu
                            ? "Укажи email или ник Imperal, чтобы запрос входа пришёл на твои устройства."
                            : "Enter your Imperal email or nickname so sign-in alerts reach your devices."
                    )
                    .font(.caption2)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)

                    TextField(
                        isRu ? "email или ник" : "email or nickname",
                        text: $accountDraft
                    )
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled(true)
                    .font(.footnote)

                    Button {
                        authStore.setManualSignInAccount(accountDraft)
                        showAccountEditor = false
                    } label: {
                        Text(isRu ? "Сохранить" : "Save")
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(ImperalWatchTokens.primary)

                    if !authStore.effectiveSignInAccount.isEmpty {
                        Button(role: .destructive) {
                            accountDraft = ""
                            authStore.setManualSignInAccount("")
                            showAccountEditor = false
                        } label: {
                            Text(isRu ? "Сбросить" : "Clear")
                                .font(.caption2.weight(.medium))
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
            }
            .navigationTitle(isRu ? "Аккаунт" : "Account")
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    // MARK: - Backdrop

    private var backgroundBackdrop: some View {
        ZStack {
            ImperalWatchTokens.surface0.ignoresSafeArea()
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
                        .fill(ImperalWatchTokens.primary.opacity(0.24))
                        .frame(width: 46, height: 46)

                    Image("WebbeeOrb")
                        .resizable()
                        .scaledToFill()
                        .frame(width: 38, height: 38)
                        .clipShape(Circle())
                        .overlay(
                            Circle()
                                .stroke(
                                    LinearGradient(
                                        colors: [
                                            ImperalWatchTokens.primary,
                                            ImperalWatchTokens.info,
                                        ],
                                        startPoint: .topLeading,
                                        endPoint: .bottomTrailing
                                    ),
                                    lineWidth: 1.5
                                )
                        )
                        .shadow(color: ImperalWatchTokens.primary.opacity(0.45), radius: 6, y: 1)
                }

                Text("Webbee")
                    .font(.subheadline.weight(.semibold))
                    .foregroundColor(ImperalWatchTokens.text)

                switch authStore.deviceAuthState {
                case .idle:
                    Text(
                        isRu
                            ? "Отдельная сессия часов: войди по коду или через iPhone."
                            : "Independent Watch session: sign in with code or via iPhone."
                    )
                    .font(.caption2)
                    .foregroundColor(ImperalWatchTokens.textMuted)
                    .multilineTextAlignment(.center)

                    Button {
                        accountDraft = authStore.effectiveSignInAccount
                        showAccountEditor = true
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "person.crop.circle")
                                .font(.caption2)
                                .foregroundColor(ImperalWatchTokens.accent)
                            Text(
                                authStore.effectiveSignInAccount.isEmpty
                                    ? (isRu ? "Указать аккаунт" : "Set account")
                                    : authStore.effectiveSignInAccount
                            )
                            .font(.caption2.weight(.medium))
                            .lineLimit(1)
                            .truncationMode(.middle)
                            Spacer(minLength: 2)
                            Image(systemName: "pencil")
                                .font(.system(size: 9, weight: .semibold))
                                .foregroundColor(ImperalWatchTokens.textMuted)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background(ImperalWatchTokens.surfaceCard)
                        .overlay(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .stroke(ImperalWatchTokens.borderSubtle, lineWidth: 0.75)
                        )
                        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)

                    Button {
                        authStore.startStandaloneDeviceSignIn(autoApproveViaPhone: false)
                    } label: {
                        Label(
                            isRu ? "Войти по коду" : "Sign in with Code",
                            systemImage: "key.fill"
                        )
                        .font(.footnote.weight(.semibold))
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(ImperalWatchTokens.primary)

                    Button {
                        authStore.pairViaPairedPhone()
                    } label: {
                        Label(
                            authStore.isSyncing
                                ? (isRu ? "Подтверждение…" : "Approving…")
                                : (isRu ? "Войти через iPhone" : "Pair via iPhone"),
                            systemImage: "iphone.and.arrow.forward"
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
                            .background(ImperalWatchTokens.surfaceCard)
                            .overlay(
                                RoundedRectangle(cornerRadius: 9, style: .continuous)
                                    .stroke(ImperalWatchTokens.accent.opacity(0.65), lineWidth: 1)
                            )
                            .clipShape(RoundedRectangle(cornerRadius: 9, style: .continuous))

                        Text(compactVerificationHost(verificationUri))
                            .font(.caption2)
                            .foregroundColor(ImperalWatchTokens.info)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)

                        if !authStore.effectiveSignInAccount.isEmpty {
                            Text(
                                isRu
                                    ? "Запрос: \(authStore.effectiveSignInAccount)"
                                    : "Sent to: \(authStore.effectiveSignInAccount)"
                            )
                            .font(.system(size: 10))
                            .foregroundColor(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        }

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
                            .foregroundColor(ImperalWatchTokens.success)
                        Text(isRu ? "Подключено" : "Connected")
                            .font(.footnote.weight(.semibold))
                    }

                case .expired:
                    Text(isRu ? "Код истёк. Запроси новый." : "Code expired. Try again.")
                        .font(.caption2)
                        .foregroundColor(ImperalWatchTokens.danger)
                        .multilineTextAlignment(.center)

                    Button {
                        authStore.startStandaloneDeviceSignIn()
                    } label: {
                        Text(isRu ? "Новый код" : "New Code")
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(ImperalWatchTokens.primary)

                case .failed(let msg):
                    Text(msg)
                        .font(.caption2)
                        .foregroundColor(ImperalWatchTokens.danger)
                        .multilineTextAlignment(.center)

                    Button {
                        authStore.startStandaloneDeviceSignIn()
                    } label: {
                        Text(isRu ? "Повторить" : "Retry")
                            .font(.footnote.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(ImperalWatchTokens.primary)
                }

                if let err = authStore.lastSyncError, !err.isEmpty {
                    Text(err)
                        .font(.caption2)
                        .foregroundColor(ImperalWatchTokens.danger)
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
                                        ? ImperalWatchTokens.primary
                                        : ImperalWatchTokens.surfaceCard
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
                            .foregroundColor(ImperalWatchTokens.info)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 4)
                            .background(Capsule().fill(ImperalWatchTokens.surfaceCard))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isRu ? "Скорость речи" : "Speech speed")

                    Spacer(minLength: 2)

                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            activeTab = 1
                        }
                    } label: {
                        ZStack(alignment: .topTrailing) {
                            Image(systemName: "sparkles")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundColor(
                                    liveStream.snapshot.active
                                        ? ImperalWatchTokens.info
                                        : .white.opacity(0.78)
                                )
                                .frame(width: 24, height: 24)
                                .background(
                                    Circle().fill(
                                        liveStream.snapshot.active
                                            ? ImperalWatchTokens.primary.opacity(0.28)
                                            : Color.white.opacity(0.12)
                                    )
                                )
                            if liveStream.snapshot.active {
                                Circle()
                                    .fill(
                                        liveStream.snapshot.waitingCount > 0
                                            ? ImperalWatchTokens.warning
                                            : ImperalWatchTokens.success
                                    )
                                    .frame(width: 6, height: 6)
                                    .offset(x: 1, y: -1)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isRu ? "Live-поток мыслей" : "Live Thought Stream")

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

                // Hero Interactive Webbee Voice Orb (centered circular Webbee icon like iPhone; tap orb to start/stop/barge-in)
                Button {
                    voice.togglePrimaryAction()
                } label: {
                    ZStack {
                        // Outer soft pulse halo reacting to live mic/TTS levels
                        Circle()
                            .fill(orbPrimaryColor.opacity(haloOpacity))
                            .frame(width: 96, height: 96)
                            .scaleEffect(orbScale)
                            .animation(.easeOut(duration: 0.12), value: voice.audioLevel)
                            .animation(.easeInOut(duration: 0.35), value: voice.phase)

                        // Glowing phase ring around the Webbee circle
                        Circle()
                            .stroke(
                                LinearGradient(
                                    colors: [orbPrimaryColor, orbSecondaryColor],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                ),
                                lineWidth: voice.phase == .idle ? 2.0 : 2.6
                            )
                            .opacity(ringOpacity)
                            .frame(width: 82, height: 82)
                            .scaleEffect(0.94 + CGFloat(voice.audioLevel) * 0.14)
                            .animation(.easeOut(duration: 0.12), value: voice.audioLevel)

                        // Centered circular Webbee icon (matching iPhone Live Voice orb)
                        Image("WebbeeOrb")
                            .resizable()
                            .scaledToFill()
                            .frame(width: 68, height: 68)
                            .clipShape(Circle())
                            .overlay(
                                Circle()
                                    .stroke(orbPrimaryColor.opacity(0.85), lineWidth: 1.8)
                            )
                            .shadow(color: orbPrimaryColor.opacity(0.5), radius: 10, x: 0, y: 2)

                        // Corner phase badge (matching iPhone .imp-voice-orb-badge)
                        ZStack {
                            Circle()
                                .fill(orbPrimaryColor)
                                .frame(width: 22, height: 22)
                                .overlay(
                                    Circle()
                                        .stroke(Color.black, lineWidth: 2)
                                )
                            Image(systemName: orbSymbolName)
                                .font(.system(size: 10, weight: .bold))
                                .foregroundColor(.white)
                        }
                        .offset(x: 24, y: 24)
                    }
                    .frame(width: 98, height: 98)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(statusLabel)

                // Live equalizer bars while listening, speaking, or steering a marathon turn
                if voice.phase == .listening || voice.phase == .speaking || voice.isSteeringMicActive {
                    WatchAudioBars(level: voice.audioLevel, tint: voice.isSteeringMicActive ? ImperalWatchTokens.danger : orbSecondaryColor)
                        .frame(height: 10)
                }

                // Concise status label (shows live phase / Guide step while working)
                Text(statusLabel)
                    .font(.caption2.weight(.medium))
                    .foregroundColor(statusColor)
                    .multilineTextAlignment(.center)
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)

                // Marathon controls while Webbee is working: ask a follow-up question without cancelling, or stop
                if voice.phase == .thinking && voice.isFullDuplexWS {
                    HStack(spacing: 6) {
                        Button {
                            voice.toggleFollowUpQuestion()
                        } label: {
                            Label(
                                voice.isSteeringMicActive
                                    ? (isRu ? "Отправить" : "Send")
                                    : (isRu ? "Уточнить" : "Follow-up"),
                                systemImage: voice.isSteeringMicActive ? "arrow.up.circle.fill" : "mic.fill"
                            )
                            .font(.caption2.weight(.semibold))
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(
                            voice.isSteeringMicActive
                                ? ImperalWatchTokens.dangerFill
                                : ImperalWatchTokens.primary
                        )
                        .controlSize(.mini)

                        Button {
                            voice.stopAll()
                        } label: {
                            Image(systemName: "stop.fill")
                                .font(.system(size: 10, weight: .bold))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.mini)
                        .accessibilityLabel(isRu ? "Остановить" : "Stop")
                    }
                }

                if !voice.queuedSteerText.isEmpty && voice.phase == .thinking {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.turn.down.right")
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundColor(ImperalWatchTokens.info)
                        Text(voice.queuedSteerText)
                            .font(.system(size: 10))
                            .foregroundColor(ImperalWatchTokens.text.opacity(0.92))
                            .lineLimit(2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 4)
                    .background(ImperalWatchTokens.primary.opacity(0.18))
                    .overlay(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .stroke(ImperalWatchTokens.accent.opacity(0.32), lineWidth: 0.75)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                }

                // Live Guide commentary & action steps feed (eliminates blind waiting on Watch)
                if !voice.currentGuideText.isEmpty || !voice.activityItems.isEmpty {
                    liveActivityCard
                }

                // Quick actions only when idle with a previous reply; tapping the center orb stops any active phase
                if voice.phase == .idle && !voice.lastReplyText.isEmpty {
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

                // Latest user prompt (including live partial STT) + streaming Webbee reply
                if !voice.lastReplyText.isEmpty || !voice.lastUserText.isEmpty {
                    VStack(alignment: .leading, spacing: 5) {
                        if !voice.lastUserText.isEmpty {
                            HStack(alignment: .top, spacing: 4) {
                                if voice.phase == .listening {
                                    Circle()
                                        .fill(ImperalWatchTokens.danger)
                                        .frame(width: 5, height: 5)
                                        .padding(.top, 4)
                                }
                                Text(voice.lastUserText)
                                    .font(.caption2)
                                    .foregroundColor(voice.phase == .listening ? .white.opacity(0.92) : .secondary)
                                    .lineLimit(3)
                            }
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
                    .background(ImperalWatchTokens.surfaceCard)
                    .overlay(
                        RoundedRectangle(cornerRadius: 11, style: .continuous)
                            .stroke(ImperalWatchTokens.borderSubtle, lineWidth: 0.75)
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 10)
        }
    }

    // MARK: - Live Guide & Action Steps Card

    private var liveActivityCard: some View {
        let isWorking = voice.phase == .thinking || voice.phase == .transcribing
        let actionSteps = voice.activityItems.filter { $0.kind != .guide }
        let recentSteps = Array(actionSteps.suffix(4))

        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 4) {
                Image(systemName: "safari.fill")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.accent)

                Text("Webbee")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.info)

                Spacer(minLength: 2)

                if isWorking {
                    ProgressView()
                        .scaleEffect(0.55)
                        .frame(width: 12, height: 12)
                }
            }

            if !voice.currentGuideText.isEmpty {
                Text(voice.currentGuideText)
                    .font(.caption2.weight(.medium))
                    .foregroundColor(.white.opacity(0.95))
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !recentSteps.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(recentSteps) { item in
                        HStack(alignment: .top, spacing: 4) {
                            activityIcon(for: item, isWorking: isWorking)
                                .frame(width: 11, height: 11)
                                .padding(.top, 1.5)

                            VStack(alignment: .leading, spacing: 1) {
                                Text(item.label)
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundColor(.white.opacity(0.86))
                                    .lineLimit(2)
                                if let detail = item.detail, !detail.isEmpty {
                                    Text(detail)
                                        .font(.system(size: 9))
                                        .foregroundColor(.secondary)
                                        .lineLimit(2)
                                }
                            }
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(ImperalWatchTokens.primary.opacity(0.14))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(ImperalWatchTokens.accent.opacity(0.32), lineWidth: 0.8)
        )
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    @ViewBuilder
    private func activityIcon(for item: WatchActivityItem, isWorking: Bool) -> some View {
        switch item.kind {
        case .thinking:
            Image(systemName: "brain.head.profile")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(ImperalWatchTokens.info)
        case .guide:
            Image(systemName: "safari.fill")
                .font(.system(size: 9, weight: .semibold))
                .foregroundColor(ImperalWatchTokens.accent)
        case .step, .tool:
            if let ok = item.ok {
                Image(systemName: ok ? "checkmark.circle.fill" : "xmark.circle.fill")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundColor(ok ? ImperalWatchTokens.success : ImperalWatchTokens.danger)
            } else if isWorking {
                ProgressView()
                    .scaleEffect(0.45)
            } else {
                Image(systemName: "wrench.and.screwdriver.fill")
                    .font(.system(size: 8.5, weight: .semibold))
                    .foregroundColor(ImperalWatchTokens.warning)
            }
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
        case .idle: return ImperalWatchTokens.primary
        case .listening: return ImperalWatchTokens.dangerFill
        case .transcribing, .thinking: return ImperalWatchTokens.warning
        case .speaking: return ImperalWatchTokens.success
        case .error: return ImperalWatchTokens.danger
        }
    }

    private var orbSecondaryColor: Color {
        switch voice.phase {
        case .idle: return ImperalWatchTokens.info
        case .listening: return ImperalWatchTokens.danger
        case .transcribing, .thinking: return ImperalWatchTokens.accent
        case .speaking: return ImperalWatchTokens.info
        case .error: return ImperalWatchTokens.dangerFill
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
                ? (ru ? "Слушаю… · тап стоп" : "Listening… · tap to stop")
                : (ru ? "Нажми для отправки" : "Tap to send")
        case .transcribing:
            return ru ? "Распознаю…" : "Understanding…"
        case .thinking:
            if !voice.livePhaseLabel.isEmpty {
                return voice.livePhaseLabel
            }
            return ru ? "Думаю…" : "Thinking…"
        case .speaking:
            return ru ? "Говорю… · тап стоп" : "Speaking… · tap to stop"
        case .error(let msg):
            return msg
        }
    }

    private var statusColor: Color {
        if case .error = voice.phase {
            return ImperalWatchTokens.danger
        }
        return ImperalWatchTokens.textMuted
    }

    // MARK: - Debug-only Simulator Visual Verification Hook

    private var isDebugSimulatorPreview: Bool {
        #if DEBUG
        return ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("--preview-") }
        #else
        return false
        #endif
    }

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
            voice.phase = .thinking
            voice.audioLevel = 0.48
            voice.livePhaseLabel = isRu ? "Webbee оценивает задачу…" : "Webbee assessing…"
            voice.currentGuideText = isRu
                ? "Уже проверяю статус кластера и последние задачи — через пару секунд расскажу."
                : "Checking cluster health and active tasks right now — I will report back in a moment."
            voice.activityItems = [
                WatchActivityItem(
                    id: "step_1",
                    kind: .tool,
                    label: isRu ? "Команда на сервере" : "Server command",
                    detail: "uptime && systemctl is-active",
                    ok: true
                ),
                WatchActivityItem(
                    id: "step_2",
                    kind: .step,
                    label: isRu ? "Сверяю метрики шлюза" : "Checking gateway metrics",
                    detail: nil,
                    ok: nil
                ),
            ]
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
