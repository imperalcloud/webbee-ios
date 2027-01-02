import AVFoundation
import Foundation
import LocalAuthentication
import Network
import ObjectiveC.runtime
import Security
import UIKit
import UserNotifications
import WatchConnectivity
#if canImport(ActivityKit)
import ActivityKit
#endif
#if canImport(BackgroundTasks)
import BackgroundTasks
#endif

/// Native iOS runtime bridge for Webbee Mobile (Tauri v2):
/// 1. Configures AVAudioSession for simultaneous WKWebView microphone capture and loud speaker TTS playback.
/// 2. Syncs ONLY non-secret preferences (`gateway_url`, `language`) with paired Apple Watch (`WebbeeWatch`)
///    and bridges RFC 8628 `user_code` pairing approval to Rust (zero token sharing — Watch owns its own session).
/// 3. Drives iOS Dynamic Island & Lock Screen Live Activity (`WebbeeIsland`) during Live Voice sessions.
/// 4. Posts native iOS local notifications (`UNUserNotificationCenter`) for Webbee attention alerts.
/// 5. Exposes `ThisDeviceOnly` iOS Keychain secret storage FFI for Rust sealed vault & PQ master seed.
@objc(WebbeeIOSBridge)
public final class WebbeeIOSBridge: NSObject, WCSessionDelegate, UNUserNotificationCenterDelegate {
    @objc public static let shared = WebbeeIOSBridge()

    private var lastSyncedDigest: String = ""
    private var lastWatchLiveDigest: String = ""
    private var lastWatchLivePushAt: Date = .distantPast
    private var cachedSharedSnapshot: WebbeeSharedLiveSnapshot = .idle
    private var syncTimer: Timer?
    private var started = false
    private var currentLiveActivityId: String?
    private var isVoiceChatAudioMode = false

    // Rust FFI callbacks for Watch RFC 8628 user_code approval (zero token sharing) & iOS lifecycle
    public typealias RustApproveWatchCodeFn = @convention(c) (
        UnsafePointer<CChar>?,
        UnsafePointer<CChar>?
    ) -> UnsafeMutablePointer<CChar>?
    public typealias RustFreeStringFn = @convention(c) (UnsafeMutablePointer<CChar>?) -> Void
    public typealias RustNotificationClickedFn = @convention(c) (UnsafePointer<CChar>?) -> Void
    public typealias RustForegroundFn = @convention(c) () -> Void
    public typealias RustBgRefreshFn = @convention(c) () -> Bool
    public typealias RustApnsTokenFn = @convention(c) (
        UnsafePointer<CChar>?,
        UnsafePointer<CChar>?,
        UnsafePointer<CChar>?,
        UnsafePointer<CChar>?
    ) -> Void
    public typealias RustRuntimeEventFn = @convention(c) (UnsafePointer<CChar>?) -> Void
    public static let bgRefreshTaskIdentifier = "io.imperal.webbee.mobile.refresh"

    private var rustApproveWatchCodeFn: RustApproveWatchCodeFn?
    private var rustFreeStringFn: RustFreeStringFn?
    private var rustNotificationClickedFn: RustNotificationClickedFn?
    private var rustForegroundFn: RustForegroundFn?
    private var rustBgRefreshFn: RustBgRefreshFn?
    private var rustApnsTokenFn: RustApnsTokenFn?
    private var rustRuntimeEventFn: RustRuntimeEventFn?
    private var bgTaskRegistered = false
    private var apnsDelegateHooked = false
    private var cachedApnsTokenHex: String?
    private let bgRefreshQueue = DispatchQueue(label: "io.imperal.webbee.ios.bgrefresh", qos: .utility)

    // Native iOS runtime state (Low Power Mode + NWPathMonitor Wi-Fi <-> Cellular transitions)
    private let runtimeStateLock = NSLock()
    private let networkMonitorQueue = DispatchQueue(label: "io.imperal.webbee.ios.netpath", qos: .utility)
    private var networkPathMonitor: NWPathMonitor?
    private var lastLowPowerModeEnabled: Bool = ProcessInfo.processInfo.isLowPowerModeEnabled
    private var lastNetworkSatisfied: Bool = true
    private var lastNetworkInterface: String = "unknown"
    private var lastNetworkExpensive: Bool = false
    private var lastNetworkConstrained: Bool = false
    private var hasReceivedInitialNetworkPath: Bool = false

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
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAppDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )

        registerBackgroundTasksIfAvailable()
        configureAudioSession()
        activateWatchConnectivity()
        UNUserNotificationCenter.current().delegate = self
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleLiveActivityFocusNotification(_:)),
            name: .webbeeLiveActivityFocusChanged,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handlePowerStateDidChange),
            name: Notification.Name.NSProcessInfoPowerStateDidChange,
            object: nil
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioSessionInterruption(_:)),
            name: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance()
        )
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleAudioSessionRouteChange(_:)),
            name: AVAudioSession.routeChangeNotification,
            object: AVAudioSession.sharedInstance()
        )
        startNetworkPathMonitor()
    }

    @objc private func handleLiveActivityFocusNotification(_ note: Notification) {
        guard let targetId = (note.userInfo?["agent_id"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              !targetId.isEmpty else {
            return
        }
        let updated = cachedSharedSnapshot.focusing(slotId: targetId)
        cachedSharedSnapshot = updated
        WebbeeSharedSnapshotStore.save(updated, reloadWidget: true)
        pushLiveSnapshotToWatch(updated, force: true)
    }

    @objc private func handleAppDidFinishLaunching() {
        configureAudioSession()
        activateWatchConnectivity()
        installApnsDelegateHooksIfNeeded()
        requestRemoteNotificationsIfAuthorized()
        syncNonSecretContextToWatch(force: true)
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
        installApnsDelegateHooksIfNeeded()
        requestRemoteNotificationsIfAuthorized()
        syncNonSecretContextToWatch(force: false)
        if let fgFn = rustForegroundFn {
            bgRefreshQueue.async {
                fgFn()
            }
        }
    }

    @objc private func handleAppDidEnterBackground() {
        scheduleBackgroundRefresh()
    }

    // MARK: - Background App Refresh (BGAppRefreshTask) & APNs Push Device Registration

    private func registerBackgroundTasksIfAvailable() {
        guard !bgTaskRegistered else { return }
        #if canImport(BackgroundTasks)
        if #available(iOS 13.0, *) {
            let ok = BGTaskScheduler.shared.register(
                forTaskWithIdentifier: Self.bgRefreshTaskIdentifier,
                using: nil
            ) { [weak self] task in
                guard let refreshTask = task as? BGAppRefreshTask else {
                    task.setTaskCompleted(success: false)
                    return
                }
                self?.handleBackgroundRefreshTask(refreshTask)
            }
            bgTaskRegistered = ok
            NSLog("[WebbeeIOSBridge] BGTaskScheduler register(%@) -> %@", Self.bgRefreshTaskIdentifier, ok ? "ok" : "skipped")
        }
        #endif
    }

    public func scheduleBackgroundRefresh() {
        #if canImport(BackgroundTasks)
        if #available(iOS 13.0, *) {
            let request = BGAppRefreshTaskRequest(identifier: Self.bgRefreshTaskIdentifier)
            // iOS enforces a 15-minute minimum cadence; requesting the earliest permissible window
            // keeps background security/chat alert sync responsive while staying battery-efficient.
            request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
            do {
                try BGTaskScheduler.shared.submit(request)
            } catch {
                NSLog("[WebbeeIOSBridge] BGAppRefreshTask submit warning: %@", error.localizedDescription)
            }
        }
        #endif
    }

    #if canImport(BackgroundTasks)
    @available(iOS 13.0, *)
    private func handleBackgroundRefreshTask(_ task: BGAppRefreshTask) {
        scheduleBackgroundRefresh()

        let lock = NSLock()
        var completed = false
        let finish: (Bool) -> Void = { success in
            lock.lock()
            let shouldComplete = !completed
            completed = true
            lock.unlock()
            if shouldComplete {
                task.setTaskCompleted(success: success)
            }
        }

        task.expirationHandler = {
            NSLog("[WebbeeIOSBridge] BGAppRefreshTask expired before completion")
            finish(false)
        }

        guard let bgFn = rustBgRefreshFn else {
            finish(false)
            return
        }

        bgRefreshQueue.async {
            let ok = bgFn()
            finish(ok)
        }
    }
    #endif

    private func installApnsDelegateHooksIfNeeded() {
        guard !apnsDelegateHooked else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, !self.apnsDelegateHooked else { return }
            guard let appDelegate = UIApplication.shared.delegate else { return }
            let cls: AnyClass = type(of: appDelegate)
            self.apnsDelegateHooked = true

            let registerSel = #selector(UIApplicationDelegate.application(_:didRegisterForRemoteNotificationsWithDeviceToken:))
            if class_getInstanceMethod(cls, registerSel) == nil {
                let block: @convention(block) (AnyObject, UIApplication, NSData) -> Void = { _, _, tokenData in
                    WebbeeIOSBridge.shared.handleApnsDeviceToken(tokenData as Data)
                }
                class_addMethod(cls, registerSel, imp_implementationWithBlock(block), "v@:@@")
            }

            let failSel = #selector(UIApplicationDelegate.application(_:didFailToRegisterForRemoteNotificationsWithError:))
            if class_getInstanceMethod(cls, failSel) == nil {
                let block: @convention(block) (AnyObject, UIApplication, NSError) -> Void = { _, _, err in
                    // Expected on free/personal signing profiles without Push Notifications capability.
                    NSLog("[WebbeeIOSBridge] APNs registration skipped/unavailable: %@", err.localizedDescription)
                }
                class_addMethod(cls, failSel, imp_implementationWithBlock(block), "v@:@@")
            }

            let openUrlSel = #selector(UIApplicationDelegate.application(_:open:options:))
            if class_getInstanceMethod(cls, openUrlSel) == nil {
                let block: @convention(block) (AnyObject, UIApplication, NSURL, NSDictionary) -> Bool = { _, _, url, _ in
                    return WebbeeIOSBridge.shared.handleIncomingDeepLink(url as URL)
                }
                class_addMethod(cls, openUrlSel, imp_implementationWithBlock(block), "B@:@@@")
            }
        }
    }

    /// Routes `webbee://` deep links tapped from Dynamic Island or Lock Screen Live Activity
    /// straight into the frontend navigation handler via the existing Rust notification-click channel.
    @discardableResult
    public func handleIncomingDeepLink(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "webbee" else { return false }
        let host = (url.host ?? "").lowercased()
        let pathId = url.path
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            .removingPercentEncoding ?? ""

        var payload: [String: Any] = ["kind": host.isEmpty ? "voice" : host]
        switch host {
        case "voice", "live":
            payload["kind"] = "voice"
        case "security", "approvals", "approval":
            payload["kind"] = "security"
        case "agent", "agents":
            payload["kind"] = "agent"
            if !pathId.isEmpty {
                payload["agent_id"] = pathId
                payload["session_id"] = pathId
            }
        case "chat", "conversation":
            payload["kind"] = "chat"
            if !pathId.isEmpty {
                payload["conversation_id"] = pathId
            }
        default:
            break
        }

        if let data = try? JSONSerialization.data(withJSONObject: payload),
           let jsonStr = String(data: data, encoding: .utf8),
           let handler = rustNotificationClickedFn {
            jsonStr.withCString { cStr in
                handler(cStr)
            }
            NSLog("[WebbeeIOSBridge] Routed Dynamic Island deep link: %@", url.absoluteString)
            return true
        }
        return false
    }

    private func requestRemoteNotificationsIfAuthorized() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                DispatchQueue.main.async {
                    UIApplication.shared.registerForRemoteNotifications()
                }
            default:
                break
            }
        }
    }

    /// Explicitly requests notification permission if not yet asked, then registers for APNs.
    /// Triggered by Rust once the user is authenticated (`hub_events_start`), avoiding prompts on the login screen.
    public func requestPushRegistration() {
        installApnsDelegateHooksIfNeeded()
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            switch settings.authorizationStatus {
            case .authorized, .provisional, .ephemeral:
                DispatchQueue.main.async {
                    UIApplication.shared.registerForRemoteNotifications()
                }
            case .notDetermined:
                center.requestAuthorization(options: [.alert, .badge, .sound]) { granted, _ in
                    if granted {
                        DispatchQueue.main.async {
                            UIApplication.shared.registerForRemoteNotifications()
                        }
                    }
                }
            default:
                break
            }
        }
    }

    private func detectApnsEnvironment() -> String {
        #if DEBUG
        return "sandbox"
        #else
        if let provisionPath = Bundle.main.path(forResource: "embedded", ofType: "mobileprovision"),
           let data = try? Data(contentsOf: URL(fileURLWithPath: provisionPath)),
           let ascii = String(data: data, encoding: .isoLatin1),
           let plistStart = ascii.range(of: "<plist"),
           let plistEnd = ascii.range(of: "</plist>") {
            let plistString = String(ascii[plistStart.lowerBound..<plistEnd.upperBound])
            if let plistData = plistString.data(using: .utf8),
               let parsed = try? PropertyListSerialization.propertyList(
                   from: plistData,
                   options: [],
                   format: nil
               ) as? [String: Any],
               let entitlements = parsed["Entitlements"] as? [String: Any],
               let apsEnv = entitlements["aps-environment"] as? String {
                return apsEnv.lowercased() == "development" ? "sandbox" : "production"
            }
        }
        return "production"
        #endif
    }

    public func handleApnsDeviceToken(_ deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        guard !hex.isEmpty else { return }
        cachedApnsTokenHex = hex
        forwardApnsTokenToRust(hex)
    }

    private func forwardApnsTokenToRust(_ tokenHex: String) {
        guard let fn = rustApnsTokenFn else { return }
        let env = detectApnsEnvironment()
        let bundleId = Bundle.main.bundleIdentifier ?? "io.imperal.webbee.mobile"
        tokenHex.withCString { cTok in
            "ios".withCString { cPlat in
                env.withCString { cEnv in
                    bundleId.withCString { cBundle in
                        fn(cTok, cPlat, cEnv, cBundle)
                    }
                }
            }
        }
    }

    private func startPeriodicSync() {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.syncTimer?.invalidate()
            self.syncTimer = Timer.scheduledTimer(withTimeInterval: 30.0, repeats: true) { [weak self] _ in
                self?.syncNonSecretContextToWatch(force: false)
            }
        }
    }

    public func registerRustWatchApprover(
        approveFn: RustApproveWatchCodeFn?,
        freeFn: RustFreeStringFn?
    ) {
        rustApproveWatchCodeFn = approveFn
        rustFreeStringFn = freeFn
    }

    public func registerRustNotificationClickHandler(_ handler: RustNotificationClickedFn?) {
        rustNotificationClickedFn = handler
    }

    public func registerRustLifecycleHooks(
        foregroundFn: RustForegroundFn?,
        bgRefreshFn: RustBgRefreshFn?,
        apnsTokenFn: RustApnsTokenFn?
    ) {
        rustForegroundFn = foregroundFn
        rustBgRefreshFn = bgRefreshFn
        rustApnsTokenFn = apnsTokenFn
        if let hex = cachedApnsTokenHex {
            forwardApnsTokenToRust(hex)
        }
    }

    public func registerRustRuntimeEventHandler(_ handler: RustRuntimeEventFn?) {
        rustRuntimeEventFn = handler
        emitRuntimeEvent([
            "kind": "runtime_snapshot",
            "low_power_mode": ProcessInfo.processInfo.isLowPowerModeEnabled,
            "network_satisfied": currentNetworkStatus().satisfied,
            "network_interface": currentNetworkStatus().interface,
            "network_expensive": currentNetworkStatus().expensive,
            "network_constrained": currentNetworkStatus().constrained,
        ])
    }

    // MARK: - Low Power Mode, AVAudioSession Resilience & NWPathMonitor (Wi-Fi <-> 5G)

    private func currentNetworkStatus() -> (satisfied: Bool, interface: String, expensive: Bool, constrained: Bool) {
        runtimeStateLock.lock()
        defer { runtimeStateLock.unlock() }
        return (lastNetworkSatisfied, lastNetworkInterface, lastNetworkExpensive, lastNetworkConstrained)
    }

    public func getRuntimeStatusJson() -> String {
        let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        let net = currentNetworkStatus()
        return jsonString(from: [
            "supported": true,
            "low_power_mode": lowPower,
            "network_satisfied": net.satisfied,
            "network_interface": net.interface,
            "network_expensive": net.expensive,
            "network_constrained": net.constrained,
            "ts": Int(Date().timeIntervalSince1970 * 1000),
        ])
    }

    private func emitRuntimeEvent(_ fields: [String: Any]) {
        guard let fn = rustRuntimeEventFn else { return }
        var payload = fields
        payload["ts"] = Int(Date().timeIntervalSince1970 * 1000)
        let encoded = jsonString(from: payload)
        encoded.withCString { cStr in
            fn(cStr)
        }
    }

    @objc private func handlePowerStateDidChange() {
        let lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        runtimeStateLock.lock()
        let changed = (lowPower != lastLowPowerModeEnabled)
        lastLowPowerModeEnabled = lowPower
        runtimeStateLock.unlock()
        if changed {
            NSLog("[WebbeeIOSBridge] Low Power Mode changed -> %@", lowPower ? "ON" : "OFF")
        }
        emitRuntimeEvent([
            "kind": "power_state",
            "low_power_mode": lowPower,
        ])
    }

    @objc private func handleAudioSessionInterruption(_ notification: Notification) {
        guard let userInfo = notification.userInfo,
              let rawType = userInfo[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: rawType) else {
            return
        }
        switch type {
        case .began:
            NSLog("[WebbeeIOSBridge] AVAudioSession interruption BEGAN")
            voiceAudioQueue.async { [weak self] in
                guard let self else { return }
                self.voicePlayerNode?.pause()
                self.voiceEngine?.pause()
                self.activeEncodedPlayer?.pause()
            }
            emitRuntimeEvent([
                "kind": "audio_interruption",
                "phase": "began",
                "should_resume": false,
            ])
        case .ended:
            let rawOpts = userInfo[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let opts = AVAudioSession.InterruptionOptions(rawValue: rawOpts)
            let shouldResume = opts.contains(.shouldResume)
            NSLog("[WebbeeIOSBridge] AVAudioSession interruption ENDED (shouldResume=%@)", shouldResume ? "true" : "false")
            let wantVoice = isVoiceChatAudioMode || voiceSessionActive
            configureAudioSession(voiceChat: wantVoice)
            if voiceSessionActive {
                voiceAudioQueue.async { [weak self] in
                    guard let self else { return }
                    if let engine = self.voiceEngine, !engine.isRunning {
                        try? engine.start()
                        self.voicePlayerNode?.play()
                    }
                    if shouldResume {
                        self.activeEncodedPlayer?.play()
                    }
                }
            }
            emitRuntimeEvent([
                "kind": "audio_interruption",
                "phase": "ended",
                "should_resume": shouldResume,
            ])
        @unknown default:
            break
        }
    }

    @objc private func handleAudioSessionRouteChange(_ notification: Notification) {
        let userInfo = notification.userInfo
        let rawReason = userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt ?? 0
        let reason = AVAudioSession.RouteChangeReason(rawValue: rawReason) ?? .unknown
        let reasonLabel: String
        switch reason {
        case .newDeviceAvailable: reasonLabel = "new_device_available"
        case .oldDeviceUnavailable: reasonLabel = "old_device_unavailable"
        case .categoryChange: reasonLabel = "category_change"
        case .override: reasonLabel = "override"
        case .wakeFromSleep: reasonLabel = "wake_from_sleep"
        case .noSuitableRouteForCategory: reasonLabel = "no_suitable_route"
        case .routeConfigurationChange: reasonLabel = "route_configuration_change"
        default: reasonLabel = "unknown"
        }

        let currentOutputs = AVAudioSession.sharedInstance().currentRoute.outputs
        let outputPort = currentOutputs.first?.portType.rawValue ?? "unknown"

        if (reason == .oldDeviceUnavailable || reason == .newDeviceAvailable) && (isVoiceChatAudioMode || voiceSessionActive) {
            configureAudioSession(voiceChat: true)
            if voiceSessionActive {
                voiceAudioQueue.async { [weak self] in
                    guard let self else { return }
                    if let engine = self.voiceEngine, !engine.isRunning {
                        try? engine.start()
                        self.voicePlayerNode?.play()
                    }
                }
            }
        }

        NSLog("[WebbeeIOSBridge] AVAudioSession routeChange reason=%@ output=%@", reasonLabel, outputPort)
        emitRuntimeEvent([
            "kind": "audio_route_change",
            "reason": reasonLabel,
            "output_port": outputPort,
        ])
    }

    private func startNetworkPathMonitor() {
        guard networkPathMonitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            let satisfied = (path.status == .satisfied)
            let iface: String
            if !satisfied {
                iface = "none"
            } else if path.usesInterfaceType(.wifi) {
                iface = "wifi"
            } else if path.usesInterfaceType(.cellular) {
                iface = "cellular"
            } else if path.usesInterfaceType(.wiredEthernet) {
                iface = "wired"
            } else {
                iface = "other"
            }
            let expensive = path.isExpensive
            let constrained = path.isConstrained

            self.runtimeStateLock.lock()
            let wasInitialized = self.hasReceivedInitialNetworkPath
            let prevSatisfied = self.lastNetworkSatisfied
            let prevIface = self.lastNetworkInterface
            self.lastNetworkSatisfied = satisfied
            self.lastNetworkInterface = iface
            self.lastNetworkExpensive = expensive
            self.lastNetworkConstrained = constrained
            self.hasReceivedInitialNetworkPath = true
            self.runtimeStateLock.unlock()

            let changed = !wasInitialized || prevSatisfied != satisfied || prevIface != iface
            guard changed else { return }
            let switchedInterface = wasInitialized && prevSatisfied && satisfied && prevIface != iface && prevIface != "unknown"
            NSLog(
                "[WebbeeIOSBridge] NWPathMonitor satisfied=%@ iface=%@ prev=%@ switched=%@",
                satisfied ? "true" : "false",
                iface,
                prevIface,
                switchedInterface ? "true" : "false"
            )
            self.emitRuntimeEvent([
                "kind": "network_path_change",
                "network_satisfied": satisfied,
                "network_interface": iface,
                "previous_interface": prevIface,
                "switched_interface": switchedInterface,
                "network_expensive": expensive,
                "network_constrained": constrained,
            ])
        }
        networkPathMonitor = monitor
        monitor.start(queue: networkMonitorQueue)
    }

    // MARK: - Dynamic Island / ActivityKit Live Activity

    public func updateLiveActivity(
        phase: String,
        mode: String,
        subtitle: String,
        transcript: String,
        reply: String,
        metaJson: String = "{}"
    ) {
        let normalizedPhase = phase.isEmpty ? "idle" : phase
        let normalizedMode = mode.isEmpty ? "live" : mode
        let wantVoiceChat = normalizedMode == "live" && normalizedPhase != "idle" && normalizedPhase != "error"
        setVoiceChatAudioMode(active: wantVoiceChat)

        var activeAgentsCount = 0
        var waitingCount = 0
        var progress: Double = 0
        var deviceLabel = ""
        var deepLink = normalizedMode == "approval"
            ? "webbee://security"
            : (normalizedMode == "agents" ? "webbee://agent" : "webbee://voice")
        var taskTitle = ""
        var actionLine = ""
        var thinkingLine = ""
        var guideLine = ""
        var alertText = ""
        var stepLabel = ""
        var focusedAgentId = ""
        var rawAgentSlots: [[String: Any]] = []
        var rawRecentBeats: [[String: Any]] = []

        if let data = metaJson.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            if let v = obj["active_agents_count"] as? Int {
                activeAgentsCount = max(0, v)
            } else if let v = obj["active_agents_count"] as? Double {
                activeAgentsCount = max(0, Int(v))
            }
            if let v = obj["waiting_count"] as? Int {
                waitingCount = max(0, v)
            } else if let v = obj["waiting_count"] as? Double {
                waitingCount = max(0, Int(v))
            }
            if let v = obj["progress"] as? Double, v.isFinite {
                progress = max(0, min(1, v > 1.0 ? v / 100.0 : v))
            } else if let v = obj["progress"] as? Int {
                progress = max(0, min(1, Double(v) / 100.0))
            }
            if let v = obj["device_label"] as? String {
                deviceLabel = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(36))
            }
            if let v = obj["deep_link"] as? String {
                let clean = v.trimmingCharacters(in: .whitespacesAndNewlines)
                if clean.hasPrefix("webbee://") {
                    deepLink = String(clean.prefix(120))
                }
            }
            if let v = obj["task_title"] as? String {
                taskTitle = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(96))
            }
            if let v = obj["action_line"] as? String {
                actionLine = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
            }
            if let v = obj["thinking_line"] as? String {
                thinkingLine = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
            }
            if let v = obj["guide_line"] as? String {
                guideLine = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
            }
            if let v = obj["alert_text"] as? String {
                alertText = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
            }
            if let v = obj["step_label"] as? String {
                stepLabel = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(32))
            }
            if let v = obj["focused_agent_id"] as? String {
                focusedAgentId = String(v.trimmingCharacters(in: .whitespacesAndNewlines).prefix(48))
            }
            if let rawSlots = obj["agent_slots"] as? [[String: Any]] {
                rawAgentSlots = Array(rawSlots.prefix(4))
            }
            if let rawBeats = obj["recent_beats"] as? [[String: Any]] {
                rawRecentBeats = Array(rawBeats.prefix(5))
            }
        }

        let resolvedTaskTitle = taskTitle.isEmpty ? String(subtitle.prefix(96)) : taskTitle
        let resolvedActionLine = actionLine.isEmpty ? String(transcript.prefix(120)) : actionLine

        var sharedSlots: [WebbeeSharedAgentSlot] = []
        for rawSlot in rawAgentSlots {
            let slotId = (rawSlot["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let slotName = (rawSlot["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !slotId.isEmpty, !slotName.isEmpty else { continue }
            let slotKind = (rawSlot["kind"] as? String ?? "agent").trimmingCharacters(in: .whitespacesAndNewlines)
            let slotPhase = (rawSlot["phase"] as? String ?? "working").trimmingCharacters(in: .whitespacesAndNewlines)
            let slotTask = String((rawSlot["task"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(72))
            let slotAction = String((rawSlot["actionLine"] as? String ?? rawSlot["action_line"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(96))
            let slotThinking = String((rawSlot["thinkingLine"] as? String ?? rawSlot["thinking_line"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(96))
            let slotGuide = String((rawSlot["guideLine"] as? String ?? rawSlot["guide_line"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(96))
            var slotProgress: Double = 0
            if let p = rawSlot["progress"] as? Double, p.isFinite {
                slotProgress = max(0, min(1, p > 1.0 ? p / 100.0 : p))
            } else if let p = rawSlot["progress"] as? Int {
                slotProgress = max(0, min(1, Double(p) / 100.0))
            }
            let slotStep = String((rawSlot["stepLabel"] as? String ?? rawSlot["step_label"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(24))
            let slotDev = String((rawSlot["deviceLabel"] as? String ?? rawSlot["device_label"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).prefix(28))
            let slotLinkRaw = (rawSlot["deepLink"] as? String ?? rawSlot["deep_link"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let slotLink = slotLinkRaw.hasPrefix("webbee://") ? String(slotLinkRaw.prefix(96)) : "webbee://agent"
            let slotAlert = (rawSlot["hasAlert"] as? Bool) ?? (rawSlot["has_alert"] as? Bool) ?? false
            let slotRawBeats = (rawSlot["recentBeats"] as? [[String: Any]]) ?? (rawSlot["recent_beats"] as? [[String: Any]]) ?? []
            let slotBeats = slotRawBeats.prefix(5).enumerated().compactMap {
                WebbeeSharedLiveBeat.from(dictionary: $0.element, fallbackIndex: $0.offset)
            }
            sharedSlots.append(
                WebbeeSharedAgentSlot(
                    id: String(slotId.prefix(40)),
                    kind: slotKind.isEmpty ? "agent" : String(slotKind.prefix(16)),
                    name: String(slotName.prefix(28)),
                    phase: slotPhase.isEmpty ? "working" : String(slotPhase.prefix(16)),
                    task: slotTask,
                    actionLine: slotAction,
                    thinkingLine: slotThinking,
                    guideLine: slotGuide,
                    progress: slotProgress,
                    stepLabel: slotStep,
                    deviceLabel: slotDev,
                    deepLink: slotLink,
                    hasAlert: slotAlert,
                    recentBeats: slotBeats
                )
            )
        }

        let sharedBeats = rawRecentBeats.enumerated().compactMap {
            WebbeeSharedLiveBeat.from(dictionary: $0.element, fallbackIndex: $0.offset)
        }
        let sharedSnapshot = WebbeeSharedLiveSnapshot(
            active: normalizedPhase.lowercased() != "idle" || waitingCount > 0 || !sharedSlots.isEmpty,
            phase: normalizedPhase,
            mode: normalizedMode,
            subtitle: String(subtitle.prefix(96)),
            taskTitle: resolvedTaskTitle,
            actionLine: resolvedActionLine,
            thinkingLine: thinkingLine,
            guideLine: guideLine,
            alertText: alertText,
            stepLabel: stepLabel,
            activeAgentsCount: activeAgentsCount,
            waitingCount: waitingCount,
            progress: progress,
            deviceLabel: deviceLabel,
            deepLink: deepLink,
            focusedAgentId: focusedAgentId,
            agentSlots: sharedSlots,
            recentBeats: sharedBeats,
            updatedAt: Date()
        )
        cachedSharedSnapshot = sharedSnapshot
        WebbeeSharedSnapshotStore.save(sharedSnapshot, reloadWidget: true)
        pushLiveSnapshotToWatch(sharedSnapshot, force: false)

        #if canImport(ActivityKit)
        if #available(iOS 16.2, *) {
            let agentSlots: [WebbeeLiveAgentSlot] = sharedSlots.map { slot in
                WebbeeLiveAgentSlot(
                    id: slot.id,
                    kind: slot.kind,
                    name: slot.name,
                    phase: slot.phase,
                    task: slot.task,
                    actionLine: slot.actionLine,
                    thinkingLine: slot.thinkingLine,
                    guideLine: slot.guideLine,
                    progress: slot.progress,
                    stepLabel: slot.stepLabel,
                    deviceLabel: slot.deviceLabel,
                    deepLink: slot.deepLink,
                    hasAlert: slot.hasAlert
                )
            }
            Task { @MainActor in
                let auth = ActivityAuthorizationInfo()
                guard auth.areActivitiesEnabled else {
                    NSLog("[WebbeeIOSBridge] Live Activities are disabled for Webbee Mobile in iOS Settings")
                    return
                }
                let state = WebbeeLiveActivityAttributes.ContentState(
                    phase: normalizedPhase,
                    mode: normalizedMode,
                    subtitle: String(subtitle.prefix(96)),
                    transcript: String(transcript.prefix(120)),
                    reply: String(reply.prefix(120)),
                    taskTitle: resolvedTaskTitle,
                    actionLine: resolvedActionLine,
                    thinkingLine: thinkingLine,
                    guideLine: guideLine,
                    alertText: alertText,
                    stepLabel: stepLabel,
                    activeAgentsCount: activeAgentsCount,
                    waitingCount: waitingCount,
                    progress: progress,
                    deviceLabel: deviceLabel,
                    deepLink: deepLink,
                    focusedAgentId: focusedAgentId,
                    agentSlots: agentSlots,
                    updatedAt: Date()
                )
                let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(600))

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
        let idleSnapshot = WebbeeSharedLiveSnapshot.idle
        cachedSharedSnapshot = idleSnapshot
        WebbeeSharedSnapshotStore.save(idleSnapshot, reloadWidget: true)
        pushLiveSnapshotToWatch(idleSnapshot, force: true)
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

    public func sendLocalNotification(title: String, body: String, metadataJson: String = "{}") {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanBody = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let center = UNUserNotificationCenter.current()
        center.delegate = self

        var userInfoPayload: [AnyHashable: Any] = [:]
        if let data = metadataJson.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            for (k, v) in obj where !(v is NSNull) {
                userInfoPayload[k] = v
            }
        }

        let schedule = {
            let content = UNMutableNotificationContent()
            content.title = cleanTitle.isEmpty ? "Webbee" : String(cleanTitle.prefix(120))
            content.body = cleanBody.isEmpty ? "Waiting for your reply" : String(cleanBody.prefix(240))
            if !userInfoPayload.isEmpty {
                content.userInfo = userInfoPayload
            }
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
                        DispatchQueue.main.async {
                            UIApplication.shared.registerForRemoteNotifications()
                        }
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

    public func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        defer { completionHandler() }
        let userInfo = response.notification.request.content.userInfo
        var clean: [String: Any] = [:]
        let keys = [
            "kind", "id", "request_id", "confirmation_id",
            "session_id", "conversation_id", "agent_id", "notification_id",
        ]
        for key in keys {
            if let s = userInfo[key] as? String {
                let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    clean[key] = trimmed
                }
            }
        }
        // Also support APNs payloads nested under a custom `data` object
        if let nested = userInfo["data"] as? [String: Any] {
            for key in keys where clean[key] == nil {
                if let s = nested[key] as? String {
                    let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        clean[key] = trimmed
                    }
                }
            }
        }
        guard !clean.isEmpty, let fn = rustNotificationClickedFn else { return }
        let jsonStr = jsonString(from: clean)
        jsonStr.withCString { cStr in
            fn(cStr)
        }
    }

    // MARK: - Audio Session

    /// Ensures WKWebView voice recording and TTS audio route to the main speaker (not earpiece)
    /// and cleanly support AirPods / Bluetooth headsets.
    private func configureAudioSession(voiceChat: Bool = false) {
        let session = AVAudioSession.sharedInstance()
        do {
            // Keep .mixWithOthers even in .voiceChat mode so native AVAudioEngine TTS playback
            // never interrupts or suspends WKWebView's getUserMedia microphone capture between Live turns.
            var opts: AVAudioSession.CategoryOptions = [.defaultToSpeaker, .allowBluetoothA2DP, .mixWithOthers]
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
            NSLog("[WebbeeIOSBridge] AVAudioSession configured mode=%@", voiceChat ? "voiceChat(AEC+mix)" : "default")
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

    private func defaultGatewayUrl() -> String {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "ImperalGatewayURL") as? String {
            let trimmed = configured.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { return trimmed }
        }
        return "https://auth.imperal.io"
    }

    /// Loads ONLY non-secret runtime preferences (gateway URL + UI language + account hint) for WatchConnectivity.
    /// Zero-trust invariant (`imperal-auth-v2`): iPhone NEVER reads credentials/session.sealed or shares
    /// `access_token` / `refresh_token` with Apple Watch. Watch maintains its own independent
    /// session via RFC 8628 PKCE device-code pairing (`surface="watch"`).
    private func loadNonSecretWatchContext() -> [String: Any] {
        var gatewayUrl = defaultGatewayUrl()
        var language = Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true ? "ru" : "en"
        var account = ""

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
                if let acc = obj["last_account"] as? String {
                    let trimmed = acc.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        account = String(trimmed.prefix(254))
                    }
                }
            }
        }

        return [
            "gateway_url": gatewayUrl,
            "language": language,
            "account": account,
            "pairing_protocol": "imperal-auth-v2",
            "pairing_supported": true,
            "synced_at": Date().timeIntervalSince1970,
        ]
    }

    private func syncNonSecretContextToWatch(force: Bool) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }

        var payload = loadNonSecretWatchContext()
        let gw = payload["gateway_url"] as? String ?? ""
        let lang = payload["language"] as? String ?? ""
        let acc = payload["account"] as? String ?? ""
        let digest = "\(gw)|\(lang)|\(acc)"

        if !force && digest == lastSyncedDigest {
            return
        }
        lastSyncedDigest = digest
        payload["live_stream"] = cachedSharedSnapshot.watchPayloadDictionary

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

    /// Streams non-secret live thought beats (Webbee, Guide, tools, agents, progress, alerts)
    /// to paired Apple Watch over WatchConnectivity. Zero tokens ever leave iPhone.
    private func pushLiveSnapshotToWatch(_ snapshot: WebbeeSharedLiveSnapshot, force: Bool) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }

        let digest = "\(snapshot.active)|\(snapshot.phase)|\(snapshot.focusedAgentId)|\(snapshot.activeAgentsCount)|\(snapshot.waitingCount)|\(snapshot.taskTitle)|\(snapshot.actionLine)|\(snapshot.guideLine)|\(snapshot.thinkingLine)|\(snapshot.recentBeats.last?.id ?? "")|\(Int(round(snapshot.progress * 100)))"
        let now = Date()
        if !force && digest == lastWatchLiveDigest {
            return
        }
        if !force && now.timeIntervalSince(lastWatchLivePushAt) < 0.75 {
            return
        }
        lastWatchLiveDigest = digest
        lastWatchLivePushAt = now

        var ctx = loadNonSecretWatchContext()
        ctx["live_stream"] = snapshot.watchPayloadDictionary

        if session.isReachable {
            session.sendMessage(["live_stream": snapshot.watchPayloadDictionary], replyHandler: nil) { err in
                NSLog("[WebbeeIOSBridge] live_stream sendMessage warning: %@", err.localizedDescription)
            }
        }
        do {
            try session.updateApplicationContext(ctx)
        } catch {
            NSLog("[WebbeeIOSBridge] live_stream updateApplicationContext warning: %@", error.localizedDescription)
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
            syncNonSecretContextToWatch(force: true)
        }
    }

    public func sessionDidBecomeInactive(_ session: WCSession) {}

    public func sessionDidDeactivate(_ session: WCSession) {
        session.activate()
    }

    public func sessionReachabilityDidChange(_ session: WCSession) {
        if session.isReachable {
            syncNonSecretContextToWatch(force: true)
        }
    }

    // MARK: - Watch RFC 8628 Pairing Approval (Zero Token Sharing)

    /// Approves an Apple Watch RFC 8628 `user_code` via Rust `gateway::approve_watch_device_code`
    /// using iPhone's own single-owner session. No tokens ever cross WatchConnectivity.
    private func approveWatchPairingCode(
        userCode: String,
        deviceName: String,
        completion: @escaping ([String: Any]) -> Void
    ) {
        let cleanCode = userCode.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanCode.isEmpty else {
            completion(["ok": false, "error": "empty_user_code"])
            return
        }
        guard let approveFn = rustApproveWatchCodeFn, let freeFn = rustFreeStringFn else {
            completion(["ok": false, "error": "watch_approver_unavailable"])
            return
        }
        let cleanName = deviceName.trimmingCharacters(in: .whitespacesAndNewlines)
        let effectiveName = cleanName.isEmpty ? "Apple Watch" : cleanName

        DispatchQueue.global(qos: .userInitiated).async {
            let rawPtr: UnsafeMutablePointer<CChar>? = cleanCode.withCString { cCode in
                effectiveName.withCString { cName in
                    approveFn(cCode, cName)
                }
            }
            guard let ptr = rawPtr else {
                completion(["ok": false, "error": "watch_approve_null_response"])
                return
            }
            let jsonStr = String(cString: ptr)
            freeFn(ptr)

            if let data = jsonStr.data(using: .utf8),
               let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                completion(parsed)
            } else {
                completion(["ok": false, "error": "watch_approve_invalid_json"])
            }
        }
    }

    public func session(
        _ session: WCSession,
        didReceiveApplicationContext applicationContext: [String: Any]
    ) {
        // Intentionally ignore any legacy credential push payloads from older Watch builds.
    }

    public func session(
        _ session: WCSession,
        didReceiveMessage message: [String: Any],
        replyHandler: @escaping ([String: Any]) -> Void
    ) {
        let action = (message["action"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        if action == "approveWatchPairing" {
            let userCode = (message["user_code"] as? String) ?? ""
            let deviceName = (message["device_name"] as? String) ?? "Apple Watch"
            approveWatchPairingCode(userCode: userCode, deviceName: deviceName) { result in
                var reply = result
                let ctx = self.loadNonSecretWatchContext()
                reply["gateway_url"] = ctx["gateway_url"]
                reply["language"] = ctx["language"]
                reply["account"] = ctx["account"]
                replyHandler(reply)
            }
            return
        }

        if action == "requestLiveStream" {
            let snap = cachedSharedSnapshot.active
                ? cachedSharedSnapshot
                : (WebbeeSharedSnapshotStore.load() ?? cachedSharedSnapshot)
            replyHandler([
                "ok": true,
                "live_stream": snap.watchPayloadDictionary,
            ])
            return
        }

        if action == "selectLiveAgent" {
            let targetId = (message["agent_id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !targetId.isEmpty {
                let updated = cachedSharedSnapshot.focusing(slotId: targetId)
                cachedSharedSnapshot = updated
                WebbeeSharedSnapshotStore.save(updated, reloadWidget: true)
                #if canImport(ActivityKit)
                if #available(iOS 16.2, *) {
                    Task { @MainActor in
                        let activeActivities = Activity<WebbeeLiveActivityAttributes>.activities.filter {
                            $0.activityState == .active
                        }
                        for activity in activeActivities {
                            let nextState = activity.content.state.focusing(slotId: targetId)
                            let content = ActivityContent(state: nextState, staleDate: Date().addingTimeInterval(600))
                            await activity.update(content)
                        }
                    }
                }
                #endif
                replyHandler([
                    "ok": true,
                    "live_stream": updated.watchPayloadDictionary,
                ])
                return
            }
        }

        if action == "syncContext" || action == "syncAuth" {
            var ctx = loadNonSecretWatchContext()
            ctx["pairing_required"] = true
            ctx["live_stream"] = cachedSharedSnapshot.watchPayloadDictionary
            replyHandler(ctx)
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
            if !self.isVoiceChatAudioMode {
                self.configureAudioSession(voiceChat: true)
            }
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
                if !self.isVoiceChatAudioMode {
                    self.configureAudioSession(voiceChat: true)
                }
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
            if !self.isVoiceChatAudioMode {
                self.configureAudioSession(voiceChat: true)
            }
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
            if self.isVoiceChatAudioMode {
                self.configureAudioSession(voiceChat: false)
            }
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
            ?? "0.0.0-dev"
        return (osVer, devName, appVer)
    }

    // MARK: - iOS Keychain Secret Storage FFI (for Rust sealed vault & PQ master seed)

    /// Returns a standard-base64 encoded secret of `byteLen` bytes from iOS Keychain
    /// (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`), generating it once if absent.
    public func keychainGetOrCreateSecret(service: String, account: String, byteLen: Int) -> String? {
        let cleanService = service.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanAccount = account.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanService.isEmpty, !cleanAccount.isEmpty, byteLen > 0, byteLen <= 4096 else {
            return nil
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           data.count == byteLen {
            return data.base64EncodedString()
        }

        var randomBytes = [UInt8](repeating: 0, count: byteLen)
        let rngStatus = SecRandomCopyBytes(kSecRandomDefault, byteLen, &randomBytes)
        guard rngStatus == errSecSuccess else {
            NSLog("[WebbeeIOSBridge] SecRandomCopyBytes failed: %d", rngStatus)
            return nil
        }
        let secretData = Data(randomBytes)

        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
        ]
        SecItemDelete(deleteQuery as CFDictionary)

        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
            kSecValueData as String: secretData,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let addStatus = SecItemAdd(addQuery as CFDictionary, nil)
        guard addStatus == errSecSuccess else {
            NSLog("[WebbeeIOSBridge] SecItemAdd failed for %@/%@: %d", cleanService, cleanAccount, addStatus)
            return nil
        }
        return secretData.base64EncodedString()
    }

    public func keychainDeleteSecret(service: String, account: String) -> Bool {
        let cleanService = service.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanAccount = account.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanService.isEmpty, !cleanAccount.isEmpty else { return false }
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
        ]
        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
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

    // MARK: - Biometrics (Face ID / Touch ID / Optic ID via LAContext) & Biometric-Protected Local Key

    private func biometryTypeName(_ type: LABiometryType) -> String {
        switch type {
        case .faceID:
            return "face_id"
        case .touchID:
            return "touch_id"
        case .opticID:
            return "optic_id"
        default:
            return "none"
        }
    }

    public func getBiometricsStatusJson() -> String {
        let context = LAContext()
        var bioError: NSError?
        let bioAvailable = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &bioError)
        let bioType = biometryTypeName(context.biometryType)

        var passcodeError: NSError?
        let passcodeAvailable = context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &passcodeError)

        #if targetEnvironment(simulator)
        let isSimulator = true
        #else
        let isSimulator = false
        #endif

        var payload: [String: Any] = [
            "supported": true,
            "available": bioAvailable,
            "biometry_type": bioAvailable ? bioType : (passcodeAvailable ? "passcode" : "none"),
            "hardware_biometry_type": bioType,
            "passcode_fallback_available": passcodeAvailable,
            "simulator": isSimulator,
        ]
        if !bioAvailable, let err = bioError {
            payload["error"] = err.localizedDescription
        }
        return jsonString(from: payload)
    }

    public func authenticateBiometricsJson(reason: String, allowDevicePasscode: Bool) -> String {
        let cleanReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = cleanReason.isEmpty ? "Confirm sensitive Webbee action" : cleanReason

        let context = LAContext()
        var policyError: NSError?
        let policy: LAPolicy
        var authMethod = "none"

        if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &policyError) {
            policy = allowDevicePasscode ? .deviceOwnerAuthentication : .deviceOwnerAuthenticationWithBiometrics
            authMethod = biometryTypeName(context.biometryType)
            if authMethod == "none" {
                authMethod = "biometric"
            }
        } else if allowDevicePasscode && context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &policyError) {
            policy = .deviceOwnerAuthentication
            authMethod = "passcode"
        } else {
            return jsonString(from: [
                "ok": false,
                "supported": false,
                "available": false,
                "auth_method": "unavailable",
                "fallback_allowed": true,
                "error": policyError?.localizedDescription ?? "Biometric authentication unavailable",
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
                "available": true,
                "auth_method": authMethod,
                "fallback_allowed": false,
                "error": evalErrorMsg ?? (waitRes == .timedOut ? "Biometric authentication timed out" : "Biometric authentication cancelled"),
            ])
        }

        return jsonString(from: [
            "ok": true,
            "supported": true,
            "available": true,
            "auth_method": authMethod,
            "authenticated_at": Int(Date().timeIntervalSince1970),
        ])
    }

    /// Returns a standard-base64 encoded secret of `byteLen` bytes protected by iOS Biometrics /
    /// device passcode (`SecAccessControlCreateWithFlags(.userPresence)` on physical devices,
    /// with clean Keychain fallback on simulator where biometric ACLs may not be enrolled).
    public func keychainGetOrCreateBiometricSecret(
        service: String,
        account: String,
        byteLen: Int,
        reason: String
    ) -> String? {
        let cleanService = service.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanAccount = account.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanService.isEmpty, !cleanAccount.isEmpty, byteLen > 0, byteLen <= 4096 else {
            return nil
        }

        let cleanReason = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let prompt = cleanReason.isEmpty ? "Unlock Webbee local encryption key" : cleanReason

        let authContext = LAContext()
        authContext.localizedReason = prompt

        let readQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
            kSecUseAuthenticationContext as String: authContext,
        ]
        var result: AnyObject?
        if SecItemCopyMatching(readQuery as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           data.count == byteLen {
            return data.base64EncodedString()
        }

        var randomBytes = [UInt8](repeating: 0, count: byteLen)
        let rngStatus = SecRandomCopyBytes(kSecRandomDefault, byteLen, &randomBytes)
        guard rngStatus == errSecSuccess else {
            NSLog("[WebbeeIOSBridge] SecRandomCopyBytes failed for biometric secret: %d", rngStatus)
            return nil
        }
        let secretData = Data(randomBytes)

        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
        ]
        SecItemDelete(deleteQuery as CFDictionary)

        #if !targetEnvironment(simulator)
        if let access = SecAccessControlCreateWithFlags(
            nil,
            kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
            .userPresence,
            nil
        ) {
            let bioAddQuery: [String: Any] = [
                kSecClass as String: kSecClassGenericPassword,
                kSecAttrService as String: cleanService,
                kSecAttrAccount as String: cleanAccount,
                kSecValueData as String: secretData,
                kSecAttrAccessControl as String: access,
            ]
            if SecItemAdd(bioAddQuery as CFDictionary, nil) == errSecSuccess {
                return secretData.base64EncodedString()
            }
        }
        #endif

        let fallbackAddQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: cleanService,
            kSecAttrAccount as String: cleanAccount,
            kSecValueData as String: secretData,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        guard SecItemAdd(fallbackAddQuery as CFDictionary, nil) == errSecSuccess else {
            return nil
        }
        return secretData.base64EncodedString()
    }

    // MARK: - Zero-Trust Local SQLite Storage Protection (iOS FileProtection + Exclude from iCloud Backup)

    @objc public func protectLocalStoragePath(_ rawPath: String) -> Bool {
        let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let fm = FileManager.default
        guard fm.fileExists(atPath: trimmed) else { return false }

        var ok = true
        do {
            try fm.setAttributes(
                [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                ofItemAtPath: trimmed
            )
        } catch {
            NSLog("[WebbeeIOSBridge] Failed setting FileProtection on %@: %@", trimmed, error.localizedDescription)
            ok = false
        }

        var url = URL(fileURLWithPath: trimmed)
        do {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try url.setResourceValues(values)
        } catch {
            NSLog("[WebbeeIOSBridge] Failed excluding %@ from iCloud backup: %@", trimmed, error.localizedDescription)
            ok = false
        }
        return ok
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
    _ reply: UnsafePointer<CChar>?,
    _ metaJson: UnsafePointer<CChar>?
) {
    let p = phase.map { String(cString: $0) } ?? "idle"
    let m = mode.map { String(cString: $0) } ?? "live"
    let s = subtitle.map { String(cString: $0) } ?? ""
    let t = transcript.map { String(cString: $0) } ?? ""
    let r = reply.map { String(cString: $0) } ?? ""
    let meta = metaJson.map { String(cString: $0) } ?? "{}"
    WebbeeIOSBridge.shared.updateLiveActivity(
        phase: p,
        mode: m,
        subtitle: s,
        transcript: t,
        reply: r,
        metaJson: meta
    )
}

@_cdecl("webbee_ios_end_live_activity")
public func webbee_ios_end_live_activity() {
    WebbeeIOSBridge.shared.endLiveActivity()
}

@_cdecl("webbee_ios_send_notification")
public func webbee_ios_send_notification(
    _ title: UnsafePointer<CChar>?,
    _ body: UnsafePointer<CChar>?,
    _ metadataJson: UnsafePointer<CChar>?
) {
    let t = title.map { String(cString: $0) } ?? "Webbee"
    let b = body.map { String(cString: $0) } ?? ""
    let m = metadataJson.map { String(cString: $0) } ?? "{}"
    WebbeeIOSBridge.shared.sendLocalNotification(title: t, body: b, metadataJson: m)
}

@_cdecl("webbee_ios_request_push_registration")
public func webbee_ios_request_push_registration() {
    WebbeeIOSBridge.shared.requestPushRegistration()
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

@_cdecl("webbee_ios_keychain_get_or_create_secret")
public func webbee_ios_keychain_get_or_create_secret(
    _ service: UnsafePointer<CChar>?,
    _ account: UnsafePointer<CChar>?,
    _ byteLen: Int
) -> UnsafeMutablePointer<CChar>? {
    let svc = service.map { String(cString: $0) } ?? ""
    let acc = account.map { String(cString: $0) } ?? ""
    guard let b64 = WebbeeIOSBridge.shared.keychainGetOrCreateSecret(
        service: svc,
        account: acc,
        byteLen: byteLen
    ) else {
        return nil
    }
    return strdup(b64)
}

@_cdecl("webbee_ios_keychain_delete_secret")
public func webbee_ios_keychain_delete_secret(
    _ service: UnsafePointer<CChar>?,
    _ account: UnsafePointer<CChar>?
) -> Bool {
    let svc = service.map { String(cString: $0) } ?? ""
    let acc = account.map { String(cString: $0) } ?? ""
    return WebbeeIOSBridge.shared.keychainDeleteSecret(service: svc, account: acc)
}

@_cdecl("webbee_ios_register_rust_watch_approver")
public func webbee_ios_register_rust_watch_approver(
    _ approveFn: WebbeeIOSBridge.RustApproveWatchCodeFn?,
    _ freeFn: WebbeeIOSBridge.RustFreeStringFn?
) {
    WebbeeIOSBridge.shared.registerRustWatchApprover(approveFn: approveFn, freeFn: freeFn)
}

@_cdecl("webbee_ios_register_rust_notification_click_handler")
public func webbee_ios_register_rust_notification_click_handler(
    _ handlerFn: WebbeeIOSBridge.RustNotificationClickedFn?
) {
    WebbeeIOSBridge.shared.registerRustNotificationClickHandler(handlerFn)
}

@_cdecl("webbee_ios_register_rust_lifecycle_hooks")
public func webbee_ios_register_rust_lifecycle_hooks(
    _ foregroundFn: WebbeeIOSBridge.RustForegroundFn?,
    _ bgRefreshFn: WebbeeIOSBridge.RustBgRefreshFn?,
    _ apnsTokenFn: WebbeeIOSBridge.RustApnsTokenFn?
) {
    WebbeeIOSBridge.shared.registerRustLifecycleHooks(
        foregroundFn: foregroundFn,
        bgRefreshFn: bgRefreshFn,
        apnsTokenFn: apnsTokenFn
    )
}

@_cdecl("webbee_ios_free_string")
public func webbee_ios_free_string(_ ptr: UnsafeMutablePointer<CChar>?) {
    if let ptr {
        free(ptr)
    }
}

@_cdecl("webbee_ios_protect_path")
public func webbee_ios_protect_path(_ path: UnsafePointer<CChar>?) -> Bool {
    guard let path else { return false }
    return WebbeeIOSBridge.shared.protectLocalStoragePath(String(cString: path))
}

@_cdecl("webbee_ios_get_runtime_status")
public func webbee_ios_get_runtime_status() -> UnsafeMutablePointer<CChar>? {
    let json = WebbeeIOSBridge.shared.getRuntimeStatusJson()
    return strdup(json)
}

@_cdecl("webbee_ios_register_rust_runtime_event_handler")
public func webbee_ios_register_rust_runtime_event_handler(
    _ handlerFn: WebbeeIOSBridge.RustRuntimeEventFn?
) {
    WebbeeIOSBridge.shared.registerRustRuntimeEventHandler(handlerFn)
}

@_cdecl("webbee_ios_biometrics_status")
public func webbee_ios_biometrics_status() -> UnsafeMutablePointer<CChar>? {
    let json = WebbeeIOSBridge.shared.getBiometricsStatusJson()
    return strdup(json)
}

@_cdecl("webbee_ios_biometrics_authenticate")
public func webbee_ios_biometrics_authenticate(
    _ reason: UnsafePointer<CChar>?,
    _ allowDevicePasscode: Bool
) -> UnsafeMutablePointer<CChar>? {
    let r = reason.map { String(cString: $0) } ?? ""
    let json = WebbeeIOSBridge.shared.authenticateBiometricsJson(
        reason: r,
        allowDevicePasscode: allowDevicePasscode
    )
    return strdup(json)
}

@_cdecl("webbee_ios_keychain_get_or_create_biometric_secret")
public func webbee_ios_keychain_get_or_create_biometric_secret(
    _ service: UnsafePointer<CChar>?,
    _ account: UnsafePointer<CChar>?,
    _ byteLen: Int,
    _ reason: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>? {
    let svc = service.map { String(cString: $0) } ?? ""
    let acc = account.map { String(cString: $0) } ?? ""
    let r = reason.map { String(cString: $0) } ?? ""
    guard let b64 = WebbeeIOSBridge.shared.keychainGetOrCreateBiometricSecret(
        service: svc,
        account: acc,
        byteLen: byteLen,
        reason: r
    ) else {
        return nil
    }
    return strdup(b64)
}
