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

/// Manages Imperal authentication on Apple Watch from two sources:
/// 1. Standalone RFC 8628 device-code + PKCE S256 sign-in directly on Watch (no iPhone required).
/// 2. Automatic / on-demand WatchConnectivity credential sync from paired iPhone.
/// Supports autonomous JWT refresh via `/v1/auth/refresh` persisted in watchOS Keychain.
@MainActor
final class WatchAuthStore: NSObject, ObservableObject, WCSessionDelegate {
    @Published var accessToken: String = ""
    @Published var refreshToken: String = ""
    @Published var gatewayUrl: String = "https://auth.imperal.io"
    @Published var language: String = Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true ? "ru" : "en"
    @Published var userEmail: String = ""
    @Published var userNickname: String = ""
    @Published var isPhoneReachable: Bool = false
    @Published var isSyncing: Bool = false
    @Published var lastSyncError: String? = nil
    @Published var deviceAuthState: WatchDeviceAuthState = .idle

    var isAuthenticated: Bool {
        !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var isRu: Bool {
        language.lowercased().hasPrefix("ru")
    }

    var displayAccountLabel: String {
        let email = userEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        if !email.isEmpty { return email }
        let nick = userNickname.trimmingCharacters(in: .whitespacesAndNewlines)
        if !nick.isEmpty { return nick }
        return isRu ? "Аккаунт Imperal" : "Imperal Account"
    }

    private let keychainService = "io.imperal.webbee.watch"
    private let tokenAccount = "access_token"
    private let refreshTokenAccount = "refresh_token"
    private let defaultsGatewayKey = "webbee_watch_gateway_url"
    private let defaultsLangKey = "webbee_watch_language"
    private let defaultsEmailKey = "webbee_watch_email"
    private let defaultsNicknameKey = "webbee_watch_nickname"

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

    // MARK: - Standalone RFC 8628 Device-Code Sign-In

    func startStandaloneDeviceSignIn() {
        cancelStandaloneDeviceSignIn()
        lastSyncError = nil
        deviceAuthState = .requesting

        let gw = gatewayUrl
        deviceFlowTask = Task { [weak self] in
            guard let self else { return }
            do {
                let challenge = try await self.gateway.startDeviceAuth(gatewayUrl: gw)
                try Task.checkCancellation()

                self.deviceAuthState = .waiting(
                    userCode: challenge.userCode,
                    verificationUri: challenge.verificationUri
                )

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
        if deviceAuthState != .idle {
            deviceAuthState = .idle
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
        }
        if let nick = tokens.nickname?.trimmingCharacters(in: .whitespacesAndNewlines), !nick.isEmpty {
            userNickname = nick
            UserDefaults.standard.set(nick, forKey: defaultsNicknameKey)
        }
        lastSyncError = nil
    }

    func refreshProfileIfNeeded() async {
        guard isAuthenticated else { return }
        guard let token = await ensureFreshAccessToken(force: false), !token.isEmpty else { return }
        let gw = gatewayUrl
        let refreshCb: @Sendable () async -> String? = { [weak self] in
            guard let self else { return nil }
            return await self.ensureFreshAccessToken(force: true)
        }
        if let profile = try? await gateway.fetchMe(token: token, gatewayUrl: gw, onRefreshToken: refreshCb) {
            if !profile.email.isEmpty {
                userEmail = profile.email
                UserDefaults.standard.set(profile.email, forKey: defaultsEmailKey)
            }
            if let nick = profile.nickname, !nick.isEmpty {
                userNickname = nick
                UserDefaults.standard.set(nick, forKey: defaultsNicknameKey)
            }
        }
    }

    func signOut() {
        cancelStandaloneDeviceSignIn()
        inFlightRefresh?.cancel()
        inFlightRefresh = nil
        accessToken = ""
        refreshToken = ""
        userEmail = ""
        userNickname = ""
        lastSyncError = nil
        deviceAuthState = .idle
        saveKeychainValue("", account: tokenAccount)
        saveKeychainValue("", account: refreshTokenAccount)
        UserDefaults.standard.removeObject(forKey: defaultsEmailKey)
        UserDefaults.standard.removeObject(forKey: defaultsNicknameKey)
    }

    // MARK: - Paired iPhone WatchConnectivity Sync

    func requestSyncFromPhone() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        if session.activationState != .activated {
            session.activate()
        }

        let cachedCtx = session.receivedApplicationContext
        if !cachedCtx.isEmpty {
            applyPayload(cachedCtx)
        }

        guard session.isReachable else {
            lastSyncError = isRu
                ? "iPhone не рядом — можно войти по коду прямо с часов"
                : "iPhone not nearby — you can sign in with a code right on Watch"
            return
        }

        isSyncing = true
        lastSyncError = nil
        session.sendMessage(["action": "syncAuth"]) { [weak self] reply in
            Task { @MainActor in
                self?.isSyncing = false
                self?.applyPayload(reply)
                if self?.isAuthenticated == false {
                    self?.lastSyncError = self?.isRu == true
                        ? "Сначала войди на iPhone или используй код на часах"
                        : "Sign in on iPhone first, or use Watch code login"
                }
            }
        } errorHandler: { [weak self] err in
            Task { @MainActor in
                self?.isSyncing = false
                self?.lastSyncError = err.localizedDescription
            }
        }
    }

    // MARK: - Autonomous JWT Expiry Check & Refresh

    /// Extracts UNIX `exp` claim from a JWT without verifying signature.
    static func jwtExp(from token: String) -> TimeInterval? {
        jwtClaimDouble(from: token, key: "exp")
    }

    /// Extracts UNIX `iat` claim from a JWT without verifying signature.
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

    /// Returns true if `incoming` is demonstrably newer (or current is empty/expired).
    private func isIncomingTokenFresher(_ incoming: String, than current: String) -> Bool {
        let inc = incoming.trimmingCharacters(in: .whitespacesAndNewlines)
        let cur = current.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !inc.isEmpty else { return false }
        if cur.isEmpty { return true }
        if inc == cur { return false }

        let now = Date().timeIntervalSince1970
        let incExp = Self.jwtExp(from: inc)
        let curExp = Self.jwtExp(from: cur)

        if let ie = incExp, let ce = curExp {
            if ie > ce { return true }
            if ie < ce { return false }
        } else if let ie = incExp, ie > now {
            return true
        } else if let ce = curExp, ce <= now {
            return true
        }

        if let ii = Self.jwtIat(from: inc), let ci = Self.jwtIat(from: cur) {
            return ii > ci
        }
        return true
    }

    /// Returns true if the JWT `exp` claim is missing or expires within `leewaySeconds`.
    func isAccessTokenExpiredOrExpiring(leewaySeconds: TimeInterval = 90) -> Bool {
        let tok = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tok.isEmpty else { return true }
        guard let exp = Self.jwtExp(from: tok) else { return false }
        return Date().timeIntervalSince1970 + leewaySeconds >= exp
    }

    /// Awaits a live auth sync reply from paired iPhone (used as fallback when Watch's RT was rotated by iPhone).
    private func awaitSyncFromPhone(timeoutSeconds: TimeInterval = 5.0) async -> Bool {
        guard WCSession.isSupported() else { return false }
        let session = WCSession.default
        if session.activationState != .activated {
            session.activate()
        }
        let cachedCtx = session.receivedApplicationContext
        if !cachedCtx.isEmpty {
            applyPayload(cachedCtx)
            if !accessToken.isEmpty && !isAccessTokenExpiredOrExpiring(leewaySeconds: 30) {
                return true
            }
        }
        guard session.isReachable else { return false }

        return await withCheckedContinuation { continuation in
            var resumed = false
            let finish: @MainActor (Bool) -> Void = { ok in
                guard !resumed else { return }
                resumed = true
                continuation.resume(returning: ok)
            }

            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(timeoutSeconds * 1_000_000_000))
                finish(false)
            }

            session.sendMessage(["action": "syncAuth", "forceRefresh": true]) { [weak self] reply in
                Task { @MainActor in
                    self?.applyPayload(reply)
                    let ok = (self?.accessToken.isEmpty == false)
                        && (self?.isAccessTokenExpiredOrExpiring(leewaySeconds: 30) == false)
                    finish(ok)
                }
            } errorHandler: { _ in
                Task { @MainActor in
                    finish(false)
                }
            }
        }
    }

    /// Pushes freshly rotated Watch tokens back to iPhone so shared sessions never desync on single-use RT rotation.
    private func pushRefreshedTokensToPhone(access: String, refresh: String) {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        guard session.activationState == .activated else { return }
        var payload: [String: Any] = [
            "action": "pushRefreshedAuth",
            "access_token": access,
            "gateway_url": gatewayUrl,
            "synced_at": Date().timeIntervalSince1970,
        ]
        if !refresh.isEmpty {
            payload["refresh_token"] = refresh
        }
        try? session.updateApplicationContext(payload)
        if session.isReachable {
            session.sendMessage(payload, replyHandler: nil, errorHandler: nil)
        }
    }

    /// Ensures a fresh access token, refreshing via `/v1/auth/refresh` when expired or forced.
    func ensureFreshAccessToken(force: Bool = false) async -> String? {
        if !force && !accessToken.isEmpty && !isAccessTokenExpiredOrExpiring() {
            return accessToken
        }
        if let existing = inFlightRefresh {
            return await existing.value
        }

        let task = Task<String?, Never> { [weak self] in
            guard let self else { return nil }
            let rt = self.refreshToken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !rt.isEmpty {
                let base = self.gatewayUrl.trimmingCharacters(in: .whitespacesAndNewlines)
                let cleanBase = (base.isEmpty ? "https://auth.imperal.io" : base)
                    .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                if let url = URL(string: "\(cleanBase)/v1/auth/refresh") {
                    var req = URLRequest(url: url)
                    req.httpMethod = "POST"
                    req.timeoutInterval = 15
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    req.setValue("application/json", forHTTPHeaderField: "Accept")
                    WatchGatewayClient.applyDeviceIdentityHeaders(&req)
                    var refreshBody: [String: Any] = [
                        "refresh_token": rt,
                        "surface": WatchGatewayClient.canonicalSurface,
                    ]
                    for (k, v) in WatchGatewayClient.currentDeviceIdentity().bodyFields {
                        refreshBody[k] = v
                    }
                    req.httpBody = try? JSONSerialization.data(withJSONObject: refreshBody)
                    if let (data, resp) = try? await URLSession.shared.data(for: req),
                       let http = resp as? HTTPURLResponse,
                       (200...299).contains(http.statusCode),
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
                        self.pushRefreshedTokensToPhone(
                            access: newAccess,
                            refresh: rotatedRefresh.isEmpty ? self.refreshToken : rotatedRefresh
                        )
                        return newAccess
                    }
                }
            }

            // Fallback: await fresh credentials from paired iPhone (handles case where iPhone rotated RT first)
            if await self.awaitSyncFromPhone() {
                return self.accessToken
            }
            return self.accessToken.isEmpty ? nil : self.accessToken
        }

        inFlightRefresh = task
        let result = await task.value
        inFlightRefresh = nil
        return result
    }

    // MARK: - Persistence

    private func applyPayload(_ payload: [String: Any]) {
        if let token = payload["access_token"] as? String {
            let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
            // Only adopt an incoming token if it is fresher than Watch's current token
            // (prevents stale WatchConnectivity context from overwriting a newly refreshed Watch JWT).
            if !trimmed.isEmpty && isIncomingTokenFresher(trimmed, than: accessToken) {
                accessToken = trimmed
                saveKeychainValue(trimmed, account: tokenAccount)
                cancelStandaloneDeviceSignIn()
                if let rtoken = payload["refresh_token"] as? String {
                    let cleanRt = rtoken.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !cleanRt.isEmpty && cleanRt != refreshToken {
                        refreshToken = cleanRt
                        saveKeychainValue(cleanRt, account: refreshTokenAccount)
                    }
                }
            } else if refreshToken.isEmpty, let rtoken = payload["refresh_token"] as? String {
                let cleanRt = rtoken.trimmingCharacters(in: .whitespacesAndNewlines)
                if !cleanRt.isEmpty {
                    refreshToken = cleanRt
                    saveKeychainValue(cleanRt, account: refreshTokenAccount)
                }
            }
        } else if refreshToken.isEmpty, let rtoken = payload["refresh_token"] as? String {
            let cleanRt = rtoken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleanRt.isEmpty {
                refreshToken = cleanRt
                saveKeychainValue(cleanRt, account: refreshTokenAccount)
            }
        }
        if let gw = payload["gateway_url"] as? String {
            let trimmed = gw.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                gatewayUrl = trimmed
                UserDefaults.standard.set(trimmed, forKey: defaultsGatewayKey)
            }
        }
        if let lang = payload["language"] as? String {
            let trimmed = lang.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if trimmed == "ru" || trimmed == "en" {
                language = trimmed
                UserDefaults.standard.set(trimmed, forKey: defaultsLangKey)
            }
        }
        if let email = payload["email"] as? String, !email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            userEmail = email
            UserDefaults.standard.set(email, forKey: defaultsEmailKey)
        }
        if let nickname = payload["nickname"] as? String, !nickname.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            userNickname = nickname
            UserDefaults.standard.set(nickname, forKey: defaultsNicknameKey)
        }
        if isAuthenticated {
            lastSyncError = nil
        }
    }

    private func loadPersistedState() {
        accessToken = readKeychainValue(account: tokenAccount) ?? ""
        refreshToken = readKeychainValue(account: refreshTokenAccount) ?? ""
        if let gw = UserDefaults.standard.string(forKey: defaultsGatewayKey), !gw.isEmpty {
            gatewayUrl = gw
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
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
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
                self.applyPayload(cachedCtx)
            }
            if !self.isAuthenticated && session.isReachable {
                self.requestSyncFromPhone()
            }
        }
    }

    nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            self.isPhoneReachable = session.isReachable
            if session.isReachable && !self.isAuthenticated && self.deviceAuthState == .idle {
                self.requestSyncFromPhone()
            }
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor [weak self] in
            self?.applyPayload(applicationContext)
        }
    }

    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        Task { @MainActor [weak self] in
            self?.applyPayload(message)
        }
    }
}
