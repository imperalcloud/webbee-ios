import Combine
import Foundation
import Security
import WatchConnectivity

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

    /// Returns true if the JWT `exp` claim is missing or expires within `leewaySeconds`.
    func isAccessTokenExpiredOrExpiring(leewaySeconds: TimeInterval = 45) -> Bool {
        let tok = accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !tok.isEmpty else { return true }
        let parts = tok.split(separator: ".")
        guard parts.count == 3 else { return false }
        var b64 = String(parts[1])
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        while b64.count % 4 != 0 { b64.append("=") }
        guard let data = Data(base64Encoded: b64),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let exp = (json["exp"] as? Double) ?? (json["exp"] as? Int).map(Double.init) else {
            return false
        }
        return Date().timeIntervalSince1970 + leewaySeconds >= exp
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
                    req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    req.setValue("application/json", forHTTPHeaderField: "Accept")
                    req.setValue(WatchGatewayClient.canonicalSurface, forHTTPHeaderField: "X-Imperal-Surface")
                    req.httpBody = try? JSONSerialization.data(withJSONObject: ["refresh_token": rt])
                    if let (data, resp) = try? await URLSession.shared.data(for: req),
                       let http = resp as? HTTPURLResponse,
                       (200...299).contains(http.statusCode),
                       let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                       let newAccess = (json["access_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !newAccess.isEmpty {
                        self.accessToken = newAccess
                        self.saveKeychainValue(newAccess, account: self.tokenAccount)
                        if let newRefresh = (json["refresh_token"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                           !newRefresh.isEmpty {
                            self.refreshToken = newRefresh
                            self.saveKeychainValue(newRefresh, account: self.refreshTokenAccount)
                        }
                        self.lastSyncError = nil
                        return newAccess
                    }
                }
            }
            // Fallback: pull latest credentials from paired iPhone if reachable
            if WCSession.isSupported(), WCSession.default.isReachable {
                self.requestSyncFromPhone()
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
            // Do not overwrite standalone Watch sign-in with an empty iPhone payload
            if !trimmed.isEmpty && trimmed != accessToken {
                accessToken = trimmed
                saveKeychainValue(trimmed, account: tokenAccount)
                cancelStandaloneDeviceSignIn()
            }
        }
        if let rtoken = payload["refresh_token"] as? String {
            let trimmed = rtoken.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty && trimmed != refreshToken {
                refreshToken = trimmed
                saveKeychainValue(trimmed, account: refreshTokenAccount)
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
