import Combine
import Foundation
import Security
import WatchConnectivity
import WatchKit

enum WatchDeviceAuthState: Equatable {
    case idle
    case requesting
    case waiting(userCode: String, verificationUri: String)
    case authorized
    case expired
    case failed(String)
}

/// Manages an independent Imperal authentication session (`surface="watch"`) on Apple Watch:
/// 1. Standalone RFC 8628 device-code + PKCE S256 sign-in directly on Watch (no iPhone required).
/// 2. Optional one-tap pairing via paired iPhone (`approveWatchPairing`): Watch sends ONLY its
///    short-lived `user_code` over WatchConnectivity; iPhone approves it via Rust `/v1/auth/cli/device/approve`
///    and Watch obtains its OWN `access_token` + `refresh_token` directly from `/v1/auth/cli/device/token`.
/// 3. Zero token sharing: Watch NEVER accepts or pushes `access_token`/`refresh_token` over WatchConnectivity.
///    Only non-secret preferences (`gateway_url`, `language`) are synced with iPhone.
/// 4. Autonomous single-flight JWT refresh via `/v1/auth/refresh` signed with persistent `WatchDeviceKey`
///    (`X-Imperal-Proof` PoP, Mode A anti-strip safe on cold start), persisted in `ThisDeviceOnly` watchOS Keychain.
@MainActor
final class WatchAuthStore: NSObject, ObservableObject, WCSessionDelegate {
    @Published var accessToken: String = ""
    @Published var refreshToken: String = ""
    @Published var gatewayUrl: String = WatchConfig.defaultGatewayUrl
    @Published var language: String = Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true ? "ru" : "en"
    @Published var userEmail: String = ""
    @Published var userNickname: String = ""
    /// Non-secret account identifier (email or nickname) used to address RFC 8628 sign-in requests
    /// to the user's open devices (`POST /v1/auth/cli/device/authorize` -> `account`).
    /// Can be pre-filled from paired iPhone (zero tokens) OR entered/edited manually on Watch.
    @Published var signInAccount: String = ""
    @Published var isPhoneReachable: Bool = false
    @Published var isSyncing: Bool = false
    @Published var lastSyncError: String? = nil
    @Published var deviceAuthState: WatchDeviceAuthState = .idle

    /// Receives non-secret `live_stream` snapshots pushed from paired iPhone over WatchConnectivity.
    var onLiveStreamPayload: (([String: Any]) -> Void)? {
        didSet {
            if let cached = latestLiveStreamPayload {
                onLiveStreamPayload?(cached)
            }
        }
    }
    private var latestLiveStreamPayload: [String: Any]?

    var isAuthenticated: Bool {
        !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var isRu: Bool {
        language.lowercased().hasPrefix("ru")
    }

    var effectiveSignInAccount: String {
        let chosen = signInAccount.trimmingCharacters(in: .whitespacesAndNewlines)
        if !chosen.isEmpty { return chosen }
        let email = userEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !email.isEmpty { return email }
        let nick = userNickname.trimmingCharacters(in: .whitespacesAndNewlines)
        if !nick.isEmpty { return nick }
        return ""
    }

    var displayAccountLabel: String {
        let email = userEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !email.isEmpty { return email }
        let nick = userNickname.trimmingCharacters(in: .whitespacesAndNewlines)
        if !nick.isEmpty { return nick }
        let chosen = signInAccount.trimmingCharacters(in: .whitespacesAndNewlines)
        if !chosen.isEmpty { return chosen }
        return isRu ? "Аккаунт Imperal" : "Imperal Account"
    }

    private let keychainService = WatchConfig.keychainService
    private let tokenAccount = "access_token"
    private let refreshTokenAccount = "refresh_token"
    private let defaultsGatewayKey = "webbee_watch_gateway_url"
    private let defaultsLangKey = "webbee_watch_language"
    private let defaultsEmailKey = "webbee_watch_email"
    private let defaultsNicknameKey = "webbee_watch_nickname"
    private let defaultsSignInAccountKey = "webbee_watch_signin_account"
    private let defaultsPhoneAccountHintKey = "webbee_watch_phone_account_hint"
    private let defaultsManualAccountFlagKey = "webbee_watch_signin_account_manual"

    private let gateway = WatchGatewayClient()
    private var inFlightRefresh: Task<String?, Never>?
    private var deviceFlowTask: Task<Void, Never>?

    override init() {
        super.init()
        loadPersistedState()
        activateSession()
    }

    func activateSession() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.delegate !== self {
            session.delegate = self
        }
        if session.activationState != .activated {
            session.activate()
        }
    }

    func setManualSignInAccount(_ raw: String) {
        let trimmed = String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(254))
        if trimmed.isEmpty {
            UserDefaults.standard.set(false, forKey: defaultsManualAccountFlagKey)
            let phoneHint = (UserDefaults.standard.string(forKey: defaultsPhoneAccountHintKey) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            signInAccount = phoneHint
            if phoneHint.isEmpty {
                UserDefaults.standard.removeObject(forKey: defaultsSignInAccountKey)
            } else {
                UserDefaults.standard.set(phoneHint, forKey: defaultsSignInAccountKey)
            }
        } else {
            signInAccount = trimmed
            UserDefaults.standard.set(trimmed, forKey: defaultsSignInAccountKey)
            UserDefaults.standard.set(true, forKey: defaultsManualAccountFlagKey)
        }
    }

    // MARK: - Standalone RFC 8628 Device-Code Sign-In & Zero-Token iPhone Pairing

    func pairViaPairedPhone() {
        startStandaloneDeviceSignIn(autoApproveViaPhone: true)
    }

    func startStandaloneDeviceSignIn(autoApproveViaPhone: Bool = false) {
        cancelStandaloneDeviceSignIn()
        lastSyncError = nil
        if WCSession.isSupported() {
            let cachedCtx = WCSession.default.receivedApplicationContext
            if !cachedCtx.isEmpty {
                applyPreferencesPayload(cachedCtx)
            }
        }
        deviceAuthState = .requesting
        if autoApproveViaPhone {
            isSyncing = true
        }

        let gw = WatchConfig.normalizedGatewayBase(gatewayUrl)
        let targetAccount = effectiveSignInAccount
        deviceFlowTask = Task { [weak self] in
            guard let self else { return }
            defer { self.isSyncing = false }
            do {
                let challenge = try await self.gateway.startDeviceAuth(
                    gatewayUrl: gw,
                    account: targetAccount.isEmpty ? nil : targetAccount
                )
                try Task.checkCancellation()

                self.deviceAuthState = .waiting(
                    userCode: challenge.userCode,
                    verificationUri: challenge.verificationUri
                )

                if autoApproveViaPhone {
                    let approved = await self.requestPhoneApprovalForWatchCode(challenge.userCode)
                    self.isSyncing = false
                    if !approved.ok, let errMsg = approved.error, !errMsg.isEmpty {
                        self.lastSyncError = errMsg
                    }
                }

                var pollInterval = max(2, challenge.interval)
                let deadline = Date().addingTimeInterval(TimeInterval(max(60, challenge.expiresIn)))

                while Date() < deadline {
                    try Task.checkCancellation()
                    try await Task.sleep(nanoseconds: UInt64(pollInterval) * 1_000_000_000)
                    try Task.checkCancellation()

                    let result = try await self.gateway.pollDeviceToken(
                        deviceCode: challenge.deviceCode,
                        codeVerifier: challenge.codeVerifier,
                        gatewayUrl: gw
                    )

                    switch result {
                    case .pending:
                        continue
                    case .slowDown:
                        pollInterval = min(pollInterval + 3, 15)
                        continue
                    case .authorized(let tokens):
                        self.applyAuthenticatedTokens(tokens)
                        self.deviceAuthState = .authorized
                        await self.refreshProfileIfNeeded()
                        return
                    case .expired:
                        self.deviceAuthState = .expired
                        return
                    case .denied(let reason):
                        self.deviceAuthState = .failed(reason)
                        return
                    }
                }

                self.deviceAuthState = .expired
            } catch is CancellationError {
                self.deviceAuthState = .idle
            } catch {
                self.deviceAuthState = .failed(error.localizedDescription)
            }
        }
    }

    func cancelStandaloneDeviceSignIn() {
        deviceFlowTask?.cancel()
        deviceFlowTask = nil
        isSyncing = false
        if deviceAuthState != .idle {
            deviceAuthState = .idle
        }
    }

    /// Sends ONLY the short-lived RFC 8628 `user_code` to the paired iPhone so iPhone can approve
    /// the Watch's independent session via Rust `POST /v1/auth/cli/device/approve`.
    /// No access/refresh tokens ever cross WatchConnectivity.
    private func requestPhoneApprovalForWatchCode(_ userCode: String) async -> (ok: Bool, error: String?) {
        guard WCSession.isSupported() else {
            return (false, isRu ? "iPhone недоступен — введи код вручную" : "iPhone unavailable — enter code manually")
        }
        let session = WCSession.default
        if session.activationState != .activated {
            session.activate()
        }
        guard session.isReachable else {
            return (
                false,
                isRu
                    ? "iPhone не рядом — введи код в Webbee или открой приложение на iPhone"
                    : "iPhone not nearby — enter the code in Webbee or open the iPhone app"
            )
        }

        let identity = WatchGatewayClient.currentDeviceIdentity()
        let payload: [String: Any] = [
            "action": "approveWatchPairing",
            "user_code": userCode,
            "device_name": identity.deviceName,
            "device_id": identity.deviceId,
            "surface": WatchConfig.canonicalSurface,
        ]

        return await withCheckedContinuation { continuation in
            var resumed = false
            let finish: @MainActor (Bool, String?) -> Void = { ok, err in
                guard !resumed else { return }
                resumed = true
                continuation.resume(returning: (ok, err))
            }

            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 12_000_000_000)
                finish(
                    false,
                    self.isRu
                        ? "iPhone не ответил вовремя — можно ввести код вручную"
                        : "iPhone timed out — you can still enter the code manually"
                )
            }

            session.sendMessage(payload) { [weak self] reply in
                Task { @MainActor in
                    self?.applyPreferencesPayload(reply)
                    let ok = (reply["ok"] as? Bool) == true
                    if ok {
                        finish(true, nil)
                    } else {
                        let rawErr = (reply["error"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        let msg = rawErr.isEmpty
                            ? (self?.isRu == true ? "Войди в Webbee на iPhone или введи код вручную" : "Sign in on iPhone or enter the code manually")
                            : rawErr
                        finish(false, msg)
                    }
                }
            } errorHandler: { [weak self] err in
                Task { @MainActor in
                    let fallback = self?.isRu == true
                        ? "Не удалось связаться с iPhone (\(err.localizedDescription))"
                        : "Could not reach iPhone (\(err.localizedDescription))"
                    finish(false, fallback)
                }
            }
        }
    }

    private func applyAuthenticatedTokens(_ tokens: WatchAuthTokens) {
        let cleanAccess = tokens.accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanRefresh = tokens.refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)
        accessToken = cleanAccess
        saveKeychainValue(cleanAccess, account: tokenAccount)
        if !cleanRefresh.isEmpty {
            refreshToken = cleanRefresh
            saveKeychainValue(cleanRefresh, account: refreshTokenAccount)
        }
        if let email = tokens.email?.trimmingCharacters(in: .whitespacesAndNewlines), !email.isEmpty {
            userEmail = email
            UserDefaults.standard.set(email, forKey: defaultsEmailKey)
            signInAccount = email
            UserDefaults.standard.set(email, forKey: defaultsSignInAccountKey)
        }
        if let nick = tokens.nickname?.trimmingCharacters(in: .whitespacesAndNewlines), !nick.isEmpty {
            userNickname = nick
            UserDefaults.standard.set(nick, forKey: defaultsNicknameKey)
            if signInAccount.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                signInAccount = nick
                UserDefaults.standard.set(nick, forKey: defaultsSignInAccountKey)
            }
        }
        lastSyncError = nil
    }

    func refreshProfileIfNeeded() async {
        guard isAuthenticated else { return }
        guard let token = await ensureFreshAccessToken(force: false), !token.isEmpty else { return }
        let gw = WatchConfig.normalizedGatewayBase(gatewayUrl)
        let refreshCb: @Sendable () async -> String? = { [weak self] in
            guard let self else { return nil }
            return await self.ensureFreshAccessToken(force: true)
        }
        if let profile = try? await gateway.fetchMe(token: token, gatewayUrl: gw, onRefreshToken: refreshCb) {
            if !profile.email.isEmpty {
                userEmail = profile.email
                UserDefaults.standard.set(profile.email, forKey: defaultsEmailKey)
                signInAccount = profile.email
                UserDefaults.standard.set(profile.email, forKey: defaultsSignInAccountKey)
            }
            if let nick = profile.nickname, !nick.isEmpty {
                userNickname = nick
                UserDefaults.standard.set(nick, forKey: defaultsNicknameKey)
                if signInAccount.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    signInAccount = nick
                    UserDefaults.standard.set(nick, forKey: defaultsSignInAccountKey)
                }
            }
        }
    }

    /// Clears Watch's independent session locally after terminal auth revocation (401/4401/invalid_grant).
    func handleTerminalAuthRevocation(reason: String) {
        clearLocalSession(errorMessage: reason)
    }

    func signOut() {
        let currentAccess = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        let currentRefresh = refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)
        let gw = WatchConfig.normalizedGatewayBase(gatewayUrl)

        clearLocalSession(errorMessage: nil)

        if !currentAccess.isEmpty || !currentRefresh.isEmpty {
            Task.detached {
                await WatchAuthStore.bestEffortRemoteLogout(
                    gatewayUrl: gw,
                    accessToken: currentAccess,
                    refreshToken: currentRefresh
                )
            }
        }
    }

    private func clearLocalSession(errorMessage: String?) {
        cancelStandaloneDeviceSignIn()
        inFlightRefresh?.cancel()
        inFlightRefresh = nil
        accessToken = ""
        refreshToken = ""
        userEmail = ""
        userNickname = ""
        lastSyncError = errorMessage
        deviceAuthState = .idle
        saveKeychainValue("", account: tokenAccount)
        saveKeychainValue("", account: refreshTokenAccount)
        UserDefaults.standard.removeObject(forKey: defaultsEmailKey)
        UserDefaults.standard.removeObject(forKey: defaultsNicknameKey)
    }

    private nonisolated static func bestEffortRemoteLogout(
        gatewayUrl: String,
        accessToken: String,
        refreshToken: String
    ) async {
        guard let url = URL(string: "\(gatewayUrl)/v1/auth/logout") else { return }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.timeoutInterval = 10
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        var body: [String: Any] = [
            "surface": WatchConfig.canonicalSurface,
        ]
        if !refreshToken.isEmpty {
            body["refresh_token"] = refreshToken
        }
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        WatchGatewayClient.authorizeRequest(&req, token: accessToken)
        _ = try? await URLSession.shared.data(for: req)
    }

    // MARK: - Non-Secret Preference Sync with iPhone (gateway_url, language ONLY)

    func syncPreferencesFromPhone() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.activationState != .activated {
            session.activate()
        }

        let cachedCtx = session.receivedApplicationContext
        if !cachedCtx.isEmpty {
            applyPreferencesPayload(cachedCtx)
        }

        guard session.isReachable else {
            lastSyncError = isRu
                ? "iPhone не рядом — настройки обновятся автоматически при подключении"
                : "iPhone not nearby — preferences will sync when reachable"
            return
        }

        isSyncing = true
        lastSyncError = nil
        session.sendMessage(["action": "syncContext"]) { [weak self] reply in
            Task { @MainActor in
                self?.isSyncing = false
                self?.applyPreferencesPayload(reply)
            }
        } errorHandler: { [weak self] err in
            Task { @MainActor in
                self?.isSyncing = false
                self?.lastSyncError = err.localizedDescription
            }
        }
    }

    // MARK: - Autonomous JWT Expiry Check & Single-Flight PoP Refresh

    static func jwtExp(from token: String) -> TimeInterval? {
        jwtClaimDouble(from: token, key: "exp")
    }

    static func jwtIat(from token: String) -> TimeInterval? {
        jwtClaimDouble(from: token, key: "iat")
    }

    private static func jwtClaimDouble(from token: String, key: String) -> TimeInterval? {
        let tok = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tok.isEmpty else { return nil }
        let parts = tok.split(separator: ".")
        guard parts.count == 3 else { return nil }
        var b64 = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64.append("=") }
        guard let data = Data(base64Encoded: b64),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return (json[key] as? Double) ?? (json[key] as? Int).map(Double.init)
    }

    func isAccessTokenExpiredOrExpiring(leewaySeconds: TimeInterval = 90) -> Bool {
        let tok = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tok.isEmpty else { return true }
        guard let exp = Self.jwtExp(from: tok) else { return false }
        return Date().timeIntervalSince1970 + leewaySeconds >= exp
    }

    private static func isRefreshInProgress(
        statusCode: Int,
        bodyData: Data,
        dynamicRetryable: [String] = []
    ) -> Bool {
        if statusCode == 409 {
            return true
        }
        if let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any] {
            let code = ((json["code"] as? String) ?? (json["error_code"] as? String) ?? (json["error"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            let reason = (json["reason"] as? String ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            if code == "refresh_in_progress"
                || reason == "claim_race_lost"
                || dynamicRetryable.contains(where: { !$0.isEmpty && (code == $0 || reason == $0) }) {
                return true
            }
        }
        return false
    }

    private static func isTerminalRefreshFailure(
        statusCode: Int,
        bodyData: Data,
        dynamicRetryable: [String] = [],
        dynamicTerminal: [String] = []
    ) -> (terminal: Bool, message: String) {
        var detail = ""
        var code = ""
        var reason = ""
        var explicitTerminal: Bool? = nil
        var explicitRetryable: Bool? = nil
        if let json = try? JSONSerialization.jsonObject(with: bodyData) as? [String: Any] {
            code = ((json["code"] as? String) ?? (json["error_code"] as? String) ?? (json["error"] as? String) ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            reason = (json["reason"] as? String ?? "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            detail = ((json["detail"] as? String) ?? (json["message"] as? String) ?? (json["error_description"] as? String) ?? code)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if let t = json["terminal"] as? Bool {
                explicitTerminal = t
            }
            if let r = json["retryable"] as? Bool {
                explicitRetryable = r
            }
        }
        let msg = detail.isEmpty ? "HTTP \(statusCode)" : detail
        let isDynamicRetryable = dynamicRetryable.contains(where: { !$0.isEmpty && (code == $0 || reason == $0) })
        if statusCode == 409
            || statusCode == 429
            || statusCode >= 500
            || statusCode == 0
            || code == "refresh_in_progress"
            || reason == "claim_race_lost"
            || isDynamicRetryable
            || explicitTerminal == false
            || explicitRetryable == true
        {
            return (false, msg)
        }
        if explicitTerminal == true {
            return (true, msg)
        }
        let lowerDetail = detail.lowercased()
        let terminalMarkers = [
            "invalid_grant",
            "invalid_token",
            "token_revoked",
            "session_revoked",
            "refresh_token_revoked",
            "refresh_token_reused",
            "rotated_reuse_detected",
            "reuse_detected",
            "revoked",
            "expired",
        ]
        let hasTerminalMarker = terminalMarkers.contains(where: {
            code.contains($0) || reason.contains($0) || lowerDetail.contains($0)
        }) || dynamicTerminal.contains(where: { !$0.isEmpty && (code == $0 || reason == $0) })
        // Only explicit `terminal: true` or HTTP 401/400 carrying a known terminal revocation/reuse code
        // clears Watch Keychain. Bare proxy 401 and WAF 403 remain transient (zero false logouts).
        if (statusCode == 401 || statusCode == 400) && hasTerminalMarker {
            return (true, msg)
        }
        return (false, msg)
    }

    /// Ensures a fresh Watch access token via single-flight `POST /v1/auth/refresh` signed with `X-Imperal-Proof`.
    /// Transient network/5xx/403 WAF/bare proxy-401/409 `refresh_in_progress` errors NEVER log the Watch out;
    /// HTTP 409 retries with 180/420/850ms + jitter and re-reads Watch Keychain before each retry.
    func ensureFreshAccessToken(force: Bool = false) async -> String? {
        if !force && !accessToken.isEmpty && !isAccessTokenExpiredOrExpiring() {
            return accessToken
        }
        if let existing = inFlightRefresh {
            return await existing.value
        }

        let task = Task<String?, Never> { [weak self] in
            guard let self else { return nil }
            let initialAccess = self.accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
            let rt = self.refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !rt.isEmpty else {
                if force || self.isAccessTokenExpiredOrExpiring(leewaySeconds: 0) {
                    self.clearLocalSession(
                        errorMessage: self.isRu ? "Сессия часов истекла — войди снова" : "Watch session expired — sign in again"
                    )
                    return nil
                }
                return self.accessToken.isEmpty ? nil : self.accessToken
            }

            let cleanBase = WatchConfig.normalizedGatewayBase(self.gatewayUrl)
            guard let url = URL(string: "\(cleanBase)/v1/auth/refresh") else {
                return self.accessToken.isEmpty ? nil : self.accessToken
            }

            let policy = await self.gateway.fetchRefreshPolicy(gatewayUrl: cleanBase)
            let backoffScheduleMs: [UInt64] = policy.backoffScheduleMs
            let maxAttempts = policy.maxAttempts
            for attempt in 0..<maxAttempts {
                // Before every retry after HTTP 409, re-read Watch Keychain in case a concurrent
                // extension/task already persisted rotated credentials.
                if attempt > 0 {
                    let storedAccess = (self.readKeychainValue(account: self.tokenAccount) ?? "")
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    let storedRefresh = (self.readKeychainValue(account: self.refreshTokenAccount) ?? "")
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    if !storedRefresh.isEmpty && storedRefresh != self.refreshToken {
                        self.refreshToken = storedRefresh
                    }
                    if !storedAccess.isEmpty && storedAccess != initialAccess {
                        self.accessToken = storedAccess
                        if !self.isAccessTokenExpiredOrExpiring(leewaySeconds: 30) {
                            self.lastSyncError = nil
                            return storedAccess
                        }
                    }
                }

                let currentRt = self.refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !currentRt.isEmpty else { break }

                var req = URLRequest(url: url)
                req.httpMethod = "POST"
                req.timeoutInterval = 15
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.setValue("application/json", forHTTPHeaderField: "Accept")

                var refreshBody: [String: Any] = [
                    "refresh_token": currentRt,
                    "surface": WatchConfig.canonicalSurface,
                    "auth_protocol": WatchConfig.authProtocolVersion,
                ]
                for (k, v) in WatchGatewayClient.currentDeviceIdentity().bodyFields {
                    refreshBody[k] = v
                }
                if let pubKey = WatchDeviceKey.shared.publicKeyB64Url() {
                    refreshBody["device_public_key_b64"] = pubKey
                }
                req.httpBody = try? JSONSerialization.data(withJSONObject: refreshBody)
                // Mode A anti-strip: always attach persistent PoP proof + canonical headers via single owner.
                WatchGatewayClient.authorizeRequest(&req, token: "")

                do {
                    let (data, resp) = try await URLSession.shared.data(for: req)
                    guard let http = resp as? HTTPURLResponse else {
                        return self.accessToken.isEmpty ? nil : self.accessToken
                    }
                    if (200...299).contains(http.statusCode),
                       let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       let newAccess = (json["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !newAccess.isEmpty {
                        self.accessToken = newAccess
                        self.saveKeychainValue(newAccess, account: self.tokenAccount)
                        let rotatedRefresh = (json["refresh_token"] as? String)?
                            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        if !rotatedRefresh.isEmpty {
                            self.refreshToken = rotatedRefresh
                            self.saveKeychainValue(rotatedRefresh, account: self.refreshTokenAccount)
                        }
                        self.lastSyncError = nil
                        return newAccess
                    }

                    if Self.isRefreshInProgress(
                        statusCode: http.statusCode,
                        bodyData: data,
                        dynamicRetryable: policy.retryableCodes
                    ),
                       attempt + 1 < maxAttempts {
                        let baseMs = backoffScheduleMs[min(attempt, backoffScheduleMs.count - 1)]
                        let jitterMs = UInt64.random(in: 25...140)
                        NSLog("[WatchAuthStore] HTTP 409 refresh_in_progress — retrying attempt %d after %llu ms", attempt + 2, baseMs + jitterMs)
                        try? await Task.sleep(nanoseconds: (baseMs + jitterMs) * 1_000_000)
                        continue
                    }

                    let check = Self.isTerminalRefreshFailure(
                        statusCode: http.statusCode,
                        bodyData: data,
                        dynamicRetryable: policy.retryableCodes,
                        dynamicTerminal: policy.terminalCodes
                    )
                    if check.terminal {
                        NSLog("[WatchAuthStore] Terminal refresh failure (HTTP %d): %@", http.statusCode, check.message)
                        let reason = self.isRu
                            ? "Сессия часов отозвана (\(check.message))"
                            : "Watch session revoked (\(check.message))"
                        self.clearLocalSession(errorMessage: reason)
                        return nil
                    }

                    NSLog("[WatchAuthStore] Transient refresh error (HTTP %d): %@", http.statusCode, check.message)
                    return self.accessToken.isEmpty ? nil : self.accessToken
                } catch {
                    // Offline / timeout — preserve Watch credentials (never log out on transient error).
                    NSLog("[WatchAuthStore] Transient refresh transport error: %@", error.localizedDescription)
                    return self.accessToken.isEmpty ? nil : self.accessToken
                }
            }
            return self.accessToken.isEmpty ? nil : self.accessToken
        }

        inFlightRefresh = task
        let result = await task.value
        inFlightRefresh = nil
        return result
    }

    // MARK: - Persistence (Non-Secret Context + ThisDeviceOnly Keychain)

    /// Applies ONLY non-secret preferences (`gateway_url`, `language`, `account` hint) received over WatchConnectivity.
    /// Explicitly ignores any `access_token` / `refresh_token` keys (zero-token-sharing invariant).
    private func applyPreferencesPayload(_ payload: [String: Any]) {
        if let gw = payload["gateway_url"] as? String {
            let trimmed = gw.trimmingCharacters(in: .whitespacesAndNewlines)
            if WatchConfig.isAllowedGatewayUrl(trimmed) {
                let clean = WatchConfig.normalizedGatewayBase(trimmed)
                gatewayUrl = clean
                UserDefaults.standard.set(clean, forKey: defaultsGatewayKey)
            }
        }
        if let lang = payload["language"] as? String {
            let trimmed = lang.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if trimmed == "ru" || trimmed == "en" {
                language = trimmed
                UserDefaults.standard.set(trimmed, forKey: defaultsLangKey)
            }
        }
        if let rawAccount = payload["account"] as? String {
            let cleanAccount = String(rawAccount.trimmingCharacters(in: .whitespacesAndNewlines).prefix(254))
            if !cleanAccount.isEmpty {
                let previousHint = (UserDefaults.standard.string(forKey: defaultsPhoneAccountHintKey) ?? "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                UserDefaults.standard.set(cleanAccount, forKey: defaultsPhoneAccountHintKey)
                let isManualOverride = UserDefaults.standard.bool(forKey: defaultsManualAccountFlagKey)
                let current = signInAccount.trimmingCharacters(in: .whitespacesAndNewlines)
                if current.isEmpty || !isManualOverride || current == previousHint {
                    signInAccount = cleanAccount
                    UserDefaults.standard.set(cleanAccount, forKey: defaultsSignInAccountKey)
                }
            }
        }
        if let liveStream = payload["live_stream"] as? [String: Any] {
            latestLiveStreamPayload = liveStream
            onLiveStreamPayload?(liveStream)
        }
    }

    func requestLiveStreamFromPhone() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isReachable else { return }
        session.sendMessage(["action": "requestLiveStream"], replyHandler: { reply in
            Task { @MainActor [weak self] in
                self?.applyPreferencesPayload(reply)
            }
        }, errorHandler: { err in
            NSLog("[WatchAuthStore] requestLiveStream warning: %@", err.localizedDescription)
        })
    }

    func sendLiveAgentSelectionToPhone(_ agentId: String) {
        let cleanId = agentId.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanId.isEmpty, WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated, session.isReachable else { return }
        session.sendMessage(
            ["action": "selectLiveAgent", "agent_id": cleanId],
            replyHandler: { reply in
                Task { @MainActor [weak self] in
                    self?.applyPreferencesPayload(reply)
                }
            },
            errorHandler: { err in
                NSLog("[WatchAuthStore] selectLiveAgent warning: %@", err.localizedDescription)
            }
        )
    }

    private func loadPersistedState() {
        accessToken = readKeychainValue(account: tokenAccount) ?? ""
        refreshToken = readKeychainValue(account: refreshTokenAccount) ?? ""
        if let gw = UserDefaults.standard.string(forKey: defaultsGatewayKey),
           WatchConfig.isAllowedGatewayUrl(gw) {
            gatewayUrl = WatchConfig.normalizedGatewayBase(gw)
        }
        if let lang = UserDefaults.standard.string(forKey: defaultsLangKey), !lang.isEmpty {
            language = lang
        }
        if let email = UserDefaults.standard.string(forKey: defaultsEmailKey) {
            userEmail = email
        }
        if let nickname = UserDefaults.standard.string(forKey: defaultsNicknameKey) {
            userNickname = nickname
        }
        if let savedAccount = UserDefaults.standard.string(forKey: defaultsSignInAccountKey),
           !savedAccount.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            signInAccount = savedAccount.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if let phoneHint = UserDefaults.standard.string(forKey: defaultsPhoneAccountHintKey),
                  !phoneHint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            signInAccount = phoneHint.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if !userEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            signInAccount = userEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    private func saveKeychainValue(_ value: String, account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        guard !value.isEmpty, let data = value.data(using: .utf8) else { return }
        var insert = query
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(insert as CFDictionary, nil)
    }

    private func readKeychainValue(account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    // MARK: - WCSessionDelegate

    nonisolated func session(
        _ session: WCSession,
        activationDidCompleteWith activationState: WCSessionActivationState,
        error: Error?
    ) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.isPhoneReachable = session.isReachable
            let cachedCtx = session.receivedApplicationContext
            if !cachedCtx.isEmpty {
                self.applyPreferencesPayload(cachedCtx)
            }
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.isPhoneReachable = session.isReachable
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor [weak self] in
            self?.applyPreferencesPayload(applicationContext)
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor [weak self] in
            self?.applyPreferencesPayload(message)
        }
    }
}
