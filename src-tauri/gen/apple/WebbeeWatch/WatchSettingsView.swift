import SwiftUI

/// Compact native watchOS settings sheet for standalone WebbeeWatch Live Conversation.
struct WatchSettingsView: View {
    @ObservedObject var authStore: WatchAuthStore
    @ObservedObject var settings: WatchSettingsStore
    @ObservedObject var voice: WatchVoiceSession
    @Environment(\.dismiss) private var dismiss

    private var isRu: Bool { voice.isRu }

    var body: some View {
        NavigationStack {
            List {
                modeAndSpeedSection
                voiceAndDetectionSection
                conversationAndAccountSection
            }
            .navigationTitle(isRu ? "Настройки" : "Settings")
            .navigationBarTitleDisplayMode(.inline)
            .task {
                if settings.availableVoices.isEmpty {
                    await voice.loadAvailableVoices()
                }
            }
        }
    }

    // MARK: - Mode & Speed

    private var modeAndSpeedSection: some View {
        Section(isRu ? "Режим и скорость" : "Mode & Speed") {
            ForEach(WatchVoiceMode.allCases) { option in
                Button {
                    voice.setMode(option)
                } label: {
                    HStack(spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.title(isRu: isRu))
                                .font(.footnote.weight(.semibold))
                                .foregroundColor(.white)
                            Text(option.subtitle(isRu: isRu))
                                .font(.caption2)
                                .foregroundColor(.secondary)
                                .lineLimit(2)
                        }
                        Spacer(minLength: 4)
                        if settings.mode == option {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundColor(Color(red: 0.42, green: 0.39, blue: 1.0))
                        }
                    }
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(isRu ? "Скорость речи" : "Speech speed")
                        .font(.footnote)
                    Spacer()
                    Text(settings.formattedSpeed)
                        .font(.footnote.monospacedDigit().weight(.semibold))
                        .foregroundColor(Color(red: 0.22, green: 0.74, blue: 0.97))
                }

                HStack(spacing: 6) {
                    Button {
                        stepSpeed(direction: -1)
                    } label: {
                        Image(systemName: "minus")
                            .frame(maxWidth: .infinity, minHeight: 28)
                    }
                    .buttonStyle(.bordered)
                    .disabled(settings.playbackSpeed <= (WatchSettingsStore.speedSteps.first ?? 1.0) + 0.01)

                    Button {
                        voice.updatePlaybackSpeed(WatchSettingsStore.defaultSpeed)
                    } label: {
                        Text("1.2×")
                            .font(.caption2.monospacedDigit().weight(.semibold))
                            .frame(maxWidth: .infinity, minHeight: 28)
                    }
                    .buttonStyle(.bordered)

                    Button {
                        stepSpeed(direction: 1)
                    } label: {
                        Image(systemName: "plus")
                            .frame(maxWidth: .infinity, minHeight: 28)
                    }
                    .buttonStyle(.bordered)
                    .disabled(settings.playbackSpeed >= (WatchSettingsStore.speedSteps.last ?? 2.5) - 0.01)
                }
            }
            .padding(.vertical, 2)

            Toggle(isOn: $settings.autoSpeak) {
                Text(isRu ? "Озвучивать ответы" : "Speak replies")
                    .font(.footnote)
            }
            .tint(Color(red: 0.42, green: 0.39, blue: 1.0))
        }
    }

    // MARK: - Voice & VAD

    private var voiceAndDetectionSection: some View {
        Section(isRu ? "Голос и отклик" : "Voice & Response") {
            NavigationLink {
                WatchVoicePickerView(settings: settings, voice: voice)
            } label: {
                HStack {
                    Text(isRu ? "Голос" : "Voice")
                        .font(.footnote)
                    Spacer(minLength: 4)
                    Text(settings.voiceDisplayName(isRu: isRu))
                        .font(.caption2)
                        .foregroundColor(.secondary)
                        .lineLimit(1)
                }
            }

            NavigationLink {
                WatchVadPausePickerView(settings: settings, isRu: isRu)
            } label: {
                HStack {
                    Text(isRu ? "Пауза Live" : "Live pause")
                        .font(.footnote)
                    Spacer(minLength: 4)
                    Text(settings.vadPause.shortLabel)
                        .font(.caption2.monospacedDigit())
                        .foregroundColor(.secondary)
                }
            }

            NavigationLink {
                WatchLanguagePickerView(settings: settings, isRu: isRu)
            } label: {
                HStack {
                    Text(isRu ? "Язык" : "Language")
                        .font(.footnote)
                    Spacer(minLength: 4)
                    Text(settings.languagePref.title(isRu: isRu))
                        .font(.caption2)
                        .foregroundColor(.secondary)
                }
            }

            Toggle(isOn: $settings.hapticsEnabled) {
                Text(isRu ? "Виброотклик" : "Haptics")
                    .font(.footnote)
            }
            .tint(Color(red: 0.42, green: 0.39, blue: 1.0))
        }
    }

    // MARK: - Conversation & Account

    private var conversationAndAccountSection: some View {
        Section(isRu ? "Сессия и аккаунт" : "Session & Account") {
            if voice.conversationId != nil || !voice.lastReplyText.isEmpty {
                Button {
                    voice.startNewConversation()
                    dismiss()
                } label: {
                    Label(isRu ? "Новый диалог" : "New conversation", systemImage: "plus.bubble")
                        .font(.footnote.weight(.medium))
                }
            }

            VStack(alignment: .leading, spacing: 2) {
                Text(authStore.displayAccountLabel)
                    .font(.caption.weight(.semibold))
                    .foregroundColor(.white)
                    .lineLimit(1)
                Text(
                    authStore.isPhoneReachable
                        ? (isRu ? "iPhone рядом · автономный режим активен" : "iPhone nearby · standalone active")
                        : (isRu ? "Автономно (Wi‑Fi / LTE)" : "Standalone (Wi‑Fi / LTE)")
                )
                .font(.caption2)
                .foregroundColor(.secondary)
            }
            .padding(.vertical, 2)

            Button {
                authStore.syncPreferencesFromPhone()
            } label: {
                Label(
                    authStore.isSyncing
                        ? (isRu ? "Обновление…" : "Syncing…")
                        : (isRu ? "Настройки с iPhone" : "Sync iPhone prefs"),
                    systemImage: "arrow.triangle.2.circlepath"
                )
                .font(.footnote)
            }
            .disabled(authStore.isSyncing)

            Button(role: .destructive) {
                voice.stopAll(playStopHaptic: false)
                authStore.signOut()
                dismiss()
            } label: {
                Label(isRu ? "Выйти" : "Sign out", systemImage: "rectangle.portrait.and.arrow.right")
                    .font(.footnote.weight(.medium))
            }
        }
    }

    private func stepSpeed(direction: Int) {
        let steps = WatchSettingsStore.speedSteps
        let current = settings.playbackSpeed
        if direction > 0 {
            if let next = steps.first(where: { $0 > current + 0.01 }) {
                voice.updatePlaybackSpeed(next)
            }
        } else {
            if let prev = steps.last(where: { $0 < current - 0.01 }) {
                voice.updatePlaybackSpeed(prev)
            }
        }
    }
}

// MARK: - Sub-pickers

private struct WatchVoicePickerView: View {
    @ObservedObject var settings: WatchSettingsStore
    @ObservedObject var voice: WatchVoiceSession
    @Environment(\.dismiss) private var dismiss

    private var isRu: Bool { voice.isRu }

    var body: some View {
        List {
            Button {
                settings.voiceId = ""
                dismiss()
            } label: {
                HStack {
                    Text(isRu ? "По умолчанию" : "Account default")
                        .font(.footnote)
                    Spacer()
                    if settings.voiceId.isEmpty {
                        Image(systemName: "checkmark")
                            .foregroundColor(Color(red: 0.42, green: 0.39, blue: 1.0))
                    }
                }
            }

            if settings.isLoadingVoices && settings.availableVoices.isEmpty {
                HStack(spacing: 8) {
                    ProgressView()
                    Text(isRu ? "Загружаю голоса…" : "Loading voices…")
                        .font(.caption2)
                        .foregroundColor(.secondary)
                }
            }

            ForEach(settings.availableVoices) { item in
                Button {
                    settings.voiceId = item.id
                    dismiss()
                } label: {
                    HStack(spacing: 6) {
                        VStack(alignment: .leading, spacing: 1) {
                            Text(item.label)
                                .font(.footnote.weight(.medium))
                                .foregroundColor(.white)
                            if let detail = item.detail, !detail.isEmpty {
                                Text(detail)
                                    .font(.caption2)
                                    .foregroundColor(.secondary)
                                    .lineLimit(1)
                            }
                        }
                        Spacer(minLength: 4)
                        if settings.voiceId == item.id {
                            Image(systemName: "checkmark")
                                .foregroundColor(Color(red: 0.42, green: 0.39, blue: 1.0))
                        }
                    }
                }
            }

            Button {
                Task {
                    await voice.loadAvailableVoices(force: true)
                }
            } label: {
                Label(isRu ? "Обновить список" : "Refresh voices", systemImage: "arrow.clockwise")
                    .font(.caption)
            }
            .disabled(settings.isLoadingVoices)
        }
        .navigationTitle(isRu ? "Голос" : "Voice")
        .task {
            if settings.availableVoices.isEmpty {
                await voice.loadAvailableVoices()
            }
        }
    }
}

private struct WatchVadPausePickerView: View {
    @ObservedObject var settings: WatchSettingsStore
    let isRu: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            ForEach(WatchVadPause.allCases) { item in
                Button {
                    settings.vadPause = item
                    dismiss()
                } label: {
                    HStack {
                        Text(item.title(isRu: isRu))
                            .font(.footnote)
                        Spacer()
                        if settings.vadPause == item {
                            Image(systemName: "checkmark")
                                .foregroundColor(Color(red: 0.42, green: 0.39, blue: 1.0))
                        }
                    }
                }
            }
        }
        .navigationTitle(isRu ? "Пауза Live" : "Live Pause")
    }
}

private struct WatchLanguagePickerView: View {
    @ObservedObject var settings: WatchSettingsStore
    let isRu: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        List {
            ForEach(WatchLanguagePref.allCases) { item in
                Button {
                    settings.languagePref = item
                    dismiss()
                } label: {
                    HStack {
                        Text(item.title(isRu: isRu))
                            .font(.footnote)
                        Spacer()
                        if settings.languagePref == item {
                            Image(systemName: "checkmark")
                                .foregroundColor(Color(red: 0.42, green: 0.39, blue: 1.0))
                        }
                    }
                }
            }
        }
        .navigationTitle(isRu ? "Язык" : "Language")
    }
}
