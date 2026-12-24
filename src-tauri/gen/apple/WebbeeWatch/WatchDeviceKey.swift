import CryptoKit
import Foundation
import Security
import WatchKit

/// Persistent device cryptographic identity & Proof-of-Possession (`X-Imperal-Proof`) for Apple Watch.
///
/// Key material is stored strictly in watchOS Keychain with `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`
/// so it never leaves the watch or migrates via iCloud backup.
///
/// Wire contract (`imperal-pop-v1`):
/// - Canonical string (UTF-8, `\n` joined, no trailing newline):
///   `imperal-pop-v1\n{METHOD}\n{PATH}\n{BODY_SHA256_HEX}\n{TS}\n{NONCE}\n{DEVICE_ID}`
/// - Header value: base64url (no `=`) of compact JSON with `v=1`, `alg="ES256"`,
///   `device_id`, `ts`, `nonce`, `p256_pk_b64` (uncompressed 65B SEC1 x963), `sig_p256_b64` (64B raw r||s).
final class WatchDeviceKey {
    static let shared = WatchDeviceKey()

    static let signatureAlgorithm = "ES256"

    private let lock = NSLock()
    private let service = WatchConfig.keychainDeviceKeyService
    private let privateKeyAccount = "p256_signing_key_v1"
    private let deviceIdAccount = "device_id_v1"
    private let legacyDeviceIdDefaultsKey = "webbee_watch_device_id_v1"

    private var cachedKey: P256.Signing.PrivateKey?
    private var cachedDeviceId: String?

    private init() {}

    /// Stable watch-only device identifier persisted in `ThisDeviceOnly` Keychain.
    func deviceId() -> String {
        lock.lock()
        defer { lock.unlock() }
        if let existing = cachedDeviceId, !existing.isEmpty {
            return existing
        }

        if let stored = readKeychainData(account: deviceIdAccount),
           let str = String(data: stored, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !str.isEmpty {
            cachedDeviceId = str
            return str
        }

        // One-time migration from legacy UserDefaults key if present
        let legacy = (UserDefaults.standard.string(forKey: legacyDeviceIdDefaultsKey) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let resolved: String
        if !legacy.isEmpty {
            resolved = legacy
            UserDefaults.standard.removeObject(forKey: legacyDeviceIdDefaultsKey)
        } else {
            let vendorId = WKInterfaceDevice.current().identifierForVendor?.uuidString ?? UUID().uuidString
            resolved = "dev_watch_\(vendorId.lowercased())"
        }

        if let data = resolved.data(using: .utf8) {
            saveKeychainData(data, account: deviceIdAccount)
        }
        cachedDeviceId = resolved
        return resolved
    }

    /// Base64url-encoded uncompressed 65-byte SEC1 P-256 public key for device registration.
    func publicKeyB64Url() -> String? {
        guard let key = loadOrCreateSigningKey() else { return nil }
        return Self.base64UrlEncode(key.publicKey.x963Representation)
    }

    /// Builds canonical `X-Imperal-Proof` header value for an HTTP request.
    func buildPopProofHeader(method: String, path: String, body: Data?) -> String? {
        guard let key = loadOrCreateSigningKey() else { return nil }
        let devId = deviceId()
        let cleanMethod = method.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        let cleanPath = Self.normalizePath(path)
        let bodyDigest = SHA256.hash(data: body ?? Data())
        let bodySha256Hex = bodyDigest.map { String(format: "%02x", $0) }.joined()
        let ts = Int64(Date().timeIntervalSince1970)
        let nonce = Self.randomNonce()

        let signingInput = [
            WatchConfig.popProtocol,
            cleanMethod,
            cleanPath,
            bodySha256Hex,
            String(ts),
            nonce,
            devId,
        ].joined(separator: "\n")

        guard let sig = try? key.signature(for: Data(signingInput.utf8)) else {
            return nil
        }

        let payload: [String: Any] = [
            "v": 1,
            "alg": Self.signatureAlgorithm,
            "device_id": devId,
            "ts": ts,
            "nonce": nonce,
            "p256_pk_b64": Self.base64UrlEncode(key.publicKey.x963Representation),
            "sig_p256_b64": Self.base64UrlEncode(sig.rawRepresentation),
        ]

        guard let jsonData = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return nil
        }
        return Self.base64UrlEncode(jsonData)
    }

    /// Attaches `X-Imperal-Proof` to `request` if signing succeeds.
    func attachPopHeader(to request: inout URLRequest) {
        let method = request.httpMethod ?? "GET"
        let path = request.url?.path ?? "/"
        if let proof = buildPopProofHeader(method: method, path: path, body: request.httpBody) {
            request.setValue(proof, forHTTPHeaderField: WatchConfig.popHeaderName)
        }
    }

    // MARK: - Private Keychain Management

    private func loadOrCreateSigningKey() -> P256.Signing.PrivateKey? {
        lock.lock()
        defer { lock.unlock() }
        if let existing = cachedKey {
            return existing
        }

        if let raw = readKeychainData(account: privateKeyAccount),
           let key = try? P256.Signing.PrivateKey(rawRepresentation: raw) {
            cachedKey = key
            return key
        }

        let created = P256.Signing.PrivateKey()
        saveKeychainData(created.rawRepresentation, account: privateKeyAccount)
        cachedKey = created
        return created
    }

    private func saveKeychainData(_ data: Data, account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(query as CFDictionary)
        var insert = query
        insert[kSecValueData as String] = data
        insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(insert as CFDictionary, nil)
    }

    private func readKeychainData(account: String) -> Data? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let data = item as? Data else { return nil }
        return data
    }

    private static func normalizePath(_ raw: String) -> String {
        let withoutQuery = raw.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? raw
        let trimmed = withoutQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return "/" }
        return trimmed.hasPrefix("/") ? trimmed : "/\(trimmed)"
    }

    private static func randomNonce() -> String {
        var bytes = [UInt8](repeating: 0, count: 18)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        if status == errSecSuccess {
            return base64UrlEncode(Data(bytes))
        }
        return UUID().uuidString.replacingOccurrences(of: "-", with: "")
    }

    static func base64UrlEncode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
