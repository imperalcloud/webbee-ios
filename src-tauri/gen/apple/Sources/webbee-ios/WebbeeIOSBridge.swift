import AVFoundation
import Foundation
import UIKit
import WatchConnectivity
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Native iOS runtime bridge for Webbee Mobile (Tauri v2):
/// 1. Configures AVAudioSession for simultaneous WKWebView microphone capture and loud speaker TTS playback.
/// 2. Syncs authenticated Imperal session credentials (`access_token` + `refresh_token` + `gateway_url`)
///    to the paired Apple Watch (`WebbeeWatch`) via WatchConnectivity.
/// 3. Drives iOS Dynamic Island & Lock Screen Live Activity (`WebbeeIsland`) during Live Voice sessions.
@objc(WebbeeIOSBridge)
public final class WebbeeIOSBridge: NSObject, WCSessionDelegate {
    @objc public static let shared = WebbeeIOSBridge()

    private var lastSyncedDigest: String = ""
    private var syncTimer: Timer?
    private var started = false
    private var currentLiveActivityId: String?
    private var isVoiceChatAudioMode = false

    private override init() {
        super.init()
    }

    @objc public func start() {
        guard !started else { return }
        started = true

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidFinishLaunching),
            name: UIApplication.didFinishLaunchingNotification,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidBecomeActive),
            name: UIApplication.didBecomeActiveNotification,
            object: nil
        )

        configureAudioSession()
        activateWatchConnectivity()
    }

    @objc private func handleAppDidFinishLaunching() {
        configureAudioSession()
        activateWatchConnectivity()
        syncAuthToWatch(force: true)
        startPeriodicSync()
    }

    @objc private func handleAppDidBecomeActive() {
        configureAudioSession(voiceChat: isVoiceChatAudioMode)
        syncAuthToWatch(force: false)
    }

    private func startPeriodicSync() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.syncTimer?.invalidate()
            self.syncTimer = Timer.scheduledTimer(withTimeInterval: 6.0, repeats: true) { [weak self] _ in
                self?.syncAuthToWatch(force: false)
            }
        }
    }

    // MARK: - Dynamic Island / ActivityKit Live Activity

    public func updateLiveActivity(
        phase: String,
        mode: String,
        subtitle: String,
        transcript: String,
        reply: String
    ) {
        let normalizedPhase = phase.isEmpty ? "idle" : phase
        let normalizedMode = mode.isEmpty ? "live" : mode
        let wantVoiceChat = normalizedMode == "live" && normalizedPhase != "idle" && normalizedPhase != "error"
        setVoiceChatAudioMode(active: wantVoiceChat)

        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            Task { @MainActor in
                let auth = ActivityAuthorizationInfo()
                guard auth.areActivitiesEnabled else {
                    NSLog("[WebbeeIOSBridge] Live Activities are disabled for Webbee Mobile in iOS Settings")
                    return
                }
                let normalizedPhase = phase.isEmpty ? "idle" : phase
                let state = WebbeeLiveActivityAttributes.ContentState(
                    phase: normalizedPhase,
                    mode: mode.isEmpty ? "live" : mode,
                    subtitle: String(subtitle.prefix(120)),
                    transcript: String(transcript.prefix(180)),
                    reply: String(reply.prefix(180)),
                    updatedAt: Date()
                )
                let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(300))

                let activeActivities = Activity<WebbeeLiveActivityAttributes>.activities.filter {
                    $0.activityState == .active
                }
                if let existing = activeActivities.first(where: {
                    $0.id == self.currentLiveActivityId
                }) ?? activeActivities.first {
                    self.currentLiveActivityId = existing.id
                    await existing.update(content)
                    return
                }

                do {
                    let attrs = WebbeeLiveActivityAttributes(sessionId: "webbee-live")
                    let created = try Activity<WebbeeLiveActivityAttributes>.request(
                        attributes: attrs,
                        content: content,
                        pushType: nil
                    )
                    self.currentLiveActivityId = created.id
                    NSLog("[WebbeeIOSBridge] LiveActivity started id=%@ phase=%@", created.id, normalizedPhase)
                } catch {
                    NSLog("[WebbeeIOSBridge] LiveActivity request failed: %@", error.localizedDescription)
                }
            }
        }
        #endif
    }

    public func endLiveActivity() {
        setVoiceChatAudioMode(active: false)
        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            Task { @MainActor in
                let finalState = WebbeeLiveActivityAttributes.ContentState(
                    phase: "idle",
                    mode: "live",
                    subtitle: "Session ended",
                    transcript: "",
                    reply: "",
                    updatedAt: Date()
                )
                let finalContent = ActivityContent(state: finalState, staleDate: nil)
                for activity in Activity<WebbeeLiveActivityAttributes>.activities {
                    await activity.end(finalContent, dismissalPolicy: .immediate)
                }
                self.currentLiveActivityId = nil
            }
        }
        #endif
    }

    // MARK: - Audio Session

    /// Ensures WKWebView voice recording and TTS audio route to the main speaker (not earpiece)
    /// and cleanly support AirPods / Bluetooth headsets.
    private func configureAudioSession(voiceChat: Bool = false) {
        let session = AVAudioSession.sharedInstance()
        do {
            var opts: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP]
            if !voiceChat {
                opts.insert(.mixWithOthers)
            }
            if #available(iOS 26.0, *) {
                opts.insert(.allowBluetoothHFP)
            } else {
                opts.insert(.allowBluetooth)
            }
            try session.setCategory(
                .playAndRecord,
                mode: voiceChat ? .voiceChat : .default,
                options: opts
            )
            if voiceChat {
                try? session.setPreferredIOBufferDuration(0.01)
                try? session.setPreferredSampleRate(48000)
            }
            try session.setActive(true, options: [])
            isVoiceChatAudioMode = voiceChat
            NSLog("[WebbeeIOSBridge] AVAudioSession configured mode=%@", voiceChat ? "voiceChat(AEC)" : "default")
        } catch {
            NSLog("[WebbeeIOSBridge] AVAudioSession configuration warning: %@", error.localizedDescription)
        }
    }

    /// Toggles hardware echo cancellation (.voiceChat) once on Live Conversation start/end
    /// without re-configuring AVAudioSession mid-turn (prevents WKWebView mic glitches).
    public func setVoiceChatAudioMode(active: Bool) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            guard self.isVoiceChatAudioMode != active else { return }
            self.configureAudioSession(voiceChat: active)
        }
    }

    // MARK: - WatchConnectivity Auth Sync

    private func activateWatchConnectivity() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.delegate !== self {
            session.delegate = self
        }
        if session.activationState != .activated {
            session.activate()
        }
    }

    private func candidateDataDirectories() -> [URL] {
        var dirs: [URL] = []
        let fm = FileManager.default
        if let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            if let bundleId = Bundle.main.bundleIdentifier, !bundleId.isEmpty {
                dirs.append(appSupport.appendingPathComponent(bundleId, isDirectory: true))
            }
            dirs.append(appSupport.appendingPathComponent("io.imperal.webbee", isDirectory: true))
            dirs.append(appSupport.appendingPathComponent("imperal", isDirectory: true))
            dirs.append(appSupport)
        }
        return dirs
    }

    private func loadAuthPayload() -> [String: Any] {
        let fm = FileManager.default
        var bestCreds: [String: Any]?
        var bestMtime: Date = .distantPast
        var gatewayUrl = "https://auth.imperal.io"
        var language = Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true ? "ru" : "en"

        for dir in candidateDataDirectories() {
            let settingsUrl = dir.appendingPathComponent("desktop-settings.json")
            if let data = try? Data(contentsOf: settingsUrl),
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                if let gw = obj["gateway_url"] as? String, !gw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    gatewayUrl = gw.trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if let lang = obj["language"] as? String {
                    let normalized = lang.lowercased()
                    if normalized == "ru" || normalized == "en" {
                        language = normalized
                    }
                }
            }

            let credsUrl = dir.appendingPathComponent("credentials.json")
            guard fm.fileExists(atPath: credsUrl.path),
                  let data = try? Data(contentsOf: credsUrl),
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                continue
            }

            let token = (obj["access_token"] as? String ?? obj["token"] as? String ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !token.isEmpty else { continue }

            let attrs = try? fm.attributesOfItem(atPath: credsUrl.path)
            let mtime = (attrs?[.modificationDate] as? Date) ?? Date()
            if mtime >= bestMtime {
                bestMtime = mtime
                bestCreds = obj
            }
        }

        var payload: [String: Any] = [
            "gateway_url": gatewayUrl,
            "language": language,
            "synced_at": Date().timeIntervalSince1970,
        ]
        if let creds = bestCreds {
            let token = (creds["access_token"] as? String ?? creds["token"] as? String ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            payload["access_token"] = token
            if let rt = creds["refresh_token"] as? String {
                let cleanRt = rt.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanRt.isEmpty {
                    payload["refresh_token"] = cleanRt
                }
            }
            if let email = creds["email"] as? String {
                payload["email"] = email
            }
            if let nickname = creds["nickname"] as? String {
                payload["nickname"] = nickname
            }
        } else {
            payload["access_token"] = ""
            payload["refresh_token"] = ""
        }
        return payload
    }

    private func syncAuthToWatch(force: Bool) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }

        let payload = loadAuthPayload()
        let token = payload["access_token"] as? String ?? ""
        let rt = payload["refresh_token"] as? String ?? ""
        let gw = payload["gateway_url"] as? String ?? ""
        let lang = payload["language"] as? String ?? ""
        let digest = "\(token)|\(rt)|\(gw)|\(lang)"

        if !force && digest == lastSyncedDigest {
            return
        }
        lastSyncedDigest = digest

        do {
            try session.updateApplicationContext(payload)
        } catch {
            NSLog("[WebbeeIOSBridge] updateApplicationContext warning: %@", error.localizedDescription)
        }

        if session.isReachable {
            session.sendMessage(payload, replyHandler: nil) { err in
                NSLog("[WebbeeIOSBridge] sendMessage warning: %@", err.localizedDescription)
            }
        }
    }

    // MARK: - WCSessionDelegate

    public func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        if let error {
            NSLog("[WebbeeIOSBridge] WCSession activation error: %@", error.localizedDescription)
            return
        }
        if activationState == .activated {
            syncAuthToWatch(force: true)
        }
    }

    public func sessionDidBecomeInactive(_ session: WCSession) {}

    public func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    public func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable {
            syncAuthToWatch(force: true)
        }
    }

    public func session(
        _ session: WCSession,
        didReceiveMessage message: [String: Any],
        replyHandler: @escaping ([String: Any]) -> Void
    ) {
        let action = message["action"] as? String ?? ""
        if action == "syncAuth" {
            let payload = loadAuthPayload()
            replyHandler(payload)
            return
        }
        replyHandler(["ok": true])
    }
}

@_cdecl("webbee_ios_bridge_init")
public func webbee_ios_bridge_init() {
    WebbeeIOSBridge.shared.start()
}

@_cdecl("webbee_ios_update_live_activity")
public func webbee_ios_update_live_activity(
    _ phase: UnsafePointer<CChar>?,
    _ mode: UnsafePointer<CChar>?,
    _ subtitle: UnsafePointer<CChar>?,
    _ transcript: UnsafePointer<CChar>?,
    _ reply: UnsafePointer<CChar>?
) {
    let p = phase.map { String(cString: $0) } ?? "idle"
    let m = mode.map { String(cString: $0) } ?? "live"
    let s = subtitle.map { String(cString: $0) } ?? ""
    let t = transcript.map { String(cString: $0) } ?? ""
    let r = reply.map { String(cString: $0) } ?? ""
    WebbeeIOSBridge.shared.updateLiveActivity(
        phase: p,
        mode: m,
        subtitle: s,
        transcript: t,
        reply: r
    )
}

@_cdecl("webbee_ios_end_live_activity")
public func webbee_ios_end_live_activity() {
    WebbeeIOSBridge.shared.endLiveActivity()
}
