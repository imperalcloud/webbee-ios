import SwiftUI

@main
struct WebbeeWatchApp: App {
    @StateObject private var authStore = WatchAuthStore()

    var body: some Scene {
        WindowGroup {
            WatchRootView(authStore: authStore)
        }
    }
}

struct WatchRootView: View {
    @ObservedObject var authStore: WatchAuthStore
    @StateObject private var voice: WatchVoiceSession

    init(authStore: WatchAuthStore) {
        self.authStore = authStore
        _voice = StateObject(wrappedValue: WatchVoiceSession(authStore: authStore))
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            if !authStore.isAuthenticated {
                unauthenticatedView
            } else {
                voiceStageView
            }
        }
        .onAppear {
            authStore.activateSession()
        }
    }

    private var unauthenticatedView: some View {
        ScrollView {
            VStack(spacing: 10) {
                Circle()
                    .fill(
                        LinearGradient(
                            colors: [Color(red: 0.42, green: 0.39, blue: 1.0), Color(red: 0.22, green: 0.74, blue: 0.97)],
                            startPoint: .topLeading,
                            endPoint: .bottomTrailing
                        )
                    )
                    .frame(width: 44, height: 44)
                    .overlay(
                        Image(systemName: "waveform")
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundColor(.white)
                    )

                Text("Webbee")
                    .font(.headline)
                    .foregroundColor(.white)

                Text(authStore.isRu ? "Войди в Webbee на iPhone для живого голоса." : "Sign in on iPhone to start live voice.")
                    .font(.footnote)
                    .foregroundColor(.secondary)
                    .multilineTextAlignment(.center)

                if let err = authStore.lastSyncError, !err.isEmpty {
                    Text(err)
                        .font(.caption2)
                        .foregroundColor(Color(red: 0.98, green: 0.45, blue: 0.45))
                        .multilineTextAlignment(.center)
                }

                Button {
                    authStore.requestSyncFromPhone()
                } label: {
                    Label(authStore.isRu ? "Синхр. iPhone" : "Sync iPhone", systemImage: "arrow.triangle.2.circlepath")
                        .font(.footnote.weight(.semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(red: 0.42, green: 0.39, blue: 1.0))
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
        }
    }

    private var voiceStageView: some View {
        ScrollView {
            VStack(spacing: 10) {
                // Compact Live / Tap mode selector
                HStack(spacing: 6) {
                    modePill(.live)
                    modePill(.push)
                }

                // Central interactive Voice Orb
                Button {
                    voice.togglePrimaryAction()
                } label: {
                    ZStack {
                        // Outer reactive halo
                        Circle()
                            .fill(orbPrimaryColor.opacity(haloOpacity))
                            .frame(width: 96, height: 96)
                            .scaleEffect(orbScale)
                            .animation(.easeOut(duration: 0.14), value: voice.audioLevel)
                            .animation(.easeInOut(duration: 0.5), value: voice.phase)

                        // Core orb
                        Circle()
                            .fill(
                                LinearGradient(
                                    colors: [orbPrimaryColor, orbSecondaryColor],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .frame(width: 72, height: 72)
                            .shadow(color: orbPrimaryColor.opacity(0.45), radius: 10, x: 0, y: 2)

                        Image(systemName: orbSymbolName)
                            .font(.system(size: 26, weight: .semibold))
                            .foregroundColor(.white)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel(statusLabel)

                // Concise status label
                Text(statusLabel)
                    .font(.caption.weight(.medium))
                    .foregroundColor(statusColor)
                    .multilineTextAlignment(.center)

                // Stop button when active
                if voice.phase != .idle {
                    Button(role: .destructive) {
                        voice.stopAll()
                    } label: {
                        Label(authStore.isRu ? "Стоп" : "Stop", systemImage: "xmark")
                            .font(.caption2.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }

                // Latest Webbee reply (scrollable with Digital Crown)
                if !voice.lastReplyText.isEmpty {
                    VStack(alignment: .leading, spacing: 4) {
                        if !voice.lastUserText.isEmpty {
                            Text(voice.lastUserText)
                                .font(.caption2)
                                .foregroundColor(.secondary)
                                .lineLimit(2)
                        }
                        Text(voice.lastReplyText)
                            .font(.footnote)
                            .foregroundColor(.white)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(Color.white.opacity(0.08))
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                }
            }
            .padding(.horizontal, 6)
            .padding(.bottom, 8)
        }
    }

    private func modePill(_ target: WatchVoiceMode) -> some View {
        let active = voice.mode == target
        let label = target == .live
            ? "Live"
            : (authStore.isRu ? "Кнопка" : "Tap")
        return Button {
            voice.setMode(target)
        } label: {
            Text(label)
                .font(.caption2.weight(active ? .semibold : .regular))
                .foregroundColor(active ? .white : .secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(
                    Capsule()
                        .fill(active ? Color(red: 0.42, green: 0.39, blue: 1.0) : Color.white.opacity(0.1))
                )
        }
        .buttonStyle(.plain)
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
            return 1.04
        case .transcribing, .thinking:
            return 0.96
        default:
            return 0.88
        }
    }

    private var haloOpacity: Double {
        switch voice.phase {
        case .listening: return 0.35 + Double(voice.audioLevel) * 0.3
        case .speaking: return 0.35
        case .transcribing, .thinking: return 0.28
        default: return 0.18
        }
    }

    private var statusLabel: String {
        let ru = authStore.isRu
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
            return ru ? "Говорю…" : "Speaking…"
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
}
