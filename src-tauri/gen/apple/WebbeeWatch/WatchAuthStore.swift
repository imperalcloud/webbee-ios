import Combine
import Foundation
import Security
import WatchConnectivity

/// Syncs and persists Imperal auth credentials on Apple Watch via WatchConnectivity + watchOS Keychain.
/// Supports autonomous JWT refresh via `/v1/auth/refresh` using the synced `refresh_token`.
@MainActor
final class WatchAuthStore: NSObject, ObservableObject, WCSessionDelegate {
    @Published var accessToken: String = ""
    @Published var refreshToken: String = ""
    @Published var gatewayUrl: String = "https://auth.imperal.io"
    @Published var language: String = Locale.preferredLanguages.first?.lowercased().hasPrefix("ru") == true ? "ru" : "en"
    @Published var userEmail: String = ""
    @Published var isPhoneReachable: Bool = false
    @Published var isSyncing: Bool = false
    @Published var lastSyncError: String? = nil

    var isAuthenticated: Bool {
        !accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || !refreshToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var isRu: Bool {
        language.lowercased().hasPrefix("ru")
    }

    private let keychainService = "io.imperal.webbee.watch"
    private let tokenAccount = "access_token"
    private let refreshTokenAccount = "refresh_token"
    private let defaultsGatewayKey = "webbee_watch_gateway_url"
    private let defaultsLangKey = "webbee_watch_language"
    private let defaultsEmailKey = "webbee_watch_email"
    private var inFlightRefresh: Task<String?, Never>?

    override init() {
        super.init()
        loadPersistedState()
        activateSession()
    }

    func activateSession() {
        guard WCSession.isSupported() else { return }
        let session = WCSession.default
        session.delegate = self
        session.activate()
    }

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
                ? "Открой Webbee Mobile на iPhone рядом"
                : "Open Webbee Mobile on your nearby iPhone"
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
                        ? "Сначала войди в аккаунт на iPhone"
                        : "Sign in on Webbee Mobile iPhone first"
                }
            }
        } errorHandler: { [weak self] err in
            Task { @MainActor in
                self?.isSyncing = false
                self?.lastSyncError = err.localizedDescription
            }
        }
    }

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
            self.requestSyncFromPhone()
            return self.accessToken.isEmpty ? nil : self.accessToken
        }

        inFlightRefresh = task
        let result = await task.value
        inFlightRefresh = nil
        return result
    }

    private func applyPayload(_ payload: [String: Any]) {
        if let token = payload["access_token"] as? String {
            let trimmed = token.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed != accessToken {
                accessToken = trimmed
                saveKeychainValue(trimmed, account: tokenAccount)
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
        if let email = payload["email"] as? String {
            userEmail = email
            UserDefaults.standard.set(email, forKey: defaultsEmailKey)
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
            if session.isReachable && !self.isAuthenticated {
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
