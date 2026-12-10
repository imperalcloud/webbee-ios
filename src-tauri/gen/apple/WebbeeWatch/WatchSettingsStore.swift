import Combine
import Foundation

enum WatchVoiceMode: String, CaseIterable, Identifiable {
    case live
    case push

    var id: String { rawValue }

    func title(isRu: Bool) -> String {
        switch self {
        case .live: return "Live"
        case .push: return isRu ? "Кнопка" : "Tap"
        }
    }

    func subtitle(isRu: Bool) -> String {
        switch self {
        case .live:
            return isRu ? "Свободные руки · авто-пауза" : "Hands-free · auto-pause"
        case .push:
            return isRu ? "Нажал — сказал — нажал" : "Tap to talk, tap to send"
        }
    }
}

enum WatchVadPause: String, CaseIterable, Identifiable {
    case fast
    case normal
    case relaxed

    var id: String { rawValue }

    var silenceSeconds: TimeInterval {
        switch self {
        case .fast: return 0.65
        case .normal: return 0.90
        case .relaxed: return 1.35
        }
    }

    var shortLabel: String {
        switch self {
        case .fast: return "0.65s"
        case .normal: return "0.9s"
        case .relaxed: return "1.35s"
        }
    }

    func title(isRu: Bool) -> String {
        switch self {
        case .fast: return isRu ? "Быстро (0.65с)" : "Fast (0.65s)"
        case .normal: return isRu ? "Обычно (0.9с)" : "Normal (0.9s)"
        case .relaxed: return isRu ? "Спокойно (1.35с)" : "Relaxed (1.35s)"
        }
    }
}

enum WatchLanguagePref: String, CaseIterable, Identifiable {
    case auto
    case ru
    case en

    var id: String { rawValue }

    func title(isRu: Bool) -> String {
        switch self {
        case .auto: return isRu ? "Авто" : "Auto"
        case .ru: return "Русский"
        case .en: return "English"
        }
    }
}

struct WatchVoiceOption: Identifiable, Equatable, Hashable {
    let id: String
    let label: String
    let detail: String?

    init(id: String, label: String, detail: String? = nil) {
        self.id = id
        self.label = label
        self.detail = detail
    }
}

/// Persistent compact settings for standalone WebbeeWatch Live Conversation.
@MainActor
final class WatchSettingsStore: ObservableObject {
    static let speedSteps: [Double] = [1.0, 1.2, 1.4, 1.6, 1.8, 2.0, 2.5]
    static let defaultSpeed: Double = 1.2

    @Published var mode: WatchVoiceMode {
        didSet { defaults.set(mode.rawValue, forKey: Keys.mode) }
    }

    @Published var playbackSpeed: Double {
        didSet {
            let clamped = Self.clampSpeed(playbackSpeed)
            if clamped != playbackSpeed {
                playbackSpeed = clamped
                return
            }
            defaults.set(clamped, forKey: Keys.playbackSpeed)
        }
    }

    /// Empty string means account default voice on gateway.
    @Published var voiceId: String {
        didSet { defaults.set(voiceId, forKey: Keys.voiceId) }
    }

    @Published var vadPause: WatchVadPause {
        didSet { defaults.set(vadPause.rawValue, forKey: Keys.vadPause) }
    }

    @Published var languagePref: WatchLanguagePref {
        didSet { defaults.set(languagePref.rawValue, forKey: Keys.languagePref) }
    }

    @Published var autoSpeak: Bool {
        didSet { defaults.set(autoSpeak, forKey: Keys.autoSpeak) }
    }

    @Published var hapticsEnabled: Bool {
        didSet { defaults.set(hapticsEnabled, forKey: Keys.hapticsEnabled) }
    }

    @Published var availableVoices: [WatchVoiceOption] = []
    @Published var isLoadingVoices: Bool = false

    private let defaults: UserDefaults

    private enum Keys {
        static let mode = "webbee_watch_mode"
        static let playbackSpeed = "webbee_watch_playback_speed"
        static let voiceId = "webbee_watch_voice_id"
        static let vadPause = "webbee_watch_vad_pause"
        static let languagePref = "webbee_watch_lang_pref"
        static let autoSpeak = "webbee_watch_auto_speak"
        static let hapticsEnabled = "webbee_watch_haptics"
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults

        let rawMode = defaults.string(forKey: Keys.mode) ?? WatchVoiceMode.live.rawValue
        self.mode = WatchVoiceMode(rawValue: rawMode) ?? .live

        if defaults.object(forKey: Keys.playbackSpeed) != nil {
            self.playbackSpeed = Self.clampSpeed(defaults.double(forKey: Keys.playbackSpeed))
        } else {
            self.playbackSpeed = Self.defaultSpeed
        }

        self.voiceId = defaults.string(forKey: Keys.voiceId) ?? ""

        let rawVad = defaults.string(forKey: Keys.vadPause) ?? WatchVadPause.normal.rawValue
        self.vadPause = WatchVadPause(rawValue: rawVad) ?? .normal

        let rawLang = defaults.string(forKey: Keys.languagePref) ?? WatchLanguagePref.auto.rawValue
        self.languagePref = WatchLanguagePref(rawValue: rawLang) ?? .auto

        if defaults.object(forKey: Keys.autoSpeak) != nil {
            self.autoSpeak = defaults.bool(forKey: Keys.autoSpeak)
        } else {
            self.autoSpeak = true
        }

        if defaults.object(forKey: Keys.hapticsEnabled) != nil {
            self.hapticsEnabled = defaults.bool(forKey: Keys.hapticsEnabled)
        } else {
            self.hapticsEnabled = true
        }
    }

    static func clampSpeed(_ raw: Double) -> Double {
        guard raw.isFinite else { return defaultSpeed }
        return max(1.0, min(2.5, (raw * 100.0).rounded() / 100.0))
    }

    var formattedSpeed: String {
        let rounded = (playbackSpeed * 10.0).rounded() / 10.0
        if rounded == rounded.rounded() {
            return String(format: "%.1f×", rounded)
        }
        return String(format: "%.1f×", rounded)
    }

    func cyclePlaybackSpeed() -> Double {
        let current = playbackSpeed
        if let next = Self.speedSteps.first(where: { $0 > current + 0.01 }) {
            playbackSpeed = next
        } else {
            playbackSpeed = Self.speedSteps.first ?? 1.0
        }
        return playbackSpeed
    }

    func resolvedIsRu(syncedPhoneLanguage: String) -> Bool {
        switch languagePref {
        case .ru:
            return true
        case .en:
            return false
        case .auto:
            let clean = syncedPhoneLanguage.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if clean.hasPrefix("ru") { return true }
            if clean.hasPrefix("en") { return false }
            return Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true
        }
    }

    func voiceDisplayName(isRu: Bool) -> String {
        let trimmed = voiceId.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            return isRu ? "По умолчанию" : "Default"
        }
        if let match = availableVoices.first(where: { $0.id == trimmed }) {
            return match.label
        }
        return trimmed
    }
}
