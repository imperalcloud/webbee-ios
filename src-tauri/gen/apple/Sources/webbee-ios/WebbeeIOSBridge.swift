import AVFoundation
import Foundation
import LocalAuthentication
import Security
import UIKit
import UserNotifications
import WatchConnectivity
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Native iOS runtime bridge for Webbee Mobile (Tauri v2):
/// 1. Configures AVAudioSession for simultaneous WKWebView microphone capture and loud speaker TTS playback.
/// 2. Syncs authenticated Imperal session credentials (`access_token` + `refresh_token` + `gateway_url`)
///    to the paired Apple Watch (`WebbeeWatch`) via WatchConnectivity.
/// 3. Drives iOS Dynamic Island & Lock Screen Live Activity (`WebbeeIsland`) during Live Voice sessions.
/// 4. Posts native iOS local notifications (`UNUserNotificationCenter`) for Webbee attention alerts.
@objc(WebbeeIOSBridge)
public final class WebbeeIOSBridge: NSObject, WCSessionDelegate, UNUserNotificationCenterDelegate {
    @objc public static let shared = WebbeeIOSBridge()

    private var lastSyncedDigest: String = ""
    private var syncTimer: Timer?
    private var started = false
    private var currentLiveActivityId: String?
    private var isVoiceChatAudioMode = false

    // Native notification sound player (bypasses WKWebView autoplay restrictions)
    private var notificationSoundPlayer: AVAudioPlayer?

    // Native Live Voice background audio engine (continues playing in Dynamic Island / background)
    private let voiceAudioQueue = DispatchQueue(label: "io.imperal.webbee.ios.voice.audio")
    private var voiceEngine: AVAudioEngine?
    private var voicePlayerNode: AVAudioPlayerNode?
    private var voiceTimePitch: AVAudioUnitTimePitch?
    private var voiceEngineSampleRate: Double = 24_000
    private var voiceSessionActive = false
    private var encodedQueue: [(Data, Double)] = []
    private var activeEncodedPlayer: AVAudioPlayer?
    private var encodedDelegateProxy: NativeEncodedAudioDelegate?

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
        UNUserNotificationCenter.current().delegate = self
    }

    @objc private func handleAppDidFinishLaunching() {
        configureAudioSession()
        activateWatchConnectivity()
        syncAuthToWatch(force: true)
        startPeriodicSync()
    }

    @objc private func handleAppDidBecomeActive() {
        configureAudioSession(voiceChat: isVoiceChatAudioMode || voiceSessionActive)
        if voiceSessionActive {
            voiceAudioQueue.async { [weak self] in
                guard let self else { return }
                if let engine = self.voiceEngine, !engine.isRunning {
                    try? engine.start()
                    self.voicePlayerNode?.play()
                }
            }
        }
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

    // MARK: - Local OS Notifications (UNUserNotificationCenter)

    public func sendLocalNotification(title: String, body: String) {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanBody = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let schedule = {
            let content = UNMutableNotificationContent()
            content.title = cleanTitle.isEmpty ? "Webbee" : String(cleanTitle.prefix(120))
            content.body = cleanBody.isEmpty ? "Waiting for your reply" : String(cleanBody.prefix(240))
            // Keep system sound silent so the unified webbee-uh-oh-playful-soft.wav toggle controls sound cleanly
            content.sound = nil
            let request = UNNotificationRequest(
                identifier: "webbee-\(UUID().uuidString)",
                content: content,
                trigger: nil
            )
            center.add(request) { err in
                if let err {
                    NSLog("[WebbeeIOSBridge] Local notification failed: %@", err.localizedDescription)
                }
            }
        }

        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                schedule()
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
                    if granted {
                        schedule()
                    }
                }
            default:
                break
            }
        }
    }

    public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .list])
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

    // MARK: - Bidirectional Watch Token Freshness Helpers

    private static func jwtExp(from token: String) -> TimeInterval? {
        let parts = token.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ".")
        guard parts.count == 3 else { return nil }
        var b64 = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64.append("=") }
        guard let data = Data(base64Encoded: b64),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return (json["exp"] as? Double) ?? (json["exp"] as? Int).map(Double.init)
    }

    private static func isExpiringSoon(_ token: String, leewaySeconds: TimeInterval = 90) -> Bool {
        let clean = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return true }
        guard let exp = jwtExp(from: clean) else { return false }
        return Date().timeIntervalSince1970 + leewaySeconds >= exp
    }

    /// Persists rotated tokens received from Apple Watch (or refreshed on iPhone) back to credentials.json
    /// only when the incoming token is demonstrably fresher than what is already stored on disk.
    private func persistFresherCredentials(accessToken: String, refreshToken: String, gatewayUrl: String?) {
        let newAccess = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !newAccess.isEmpty else { return }
        let newRefresh = refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)

        let fm = FileManager.default
        let targetDir: URL
        if let existingDir = candidateDataDirectories().first(where: {
            fm.fileExists(atPath: $0.appendingPathComponent("credentials.json").path)
        }) {
            targetDir = existingDir
        } else if let firstDir = candidateDataDirectories().first {
            targetDir = firstDir
        } else {
            return
        }

        let credsUrl = targetDir.appendingPathComponent("credentials.json")
        var obj: [String: Any] = [:]
        if let data = try? Data(contentsOf: credsUrl),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            obj = parsed
        }

        let curAccess = (obj["access_token"] as? String ?? obj["token"] as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if !curAccess.isEmpty && curAccess != newAccess {
            if let curExp = Self.jwtExp(from: curAccess),
               let newExp = Self.jwtExp(from: newAccess),
               newExp <= curExp {
                return
            }
        }

        obj["access_token"] = newAccess
        if !newRefresh.isEmpty {
            obj["refresh_token"] = newRefresh
        }
        if let exp = Self.jwtExp(from: newAccess) {
            obj["access_expires_at"] = exp
        }
        if let gw = gatewayUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !gw.isEmpty {
            obj["api_url"] = gw
        }

        do {
            try fm.createDirectory(at: targetDir, withIntermediateDirectories: true)
            let data = try JSONSerialization.data(withJSONObject: obj, options: [.prettyPrinted])
            try data.write(to: credsUrl, options: [.atomic])
            lastSyncedDigest = ""
        } catch {
            NSLog("[WebbeeIOSBridge] persistFresherCredentials failed: %@", error.localizedDescription)
        }
    }

    /// Refreshes iPhone's stored credentials via `/v1/auth/refresh` when Watch asks for fresh auth
    /// and the token on disk is expired/expiring.
    private func refreshStoredCredentialsIfNeeded(
        payload: [String: Any],
        force: Bool,
        completion: @escaping ([String: Any]) -> Void
    ) {
        let access = (payload["access_token"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rt = (payload["refresh_token"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let gw = ((payload["gateway_url"] as? String) ?? "https://auth.imperal.io")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))

        let needsRefresh = force || access.isEmpty || Self.isExpiringSoon(access)
        guard needsRefresh, !rt.isEmpty, let url = URL(string: "\(gw)/v1/auth/refresh") else {
            completion(payload)
            return
        }

        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 12
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("ios-phone", forHTTPHeaderField: "X-Imperal-Surface")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": rt])

        URLSession.shared.dataTask(with: req) { [weak self] data, resp, _ in
            guard let self,
                  let data,
                  let http = resp as? HTTPURLResponse,
                  (200...299).contains(http.statusCode),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let newAccess = (json["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !newAccess.isEmpty else {
                completion(payload)
                return
            }
            let newRefresh = (json["refresh_token"] as? String)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? rt
            self.persistFresherCredentials(accessToken: newAccess, refreshToken: newRefresh, gatewayUrl: gw)
            var updated = payload
            updated["access_token"] = newAccess
            if !newRefresh.isEmpty {
                updated["refresh_token"] = newRefresh
            }
            updated["synced_at"] = Date().timeIntervalSince1970
            completion(updated)
        }.resume()
    }

    public func session(
        _ session: WCSession,
        didReceiveApplicationContext applicationContext: [String: Any]
    ) {
        let action = applicationContext["action"] as? String ?? ""
        if action == "pushRefreshedAuth",
           let access = applicationContext["access_token"] as? String {
            let refresh = applicationContext["refresh_token"] as? String ?? ""
            let gw = applicationContext["gateway_url"] as? String
            persistFresherCredentials(accessToken: access, refreshToken: refresh, gatewayUrl: gw)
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
            let forceRefresh = (message["forceRefresh"] as? Bool) ?? false
            refreshStoredCredentialsIfNeeded(payload: payload, force: forceRefresh) { updated in
                replyHandler(updated)
            }
            return
        }
        if action == "pushRefreshedAuth",
           let access = message["access_token"] as? String {
            let refresh = message["refresh_token"] as? String ?? ""
            let gw = message["gateway_url"] as? String
            persistFresherCredentials(accessToken: access, refreshToken: refresh, gatewayUrl: gw)
            replyHandler(["ok": true])
            return
        }
        replyHandler(["ok": true])
    }
    // MARK: - Native Notification Sound (bypasses WKWebView autoplay restrictions)

    public func playNotificationSound() -> Bool {
        let bundle = Bundle.main
        let candidateUrls: [URL?] = [
            bundle.url(forResource: "webbee-uh-oh-playful-soft", withExtension: "wav", subdirectory: "assets/sounds"),
            bundle.url(forResource: "webbee-uh-oh-playful-soft", withExtension: "wav", subdirectory: "sounds"),
            bundle.url(forResource: "webbee-uh-oh-playful-soft", withExtension: "wav"),
        ]
        guard let url = candidateUrls.compactMap({ $0 }).first else {
            NSLog("[WebbeeIOSBridge] notification sound asset not found in bundle")
            return false
        }
        var didPlay = false
        let run = { [weak self] in
            guard let self else { return }
            do {
                let session = AVAudioSession.sharedInstance()
                if !self.voiceSessionActive && !self.isVoiceChatAudioMode {
                    try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                    try session.setActive(true)
                }
                let player = try AVAudioPlayer(contentsOf: url)
                player.volume = 0.88
                player.prepareToPlay()
                self.notificationSoundPlayer = player
                didPlay = player.play()
            } catch {
                NSLog("[WebbeeIOSBridge] playNotificationSound error: %@", error.localizedDescription)
                didPlay = false
            }
        }
        if Thread.isMainThread {
            run()
        } else {
            DispatchQueue.main.sync(execute: run)
        }
        return didPlay
    }

    // MARK: - Native iOS Share Sheet (UIActivityViewController)

    public func shareContent(title: String, text: String) -> Bool {
        let cleanText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanText.isEmpty else { return false }
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)

        DispatchQueue.main.async {
            guard let topVC = Self.topMostViewController() else {
                NSLog("[WebbeeIOSBridge] shareContent: no active view controller")
                return
            }
            let activityVC = UIActivityViewController(activityItems: [cleanText], applicationActivities: nil)
            if !cleanTitle.isEmpty {
                activityVC.setValue(cleanTitle, forKey: "subject")
            }
            if let popover = activityVC.popoverPresentationController {
                popover.sourceView = topVC.view
                popover.sourceRect = CGRect(
                    x: topVC.view.bounds.midX,
                    y: topVC.view.bounds.maxY - 60,
                    width: 1,
                    height: 1
                )
                popover.permittedArrowDirections = []
            }
            topVC.present(activityVC, animated: true)
        }
        return true
    }

    private static func topMostViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
        let keyWindow = scenes.flatMap { $0.windows }.first(where: { $0.isKeyWindow })
            ?? scenes.flatMap { $0.windows }.first
        var vc = keyWindow?.rootViewController
        while let presented = vc?.presentedViewController {
            vc = presented
        }
        return vc
    }

    // MARK: - Native Live Voice Background Audio Engine (AVAudioEngine + Dynamic Island Continuity)

    public func voiceAudioStartSession() {
        voiceAudioQueue.async { [weak self] in
            guard let self else { return }
            self.voiceSessionActive = true
            self.configureAudioSession(voiceChat: true)
            try? self.ensureVoiceEngineLocked(sampleRate: self.voiceEngineSampleRate)
        }
    }

    public func voiceAudioPlayPcm16(base64: String, sampleRate: Double, playbackRate: Double) {
        guard let data = Data(base64Encoded: base64), data.count >= 2 else { return }
        let sr = sampleRate > 4000 ? sampleRate : 24_000
        let rate = Float(max(0.5, min(2.5, playbackRate > 0 ? playbackRate : 1.0)))

        voiceAudioQueue.async { [weak self] in
            guard let self else { return }
            self.voiceSessionActive = true
            do {
                self.configureAudioSession(voiceChat: true)
                try self.ensureVoiceEngineLocked(sampleRate: sr)
                guard let playerNode = self.voicePlayerNode,
                      let format = AVAudioFormat(
                          commonFormat: .pcmFormatFloat32,
                          sampleRate: sr,
                          channels: 1,
                          interleaved: false
                      ) else {
                    return
                }
                let sampleCount = data.count / 2
                guard sampleCount > 0,
                      let buffer = AVAudioPCMBuffer(
                          pcmFormat: format,
                          frameCapacity: AVAudioFrameCount(sampleCount)
                      ),
                      let channelData = buffer.floatChannelData?[0] else {
                    return
                }
                buffer.frameLength = AVAudioFrameCount(sampleCount)
                data.withUnsafeBytes { rawBuf in
                    let int16Ptr = rawBuf.bindMemory(to: Int16.self)
                    for i in 0..<sampleCount {
                        channelData[i] = Float(Int16(littleEndian: int16Ptr[i])) / 32768.0
                    }
                }
                self.voiceTimePitch?.rate = rate
                if let engine = self.voiceEngine, !engine.isRunning {
                    try engine.start()
                }
                playerNode.scheduleBuffer(buffer, completionHandler: nil)
                if !playerNode.isPlaying {
                    playerNode.play()
                }
            } catch {
                NSLog("[WebbeeIOSBridge] voiceAudioPlayPcm16 error: %@", error.localizedDescription)
            }
        }
    }

    public func voiceAudioPlayEncoded(base64: String, playbackRate: Double) {
        guard let data = Data(base64Encoded: base64), !data.isEmpty else { return }
        let clampedRate = max(0.5, min(2.5, playbackRate > 0 ? playbackRate : 1.0))

        voiceAudioQueue.async { [weak self] in
            guard let self else { return }
            self.voiceSessionActive = true
            self.configureAudioSession(voiceChat: true)
            self.encodedQueue.append((data, clampedRate))
            if self.activeEncodedPlayer == nil {
                self.drainEncodedQueueLocked()
            }
        }
    }

    public func voiceAudioStop() {
        voiceAudioQueue.async { [weak self] in
            guard let self else { return }
            self.voicePlayerNode?.stop()
            self.voicePlayerNode?.reset()
            self.encodedQueue.removeAll()
            self.activeEncodedPlayer?.stop()
            self.activeEncodedPlayer = nil
        }
    }

    public func voiceAudioEndSession() {
        voiceAudioQueue.async { [weak self] in
            guard let self else { return }
            self.voiceSessionActive = false
            self.encodedQueue.removeAll()
            self.activeEncodedPlayer?.stop()
            self.activeEncodedPlayer = nil
            self.voicePlayerNode?.stop()
            self.voiceEngine?.stop()
            self.voiceEngine?.reset()
            self.voicePlayerNode = nil
            self.voiceTimePitch = nil
            self.voiceEngine = nil
            self.configureAudioSession(voiceChat: false)
        }
    }

    private func ensureVoiceEngineLocked(sampleRate: Double) throws {
        if let engine = voiceEngine, abs(voiceEngineSampleRate - sampleRate) < 1.0 {
            if !engine.isRunning {
                try engine.start()
            }
            return
        }
        voicePlayerNode?.stop()
        voiceEngine?.stop()
        voiceEngine?.reset()

        let engine = AVAudioEngine()
        let playerNode = AVAudioPlayerNode()
        let timePitch = AVAudioUnitTimePitch()
        timePitch.rate = 1.0
        timePitch.pitch = 0.0

        guard let format = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: sampleRate,
            channels: 1,
            interleaved: false
        ) else {
            throw NSError(domain: "WebbeeIOSBridge", code: -1, userInfo: [
                NSLocalizedDescriptionKey: "Invalid PCM format"
            ])
        }

        engine.attach(playerNode)
        engine.attach(timePitch)
        engine.connect(playerNode, to: timePitch, format: format)
        engine.connect(timePitch, to: engine.mainMixerNode, format: format)
        engine.prepare()
        try engine.start()
        playerNode.play()

        voiceEngine = engine
        voicePlayerNode = playerNode
        voiceTimePitch = timePitch
        voiceEngineSampleRate = sampleRate
    }

    private func drainEncodedQueueLocked() {
        guard activeEncodedPlayer == nil, !encodedQueue.isEmpty else { return }
        let (data, rate) = encodedQueue.removeFirst()
        do {
            let player: AVAudioPlayer
            if let mp3 = try? AVAudioPlayer(data: data, fileTypeHint: AVFileType.mp3.rawValue) {
                player = mp3
            } else {
                player = try AVAudioPlayer(data: data)
            }
            let proxy = NativeEncodedAudioDelegate { [weak self] in
                guard let self else { return }
                self.voiceAudioQueue.async {
                    self.activeEncodedPlayer = nil
                    self.drainEncodedQueueLocked()
                }
            }
            self.encodedDelegateProxy = proxy
            player.delegate = proxy
            player.enableRate = true
            player.rate = Float(rate)
            player.volume = 1.0
            player.prepareToPlay()
            self.activeEncodedPlayer = player
            if !player.play() {
                self.activeEncodedPlayer = nil
                self.drainEncodedQueueLocked()
            }
        } catch {
            NSLog("[WebbeeIOSBridge] drainEncodedQueueLocked error: %@", error.localizedDescription)
            self.activeEncodedPlayer = nil
            self.drainEncodedQueueLocked()
        }
    }

    // MARK: - Device Identity & Hardware/Keychain EC P-256 + LAContext Biometrics (Decision v1)

    private let deviceIdentityService = "io.imperal.webbee.device_identity"
    private let deviceIdAccount = "device_id"
    private let deviceKeyTag = "io.imperal.webbee.device_assertion.ec256"

    private func jsonString(from object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: []),
              let str = String(data: data, encoding: .utf8) else {
            return "{\"ok\":false,\"supported\":false,\"error\":\"json_encode_failed\"}"
        }
        return str
    }

    private func getOrCreateDeviceId() -> String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: deviceIdentityService,
            kSecAttrAccount as String: deviceIdAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           let existing = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !existing.isEmpty {
            return existing
        }

        let created = "ios_\(UUID().uuidString.lowercased())"
        if let data = created.data(using: .utf8) {
            let addQuery: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: deviceIdentityService,
                kSecAttrAccount as String: deviceIdAccount,
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            SecItemDelete(addQuery as CFDictionary)
            SecItemAdd(addQuery as CFDictionary, nil)
        }
        return created
    }

    private func getOrCreateDeviceSigningKey() -> SecKey? {
        guard let tagData = deviceKeyTag.data(using: .utf8) else { return nil }
        let query: [String: Any] = [
            kSecClass as String: kSecClassKey,
            kSecAttrApplicationTag as String: tagData,
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecReturnRef as String: true,
        ]
        var item: CFTypeRef?
        if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
           let existing = item {
            return (existing as! SecKey)
        }

        #if !targetEnvironment(simulator)
        if let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            .privateKeyUsage,
            nil
        ) {
            let seAttrs: [String: Any] = [
                kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
                kSecAttrKeySizeInBits as String: 256,
                kSecAttrTokenID as String: kSecAttrTokenIDSecureEnclave,
                kSecPrivateKeyAttrs as String: [
                    kSecAttrIsPermanent as String: true,
                    kSecAttrApplicationTag as String: tagData,
                    kSecAttrAccessControl as String: access,
                ],
            ]
            var seError: Unmanaged<CFError>?
            if let key = SecKeyCreateRandomKey(seAttrs as CFDictionary, &seError) {
                return key
            }
        }
        #endif

        let kcAttrs: [String: Any] = [
            kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
            kSecAttrKeySizeInBits as String: 256,
            kSecPrivateKeyAttrs as String: [
                kSecAttrIsPermanent as String: true,
                kSecAttrApplicationTag as String: tagData,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ],
        ]
        var kcError: Unmanaged<CFError>?
        return SecKeyCreateRandomKey(kcAttrs as CFDictionary, &kcError)
    }

    private func currentDeviceMetadata() -> (osVersion: String, deviceName: String, appVersion: String) {
        var osVer = ""
        var devName = "iPhone"
        let readMain = {
            osVer = UIDevice.current.systemVersion
            let n = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
            if !n.isEmpty { devName = n }
        }
        if Thread.isMainThread {
            readMain()
        } else {
            DispatchQueue.main.sync(execute: readMain)
        }
        let appVer = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)
            ?? "0.2.2"
        return (osVer, devName, appVer)
    }

    public func getDeviceKeyInfoJson() -> String {
        let deviceId = getOrCreateDeviceId()
        let meta = currentDeviceMetadata()
        guard let privateKey = getOrCreateDeviceSigningKey(),
              let publicKey = SecKeyCopyPublicKey(privateKey),
              let pubData = SecKeyCopyExternalRepresentation(publicKey, nil) as Data? else {
            return jsonString(from: [
                "supported": false,
                "device_id": deviceId,
                "public_key_b64": "",
                "algorithm": "ES256",
                "device_type": "mobile",
                "os_name": "iOS",
                "os_version": meta.osVersion,
                "device_name": meta.deviceName,
                "app_version": meta.appVersion,
            ])
        }
        return jsonString(from: [
            "supported": true,
            "device_id": deviceId,
            "public_key_b64": pubData.base64EncodedString(),
            "algorithm": "ES256",
            "device_type": "mobile",
            "os_name": "iOS",
            "os_version": meta.osVersion,
            "device_name": meta.deviceName,
            "app_version": meta.appVersion,
        ])
    }

    public func signDeviceAssertionJson(challenge: String, reason: String) -> String {
        let cleanChallenge = challenge.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanChallenge.isEmpty else {
            return jsonString(from: [
                "ok": false,
                "supported": true,
                "error": "Challenge must not be empty",
            ])
        }

        let cleanReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = cleanReason.isEmpty ? "Confirm sensitive Webbee action" : cleanReason

        let context = LAContext()
        var policyError: NSError?
        var policy: LAPolicy = .deviceOwnerAuthenticationWithBiometrics
        var authMethod = "face_id"

        if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &policyError) {
            switch context.biometryType {
            case .faceID: authMethod = "face_id"
            case .touchID: authMethod = "touch_id"
            case .opticID: authMethod = "optic_id"
            default: authMethod = "biometric"
            }
        } else if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &policyError) {
            policy = .deviceOwnerAuthentication
            authMethod = "passcode"
        } else {
            return jsonString(from: [
                "ok": false,
                "supported": false,
                "error": policyError?.localizedDescription ?? "Device authentication unavailable",
            ])
        }

        let semaphore = DispatchSemaphore(value: 0)
        var verified = false
        var evalErrorMsg: String? = nil
        context.evaluatePolicy(policy, localizedReason: prompt) { ok, err in
            verified = ok
            evalErrorMsg = err?.localizedDescription
            semaphore.signal()
        }
        let waitRes = semaphore.wait(timeout: .now() + 45.0)
        guard waitRes == .success, verified else {
            return jsonString(from: [
                "ok": false,
                "supported": true,
                "error": evalErrorMsg ?? (waitRes == .timedOut ? "Biometric verification timed out" : "Biometric verification cancelled"),
            ])
        }

        let deviceId = getOrCreateDeviceId()
        guard let privateKey = getOrCreateDeviceSigningKey() else {
            return jsonString(from: [
                "ok": false,
                "supported": false,
                "error": "Device signing key unavailable",
            ])
        }

        let signedAt = Int(Date().timeIntervalSince1970)
        let payloadString = "\(deviceId)|\(cleanChallenge)|\(signedAt)"
        guard let payloadData = payloadString.data(using: .utf8) else {
            return jsonString(from: [
                "ok": false,
                "supported": true,
                "error": "Failed to encode assertion payload",
            ])
        }

        var signError: Unmanaged<CFError>?
        guard let sigData = SecKeyCreateSignature(
            privateKey,
            .ecdsaSignatureMessageX962SHA256,
            payloadData as CFData,
            &signError
        ) as Data? else {
            let errDesc = signError?.takeRetainedValue().localizedDescription ?? "Signing failed"
            return jsonString(from: [
                "ok": false,
                "supported": true,
                "error": errDesc,
            ])
        }

        return jsonString(from: [
            "ok": true,
            "supported": true,
            "device_id": deviceId,
            "challenge": cleanChallenge,
            "signature_b64": sigData.base64EncodedString(),
            "algorithm": "ES256",
            "biometric_verified": true,
            "auth_method": authMethod,
            "signed_at": signedAt,
        ])
    }
}

private final class NativeEncodedAudioDelegate: NSObject, AVAudioPlayerDelegate {
    private let onFinish: () -> Void
    init(onFinish: @escaping () -> Void) {
        self.onFinish = onFinish
    }
    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        onFinish()
    }
    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        onFinish()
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

@_cdecl("webbee_ios_send_notification")
public func webbee_ios_send_notification(
    _ title: UnsafePointer<CChar>?,
    _ body: UnsafePointer<CChar>?
) {
    let t = title.map { String(cString: $0) } ?? "Webbee"
    let b = body.map { String(cString: $0) } ?? ""
    WebbeeIOSBridge.shared.sendLocalNotification(title: t, body: b)
}

@_cdecl("webbee_ios_play_notification_sound")
public func webbee_ios_play_notification_sound() -> Bool {
    return WebbeeIOSBridge.shared.playNotificationSound()
}

@_cdecl("webbee_ios_share_content")
public func webbee_ios_share_content(
    _ title: UnsafePointer<CChar>?,
    _ text: UnsafePointer<CChar>?
) -> Bool {
    let t = title.map { String(cString: $0) } ?? ""
    let body = text.map { String(cString: $0) } ?? ""
    return WebbeeIOSBridge.shared.shareContent(title: t, text: body)
}

@_cdecl("webbee_ios_voice_audio_start_session")
public func webbee_ios_voice_audio_start_session() {
    WebbeeIOSBridge.shared.voiceAudioStartSession()
}

@_cdecl("webbee_ios_voice_audio_play_pcm16")
public func webbee_ios_voice_audio_play_pcm16(
    _ b64: UnsafePointer<CChar>?,
    _ sampleRate: Double,
    _ playbackRate: Double
) {
    guard let b64 else { return }
    WebbeeIOSBridge.shared.voiceAudioPlayPcm16(
        base64: String(cString: b64),
        sampleRate: sampleRate,
        playbackRate: playbackRate
    )
}

@_cdecl("webbee_ios_voice_audio_play_encoded")
public func webbee_ios_voice_audio_play_encoded(
    _ b64: UnsafePointer<CChar>?,
    _ playbackRate: Double
) {
    guard let b64 else { return }
    WebbeeIOSBridge.shared.voiceAudioPlayEncoded(
        base64: String(cString: b64),
        playbackRate: playbackRate
    )
}

@_cdecl("webbee_ios_voice_audio_stop")
public func webbee_ios_voice_audio_stop() {
    WebbeeIOSBridge.shared.voiceAudioStop()
}

@_cdecl("webbee_ios_voice_audio_end_session")
public func webbee_ios_voice_audio_end_session() {
    WebbeeIOSBridge.shared.voiceAudioEndSession()
}

@_cdecl("webbee_ios_get_device_key_info")
public func webbee_ios_get_device_key_info() -> UnsafeMutablePointer<CChar>? {
    let json = WebbeeIOSBridge.shared.getDeviceKeyInfoJson()
    return strdup(json)
}

@_cdecl("webbee_ios_sign_device_assertion")
public func webbee_ios_sign_device_assertion(
    _ challenge: UnsafePointer<CChar>?,
    _ reason: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>? {
    let ch = challenge.map { String(cString: $0) } ?? ""
    let r = reason.map { String(cString: $0) } ?? ""
    let json = WebbeeIOSBridge.shared.signDeviceAssertionJson(challenge: ch, reason: r)
    return strdup(json)
}

@_cdecl("webbee_ios_free_string")
public func webbee_ios_free_string(_ ptr: UnsafeMutablePointer<CChar>?) {
    if let ptr {
        free(ptr)
    }
}
