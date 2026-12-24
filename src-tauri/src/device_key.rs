//! Post-Quantum Hybrid Device Identity & Proof-of-Possession (`imperal-pq-auth-v1`)
//!
//! Pure-Rust implementation compatible with `aarch64-apple-ios` (iOS 15.0+) without requiring iOS 26 APIs:
//! - Master 32-byte seed persisted in iOS Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`)
//!   via Swift FFI on iOS (and OS Keychain / app sandbox on host/tests).
//! - Hybrid signing (`ES256+ML-DSA-65`): ECDSA P-256 (SHA-256) + NIST FIPS 204 ML-DSA-65.
//! - Hybrid KEM (`X25519-MLKEM768`): X25519 + NIST FIPS 203 ML-KEM-768 combined via HKDF-SHA256
//!   with canonical salt `"imperal-pq-v1"`.
//! - Proof-of-Possession (`X-Imperal-Proof`) header builder for authenticated & refresh requests.

use base64::Engine as _;
use fips203::ml_kem_768;
use fips203::traits::{Decaps, Encaps, KeyGen as KemKeyGen, SerDes as KemSerDes};
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen as DsaKeyGen, SerDes as DsaSerDes, Signer as DsaSigner, Verifier as DsaVerifier};
use hkdf::Hkdf;
use p256::ecdsa::signature::{Signer as EcdsaSigner, Verifier as EcdsaVerifier};
use p256::ecdsa::{Signature as P256Signature, SigningKey as P256SigningKey, VerifyingKey as P256VerifyingKey};
use p256::pkcs8::{DecodePublicKey, EncodePublicKey};
use rand_core::{OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::{Mutex, OnceLock};
use zeroize::Zeroizing;

use crate::config::{POP_PROTOCOL, PQ_AUTH_PROTOCOL, PQ_AUTH_SALT};

const KEYCHAIN_PQ_SERVICE: &str = "io.imperal.webbee.pq_identity";
const KEYCHAIN_PQ_SEED_ACCOUNT: &str = "pq_device_seed_v1";
const KEYCHAIN_DEVICE_ID_SERVICE: &str = "io.imperal.webbee.device_identity";
const KEYCHAIN_DEVICE_ID_ACCOUNT: &str = "device_id";

pub const HYBRID_SIG_ALG: &str = "ES256+ML-DSA-65";
pub const CLASSIC_SIG_ALG: &str = "ES256";
pub const HYBRID_KEM_ALG: &str = "X25519-MLKEM768";
pub const CLASSIC_KEM_ALG: &str = "X25519";

pub const HYBRID_KEM_HKDF_INFO: &[u8] = b"X25519-MLKEM768";
pub const CLASSIC_KEM_HKDF_INFO: &[u8] = b"X25519";

static CACHED_SEED: OnceLock<Mutex<Option<Zeroizing<[u8; 32]>>>> = OnceLock::new();
static CACHED_DEVICE_ID: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn b64_url_decode(s: &str) -> Result<Vec<u8>, String> {
    let trimmed = s.trim();
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(trimmed)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE.decode(trimmed))
        .or_else(|_| base64::engine::general_purpose::STANDARD.decode(trimmed))
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(trimmed))
        .map_err(|e| format!("Invalid base64: {}", e))
}

fn b64_std(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn b64_std_decode(s: &str) -> Result<Vec<u8>, String> {
    b64_url_decode(s)
}

fn b64_url(bytes: &[u8]) -> String {
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

fn hkdf_derive_32(seed: &[u8; 32], info: &[u8]) -> Result<Zeroizing<[u8; 32]>, String> {
    let hk = Hkdf::<Sha256>::new(Some(PQ_AUTH_SALT), seed);
    let mut okm = Zeroizing::new([0u8; 32]);
    hk.expand(info, okm.as_mut())
        .map_err(|_| "HKDF-SHA256 expand failed".to_string())?;
    Ok(okm)
}

fn derive_p256_signing_key(seed: &[u8; 32]) -> Result<P256SigningKey, String> {
    // Domain-separated HKDF with retry counter in the negligible case scalar == 0 or >= n.
    for counter in 0u8..16 {
        let info = if counter == 0 {
            b"imperal-pq-v1/p256-signing".to_vec()
        } else {
            format!("imperal-pq-v1/p256-signing/{}", counter).into_bytes()
        };
        let bytes = hkdf_derive_32(seed, &info)?;
        if let Ok(sk) = P256SigningKey::from_bytes((&*bytes).into()) {
            return Ok(sk);
        }
    }
    Err("Failed to derive P-256 signing key from seed".to_string())
}

fn derive_mldsa65_keypair(seed: &[u8; 32]) -> Result<(ml_dsa_65::PublicKey, ml_dsa_65::PrivateKey), String> {
    let xi = hkdf_derive_32(seed, b"imperal-pq-v1/mldsa65-signing")?;
    Ok(ml_dsa_65::KG::keygen_from_seed(&*xi))
}

fn derive_x25519_keypair(seed: &[u8; 32]) -> Result<(x25519_dalek::PublicKey, x25519_dalek::StaticSecret), String> {
    let sk_bytes = hkdf_derive_32(seed, b"imperal-pq-v1/x25519-kem")?;
    let secret = x25519_dalek::StaticSecret::from(*sk_bytes);
    let public = x25519_dalek::PublicKey::from(&secret);
    Ok((public, secret))
}

fn derive_mlkem768_keypair(seed: &[u8; 32]) -> Result<(ml_kem_768::EncapsKey, ml_kem_768::DecapsKey), String> {
    let d = hkdf_derive_32(seed, b"imperal-pq-v1/mlkem768-d")?;
    let z = hkdf_derive_32(seed, b"imperal-pq-v1/mlkem768-z")?;
    Ok(ml_kem_768::KG::keygen_from_seed(*d, *z))
}

/// Public bundle for hybrid PQ device registration (`imperal-pq-auth-v1`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HybridDevicePublicBundle {
    pub protocol: String,
    pub alg: String,
    pub kem_alg: String,
    pub device_id: String,
    pub p256_pk_b64: String,
    pub mldsa65_pk_b64: String,
    pub x25519_pk_b64: String,
    pub mlkem768_pk_b64: String,
}

/// Hybrid dual signature (`P256-MLDSA65`): BOTH signatures must verify.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HybridSignature {
    pub alg: String,
    pub sig_p256_b64: String,
    pub sig_mldsa65_b64: String,
}

/// Output of `X25519-MLKEM768` (or `X25519`) key encapsulation, matching the `pq_kem` wire object
/// sent inside `POST /v1/auth/refresh`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HybridKemEncapsulation {
    pub alg: String,
    pub kid: String,
    pub ct_x25519_b64: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ct_mlkem768_b64: Option<String>,
    #[serde(skip_serializing)]
    pub shared_secret: [u8; 32],
}

/// Proof-of-Possession JSON payload encoded as base64url (no padding) in `X-Imperal-Proof`.
/// Matches locked 1:1 gateway wire contract (`imperal-pop-v1`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PopProofHeader {
    pub v: u32,
    pub alg: String,
    pub device_id: String,
    pub ts: u64,
    pub nonce: String,
    pub p256_pk_b64: String,
    pub mldsa65_pk_b64: String,
    pub sig_p256_b64: String,
    pub sig_mldsa65_b64: String,
}

/// Loads or creates the 32-byte PQ master seed from platform secure storage.
/// On iOS: Apple Keychain (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) via Swift FFI.
/// On macOS/desktop host: OS Keychain via `keyring` crate, falling back to an in-memory/sandbox seed in tests.
pub fn get_or_create_master_seed() -> Result<Zeroizing<[u8; 32]>, String> {
    let cache = CACHED_SEED.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(ref seed) = *guard {
            return Ok(seed.clone());
        }
    }

    #[cfg(target_os = "ios")]
    let loaded = {
        if let Some(b64) = crate::mobile_bridge::ios_keychain_get_or_create_secret(
            KEYCHAIN_PQ_SERVICE,
            KEYCHAIN_PQ_SEED_ACCOUNT,
            32,
        ) {
            let bytes = b64_std_decode(&b64)?;
            if bytes.len() == 32 {
                let mut arr = Zeroizing::new([0u8; 32]);
                arr.copy_from_slice(&bytes);
                Some(arr)
            } else {
                None
            }
        } else {
            None
        }
    };

    #[cfg(not(target_os = "ios"))]
    let loaded = {
        #[cfg(not(test))]
        {
            load_or_create_host_keychain_seed()
        }
        #[cfg(test)]
        {
            let mut arr = Zeroizing::new([0u8; 32]);
            OsRng.fill_bytes(arr.as_mut());
            Some(arr)
        }
    };

    let seed = match loaded {
        Some(s) => s,
        None => {
            let mut arr = Zeroizing::new([0u8; 32]);
            OsRng.fill_bytes(arr.as_mut());
            arr
        }
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(seed.clone());
    }
    Ok(seed)
}

#[cfg(all(not(any(target_os = "ios", target_os = "android")), not(test)))]
fn load_or_create_host_keychain_seed() -> Option<Zeroizing<[u8; 32]>> {
    let entry = keyring::Entry::new(KEYCHAIN_PQ_SERVICE, KEYCHAIN_PQ_SEED_ACCOUNT).ok()?;
    if let Ok(existing) = entry.get_password() {
        if let Ok(bytes) = b64_std_decode(&existing) {
            if bytes.len() == 32 {
                let mut arr = Zeroizing::new([0u8; 32]);
                arr.copy_from_slice(&bytes);
                return Some(arr);
            }
        }
    }
    let mut arr = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(arr.as_mut());
    let _ = entry.set_password(&b64_std(&*arr));
    Some(arr)
}

/// Loads or creates the persistent `device_id` for this iPhone / host runtime.
pub fn get_or_create_device_id() -> String {
    let cache = CACHED_DEVICE_ID.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(ref id) = *guard {
            if !id.trim().is_empty() {
                return id.clone();
            }
        }
    }

    #[cfg(target_os = "ios")]
    let resolved: Option<String> = {
        crate::mobile_bridge::ios_get_device_key_info()
            .ok()
            .and_then(|v| {
                v.get("device_id")
                    .and_then(|d| d.as_str())
                    .map(str::trim)
                    .map(String::from)
            })
            .filter(|s| !s.is_empty())
            .or_else(|| {
                // Cold-restart fallback: persist a stable device_id in ThisDeviceOnly Keychain
                // without requiring Face ID / Touch ID (Mode A anti-strip persistence).
                crate::mobile_bridge::ios_keychain_get_or_create_secret(
                    KEYCHAIN_DEVICE_ID_SERVICE,
                    KEYCHAIN_DEVICE_ID_ACCOUNT,
                    16,
                )
                .and_then(|b64| b64_std_decode(&b64).ok())
                .map(|bytes| {
                    let mut hex = String::with_capacity(bytes.len() * 2);
                    for b in bytes {
                        hex.push_str(&format!("{:02x}", b));
                    }
                    format!("ios_{}", hex)
                })
            })
    };

    #[cfg(not(target_os = "ios"))]
    let resolved: Option<String> = {
        #[cfg(not(test))]
        {
            keyring::Entry::new(KEYCHAIN_DEVICE_ID_SERVICE, KEYCHAIN_DEVICE_ID_ACCOUNT)
                .ok()
                .and_then(|entry| {
                    if let Ok(existing) = entry.get_password() {
                        let clean = existing.trim().to_string();
                        if !clean.is_empty() {
                            return Some(clean);
                        }
                    }
                    let created = format!("ios_{}", uuid::Uuid::new_v4().simple());
                    let _ = entry.set_password(&created);
                    Some(created)
                })
        }
        #[cfg(test)]
        {
            Some(format!("ios_test_{}", uuid::Uuid::new_v4().simple()))
        }
    };

    let device_id = resolved.unwrap_or_else(|| format!("ios_{}", uuid::Uuid::new_v4().simple()));
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(device_id.clone());
    }
    device_id
}

/// Derives the complete hybrid PQ public key bundle from a given 32-byte seed and device_id.
pub fn public_bundle_from_seed(seed: &[u8; 32], device_id: &str) -> Result<HybridDevicePublicBundle, String> {
    let p256_sk = derive_p256_signing_key(seed)?;
    let p256_vk = P256VerifyingKey::from(&p256_sk);
    let p256_der = p256_vk
        .to_public_key_der()
        .map_err(|e| format!("Failed encoding P-256 public key: {}", e))?;

    let (mldsa_pk, _) = derive_mldsa65_keypair(seed)?;
    let (x25519_pk, _) = derive_x25519_keypair(seed)?;
    let (mlkem_ek, _) = derive_mlkem768_keypair(seed)?;

    Ok(HybridDevicePublicBundle {
        protocol: PQ_AUTH_PROTOCOL.to_string(),
        alg: HYBRID_SIG_ALG.to_string(),
        kem_alg: HYBRID_KEM_ALG.to_string(),
        device_id: device_id.to_string(),
        p256_pk_b64: b64_url(p256_der.as_bytes()),
        mldsa65_pk_b64: b64_url(&mldsa_pk.into_bytes()),
        x25519_pk_b64: b64_url(x25519_pk.as_bytes()),
        mlkem768_pk_b64: b64_url(&mlkem_ek.into_bytes()),
    })
}

/// Returns this device's hybrid PQ public bundle (`P256-MLDSA65` + `X25519-MLKEM768`).
pub fn current_public_bundle() -> Result<HybridDevicePublicBundle, String> {
    let seed = get_or_create_master_seed()?;
    let device_id = get_or_create_device_id();
    public_bundle_from_seed(&seed, &device_id)
}

/// Signs `message` with BOTH ECDSA P-256 (SHA-256) and pure FIPS 204 ML-DSA-65 (empty context).
pub fn sign_hybrid_with_seed(seed: &[u8; 32], message: &[u8]) -> Result<HybridSignature, String> {
    let p256_sk = derive_p256_signing_key(seed)?;
    let p256_sig: P256Signature = p256_sk.sign(message);
    let p256_der = p256_sig.to_der();

    let (_, mldsa_sk) = derive_mldsa65_keypair(seed)?;
    let mldsa_sig = mldsa_sk
        .try_sign(message, &[])
        .map_err(|e| format!("ML-DSA-65 signing failed: {}", e))?;

    Ok(HybridSignature {
        alg: HYBRID_SIG_ALG.to_string(),
        sig_p256_b64: b64_url(p256_der.as_bytes()),
        sig_mldsa65_b64: b64_url(&mldsa_sig),
    })
}

/// Signs `message` using this device's persistent hybrid PQ key.
pub fn sign_hybrid(message: &[u8]) -> Result<HybridSignature, String> {
    let seed = get_or_create_master_seed()?;
    sign_hybrid_with_seed(&seed, message)
}

/// Verifies a `P256-MLDSA65` hybrid signature against `bundle`.
/// Returns `Ok(true)` ONLY if BOTH P-256 and ML-DSA-65 signatures verify.
pub fn verify_hybrid(
    bundle: &HybridDevicePublicBundle,
    message: &[u8],
    sig: &HybridSignature,
) -> Result<bool, String> {
    if sig.alg != HYBRID_SIG_ALG {
        return Ok(false);
    }

    // 1. Verify ECDSA P-256
    let p256_pk_der = b64_url_decode(&bundle.p256_pk_b64)?;
    let p256_vk = P256VerifyingKey::from_public_key_der(&p256_pk_der)
        .map_err(|e| format!("Invalid P-256 public key DER: {}", e))?;
    let p256_sig_der = b64_url_decode(&sig.sig_p256_b64)?;
    let p256_sig = P256Signature::from_der(&p256_sig_der)
        .map_err(|e| format!("Invalid P-256 signature DER: {}", e))?;
    if p256_vk.verify(message, &p256_sig).is_err() {
        return Ok(false);
    }

    // 2. Verify pure FIPS 204 ML-DSA-65 (empty context)
    let mldsa_pk_vec = b64_url_decode(&bundle.mldsa65_pk_b64)?;
    let mldsa_pk_arr: [u8; ml_dsa_65::PK_LEN] = mldsa_pk_vec
        .try_into()
        .map_err(|_| "Invalid ML-DSA-65 public key length".to_string())?;
    let mldsa_pk = ml_dsa_65::PublicKey::try_from_bytes(mldsa_pk_arr)
        .map_err(|e| format!("Invalid ML-DSA-65 public key: {}", e))?;

    let mldsa_sig_vec = b64_url_decode(&sig.sig_mldsa65_b64)?;
    let mldsa_sig_arr: [u8; ml_dsa_65::SIG_LEN] = mldsa_sig_vec
        .try_into()
        .map_err(|_| "Invalid ML-DSA-65 signature length".to_string())?;

    Ok(mldsa_pk.verify(message, &mldsa_sig_arr, &[]))
}

/// Combines X25519 (32B) + ML-KEM-768 (32B) shared secrets via HKDF-SHA256
/// using `salt = b"imperal-pq-v1"` (`PQ_AUTH_SALT`) and `info = b"X25519-MLKEM768"`.
fn combine_hybrid_kem_secrets(
    x25519_ss: &[u8; 32],
    mlkem_ss: &[u8; 32],
) -> Result<[u8; 32], String> {
    let mut ikm = Zeroizing::new([0u8; 64]);
    ikm[..32].copy_from_slice(x25519_ss);
    ikm[32..].copy_from_slice(mlkem_ss);
    let hk = Hkdf::<Sha256>::new(Some(PQ_AUTH_SALT), &*ikm);
    let mut out = [0u8; 32];
    hk.expand(HYBRID_KEM_HKDF_INFO, &mut out)
        .map_err(|_| "HKDF-SHA256 hybrid KEM combine failed".to_string())?;
    Ok(out)
}

/// Derives a 32-byte shared secret for classic `"X25519"` KEM via HKDF-SHA256
/// using `salt = b"imperal-pq-v1"` (`PQ_AUTH_SALT`) and `info = b"X25519"`.
fn combine_x25519_kem_secret(x25519_ss: &[u8; 32]) -> Result<[u8; 32], String> {
    let hk = Hkdf::<Sha256>::new(Some(PQ_AUTH_SALT), x25519_ss);
    let mut out = [0u8; 32];
    hk.expand(CLASSIC_KEM_HKDF_INFO, &mut out)
        .map_err(|_| "HKDF-SHA256 X25519 KEM derive failed".to_string())?;
    Ok(out)
}

/// Hybrid `X25519-MLKEM768` encapsulation against a peer's (gateway discovery) public keys.
pub fn encapsulate_hybrid(
    kid: &str,
    peer_x25519_pk_b64: &str,
    peer_mlkem768_pk_b64: &str,
) -> Result<HybridKemEncapsulation, String> {
    let clean_kid = kid.trim();
    if clean_kid.is_empty() {
        return Err("KEM kid must not be empty".to_string());
    }
    let peer_x25519_vec = b64_std_decode(peer_x25519_pk_b64)?;
    let peer_x25519_arr: [u8; 32] = peer_x25519_vec
        .try_into()
        .map_err(|_| "Invalid X25519 public key length".to_string())?;
    let peer_x25519_pk = x25519_dalek::PublicKey::from(peer_x25519_arr);

    let mut eph_bytes = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(eph_bytes.as_mut());
    let eph_sk = x25519_dalek::StaticSecret::from(*eph_bytes);
    let eph_pk = x25519_dalek::PublicKey::from(&eph_sk);
    let x25519_ss = eph_sk.diffie_hellman(&peer_x25519_pk);

    let peer_ek_vec = b64_std_decode(peer_mlkem768_pk_b64)?;
    let peer_ek_arr: [u8; ml_kem_768::EK_LEN] = peer_ek_vec
        .try_into()
        .map_err(|_| "Invalid ML-KEM-768 encapsulation key length".to_string())?;
    let peer_ek = ml_kem_768::EncapsKey::try_from_bytes(peer_ek_arr)
        .map_err(|e| format!("Invalid ML-KEM-768 encapsulation key: {}", e))?;

    let (mlkem_ss, mlkem_ct) = peer_ek
        .try_encaps()
        .map_err(|e| format!("ML-KEM-768 encapsulate failed: {}", e))?;

    let shared_secret =
        combine_hybrid_kem_secrets(x25519_ss.as_bytes(), &mlkem_ss.into_bytes())?;

    Ok(HybridKemEncapsulation {
        alg: HYBRID_KEM_ALG.to_string(),
        kid: clean_kid.to_string(),
        ct_x25519_b64: b64_std(eph_pk.as_bytes()),
        ct_mlkem768_b64: Some(b64_std(&mlkem_ct.into_bytes())),
        shared_secret,
    })
}

/// Classic `"X25519"` KEM encapsulation fallback when a discovery key only exposes X25519.
pub fn encapsulate_x25519(
    kid: &str,
    peer_x25519_pk_b64: &str,
) -> Result<HybridKemEncapsulation, String> {
    let clean_kid = kid.trim();
    if clean_kid.is_empty() {
        return Err("KEM kid must not be empty".to_string());
    }
    let peer_x25519_vec = b64_std_decode(peer_x25519_pk_b64)?;
    let peer_x25519_arr: [u8; 32] = peer_x25519_vec
        .try_into()
        .map_err(|_| "Invalid X25519 public key length".to_string())?;
    let peer_x25519_pk = x25519_dalek::PublicKey::from(peer_x25519_arr);

    let mut eph_bytes = Zeroizing::new([0u8; 32]);
    OsRng.fill_bytes(eph_bytes.as_mut());
    let eph_sk = x25519_dalek::StaticSecret::from(*eph_bytes);
    let eph_pk = x25519_dalek::PublicKey::from(&eph_sk);
    let x25519_ss = eph_sk.diffie_hellman(&peer_x25519_pk);
    let shared_secret = combine_x25519_kem_secret(x25519_ss.as_bytes())?;

    Ok(HybridKemEncapsulation {
        alg: CLASSIC_KEM_ALG.to_string(),
        kid: clean_kid.to_string(),
        ct_x25519_b64: b64_std(eph_pk.as_bytes()),
        ct_mlkem768_b64: None,
        shared_secret,
    })
}

/// Selects the strongest supported KEM key from gateway discovery and encapsulates a fresh `pq_kem` payload.
pub fn encapsulate_for_discovery(
    discovery: &crate::gateway::AuthDiscoveryConfig,
) -> Option<HybridKemEncapsulation> {
    // Prefer hybrid X25519-MLKEM768 key with both public keys present
    if let Some(hybrid_key) = discovery.kem_keys.iter().find(|k| {
        !k.kid.trim().is_empty()
            && !k.x25519_pk_b64.trim().is_empty()
            && !k.mlkem768_pk_b64.trim().is_empty()
            && (k.alg.trim().is_empty() || k.alg.eq_ignore_ascii_case(HYBRID_KEM_ALG))
    }) {
        if let Ok(enc) = encapsulate_hybrid(
            &hybrid_key.kid,
            &hybrid_key.x25519_pk_b64,
            &hybrid_key.mlkem768_pk_b64,
        ) {
            return Some(enc);
        }
    }
    // Fallback to classic X25519 key if no hybrid ML-KEM-768 key is published
    if let Some(classic_key) = discovery.kem_keys.iter().find(|k| {
        !k.kid.trim().is_empty() && !k.x25519_pk_b64.trim().is_empty()
    }) {
        if let Ok(enc) = encapsulate_x25519(&classic_key.kid, &classic_key.x25519_pk_b64) {
            return Some(enc);
        }
    }
    None
}

/// Hybrid `X25519-MLKEM768` decapsulation using a device seed.
pub fn decapsulate_hybrid_with_seed(
    seed: &[u8; 32],
    ct_x25519_b64: &str,
    ct_mlkem768_b64: &str,
) -> Result<[u8; 32], String> {
    let (_, x25519_sk) = derive_x25519_keypair(seed)?;
    let (_, mlkem_dk) = derive_mlkem768_keypair(seed)?;

    let eph_vec = b64_url_decode(ct_x25519_b64)?;
    let eph_arr: [u8; 32] = eph_vec
        .try_into()
        .map_err(|_| "Invalid ephemeral X25519 public key length".to_string())?;
    let eph_pk = x25519_dalek::PublicKey::from(eph_arr);
    let x25519_ss = x25519_sk.diffie_hellman(&eph_pk);

    let ct_vec = b64_url_decode(ct_mlkem768_b64)?;
    let ct_arr: [u8; ml_kem_768::CT_LEN] = ct_vec
        .try_into()
        .map_err(|_| "Invalid ML-KEM-768 ciphertext length".to_string())?;
    let ct = ml_kem_768::CipherText::try_from_bytes(ct_arr)
        .map_err(|e| format!("Invalid ML-KEM-768 ciphertext: {}", e))?;
    let mlkem_ss = mlkem_dk
        .try_decaps(&ct)
        .map_err(|e| format!("ML-KEM-768 decapsulate failed: {}", e))?;

    combine_hybrid_kem_secrets(x25519_ss.as_bytes(), &mlkem_ss.into_bytes())
}

/// Builds the canonical PoP message string covered by `X-Imperal-Proof` (locked wire contract):
/// `imperal-pop-v1\n{METHOD}\n{PATH}\n{BODY_SHA256_HEX}\n{TS}\n{NONCE}\n{DEVICE_ID}`
pub fn pop_signing_message(
    device_id: &str,
    method: &str,
    path: &str,
    body_bytes: &[u8],
    ts: u64,
    nonce: &str,
) -> String {
    let path_without_query = path.split('?').next().unwrap_or(path);
    let body_hash = hex_sha256(body_bytes);
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}",
        POP_PROTOCOL,
        method.to_ascii_uppercase(),
        path_without_query,
        body_hash,
        ts,
        nonce,
        device_id
    )
}

fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

/// Generates a signed `X-Imperal-Proof` header value (base64url-encoded JSON) for an HTTP request.
pub fn build_pop_header(method: &str, path: &str, body_bytes: &[u8]) -> Result<String, String> {
    let seed = get_or_create_master_seed()?;
    let device_id = get_or_create_device_id();
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut nonce_bytes = [0u8; 16];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = b64_url(&nonce_bytes);
    build_pop_header_with_seed(&seed, &device_id, method, path, body_bytes, ts, &nonce)
}

pub fn build_pop_header_with_seed(
    seed: &[u8; 32],
    device_id: &str,
    method: &str,
    path: &str,
    body_bytes: &[u8],
    ts: u64,
    nonce: &str,
) -> Result<String, String> {
    let bundle = public_bundle_from_seed(seed, device_id)?;
    let msg = pop_signing_message(device_id, method, path, body_bytes, ts, nonce);
    let sig = sign_hybrid_with_seed(seed, msg.as_bytes())?;
    let header_obj = PopProofHeader {
        v: 1,
        alg: sig.alg,
        device_id: device_id.to_string(),
        ts,
        nonce: nonce.to_string(),
        p256_pk_b64: bundle.p256_pk_b64,
        mldsa65_pk_b64: bundle.mldsa65_pk_b64,
        sig_p256_b64: sig.sig_p256_b64,
        sig_mldsa65_b64: sig.sig_mldsa65_b64,
    };
    let json = serde_json::to_vec(&header_obj)
        .map_err(|e| format!("Failed serializing PoP header: {}", e))?;
    Ok(b64_url(&json))
}

/// Verifies an `X-Imperal-Proof` header value against a device's public bundle and request parameters.
pub fn verify_pop_header(
    bundle: &HybridDevicePublicBundle,
    header_value: &str,
    method: &str,
    path: &str,
    body_bytes: &[u8],
) -> Result<bool, String> {
    let json_bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(header_value.trim())
        .map_err(|e| format!("Invalid PoP header base64url: {}", e))?;
    let proof: PopProofHeader = serde_json::from_slice(&json_bytes)
        .map_err(|e| format!("Invalid PoP header JSON: {}", e))?;
    if proof.v != 1
        || proof.device_id != bundle.device_id
        || proof.p256_pk_b64 != bundle.p256_pk_b64
        || proof.mldsa65_pk_b64 != bundle.mldsa65_pk_b64
    {
        return Ok(false);
    }
    let msg = pop_signing_message(&proof.device_id, method, path, body_bytes, proof.ts, &proof.nonce);
    let sig = HybridSignature {
        alg: proof.alg,
        sig_p256_b64: proof.sig_p256_b64,
        sig_mldsa65_b64: proof.sig_mldsa65_b64,
    };
    verify_hybrid(bundle, msg.as_bytes(), &sig)
}

#[tauri::command(rename_all = "snake_case")]
pub fn get_pq_device_bundle() -> Result<HybridDevicePublicBundle, String> {
    current_public_bundle()
}

#[tauri::command(rename_all = "snake_case")]
pub async fn sign_pq_device_assertion(
    challenge: String,
    reason: Option<String>,
) -> Result<serde_json::Value, String> {
    let clean_challenge = challenge.trim().to_string();
    if clean_challenge.is_empty() {
        return Err("Challenge must not be empty".to_string());
    }

    // On iOS, require native LAContext biometric/passcode confirmation before signing.
    #[cfg(target_os = "ios")]
    let native_biometric = {
        let res = crate::mobile_bridge::ios_sign_device_assertion(
            clean_challenge.clone(),
            reason.clone(),
        )
        .await?;
        if res.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            return Ok(res);
        }
        Some(res)
    };
    #[cfg(not(target_os = "ios"))]
    let native_biometric: Option<serde_json::Value> = {
        let _ = reason;
        None
    };

    let bundle = current_public_bundle()?;
    let signed_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let payload = format!("{}|{}|{}|{}", PQ_AUTH_PROTOCOL, bundle.device_id, clean_challenge, signed_at);
    let sig = sign_hybrid(payload.as_bytes())?;

    let mut out = serde_json::json!({
        "ok": true,
        "supported": true,
        "protocol": PQ_AUTH_PROTOCOL,
        "alg": HYBRID_SIG_ALG,
        "device_id": bundle.device_id,
        "challenge": clean_challenge,
        "signed_at": signed_at,
        "p256_pk_b64": bundle.p256_pk_b64,
        "mldsa65_pk_b64": bundle.mldsa65_pk_b64,
        "sig_p256_b64": sig.sig_p256_b64,
        "sig_mldsa65_b64": sig.sig_mldsa65_b64,
        "biometric_verified": native_biometric.is_some(),
    });
    if let Some(native) = native_biometric {
        if let Some(method) = native.get("auth_method").and_then(|v| v.as_str()) {
            out["auth_method"] = serde_json::Value::String(method.to_string());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pq_hybrid_keygen_sign_verify_roundtrip() {
        let seed = [0x42u8; 32];
        let bundle = public_bundle_from_seed(&seed, "ios_test_device").expect("bundle");
        assert_eq!(bundle.protocol, "imperal-pq-auth-v1");
        assert_eq!(bundle.alg, "ES256+ML-DSA-65");
        assert_eq!(bundle.kem_alg, "X25519-MLKEM768");
        assert!(!bundle.p256_pk_b64.is_empty());
        assert!(!bundle.mldsa65_pk_b64.is_empty());
        assert!(!bundle.x25519_pk_b64.is_empty());
        assert!(!bundle.mlkem768_pk_b64.is_empty());

        // Deterministic from the same 32-byte Keychain seed
        let bundle2 = public_bundle_from_seed(&seed, "ios_test_device").expect("bundle2");
        assert_eq!(bundle, bundle2);

        let message = b"imperal-pq-auth-v1|refresh|challenge-123";
        let sig = sign_hybrid_with_seed(&seed, message).expect("sign");
        assert!(verify_hybrid(&bundle, message, &sig).expect("verify ok"));

        // Tampered message fails
        assert!(!verify_hybrid(&bundle, b"tampered", &sig).expect("tampered fails"));

        // Tampered P-256 signature fails even if ML-DSA-65 is valid
        let mut bad_p256 = sig.clone();
        bad_p256.sig_p256_b64 = b64_std(&[0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]);
        assert!(!verify_hybrid(&bundle, message, &bad_p256).expect("bad p256 fails"));

        // Tampered ML-DSA-65 signature fails even if P-256 is valid
        let mut bad_mldsa = sig.clone();
        let mut raw_mldsa = b64_std_decode(&sig.sig_mldsa65_b64).unwrap();
        raw_mldsa[0] ^= 0xFF;
        bad_mldsa.sig_mldsa65_b64 = b64_std(&raw_mldsa);
        assert!(!verify_hybrid(&bundle, message, &bad_mldsa).expect("bad mldsa fails"));
    }

    #[test]
    fn pq_hybrid_kem_x25519_mlkem768_encaps_decaps_matches() {
        let server_seed = [0x99u8; 32];
        let server_bundle = public_bundle_from_seed(&server_seed, "gw_node_1").expect("server bundle");
        let kid = "kem_2026_12_v1";

        let enc = encapsulate_hybrid(
            kid,
            &server_bundle.x25519_pk_b64,
            &server_bundle.mlkem768_pk_b64,
        )
        .expect("encapsulate");
        assert_eq!(enc.alg, "X25519-MLKEM768");
        assert_eq!(enc.kid, kid);
        let mlkem_ct = enc.ct_mlkem768_b64.as_deref().expect("mlkem768 ct");
        assert_eq!(b64_std_decode(&enc.ct_x25519_b64).unwrap().len(), 32);
        assert_eq!(b64_std_decode(mlkem_ct).unwrap().len(), 1088);

        // Verify wire JSON shape matches POST /v1/auth/refresh `pq_kem` contract
        let wire_json = serde_json::to_value(&enc).expect("serialize pq_kem");
        assert_eq!(wire_json["alg"], "X25519-MLKEM768");
        assert_eq!(wire_json["kid"], kid);
        assert!(wire_json.get("ct_x25519_b64").and_then(|v| v.as_str()).is_some());
        assert!(wire_json.get("ct_mlkem768_b64").and_then(|v| v.as_str()).is_some());
        assert!(wire_json.get("shared_secret").is_none());

        let dec_ss = decapsulate_hybrid_with_seed(
            &server_seed,
            &enc.ct_x25519_b64,
            mlkem_ct,
        )
        .expect("decapsulate");

        assert_eq!(enc.shared_secret, dec_ss);

        // Classic X25519 fallback also matches canonical contract
        let classic = encapsulate_x25519(kid, &server_bundle.x25519_pk_b64).expect("x25519");
        assert_eq!(classic.alg, "X25519");
        assert_eq!(classic.kid, kid);
        assert!(classic.ct_mlkem768_b64.is_none());
        assert_eq!(b64_std_decode(&classic.ct_x25519_b64).unwrap().len(), 32);
    }

    #[test]
    fn pop_header_roundtrip_and_tamper_rejection() {
        let seed = [0x17u8; 32];
        let device_id = "ios_pop_dev_1";
        let bundle = public_bundle_from_seed(&seed, device_id).expect("bundle");
        let body = br#"{"refresh_token":"opaque"}"#;

        let hdr = build_pop_header_with_seed(
            &seed,
            device_id,
            "POST",
            "/v1/auth/refresh",
            body,
            1_790_000_000,
            "nonce-abc",
        )
        .expect("pop header");

        assert!(verify_pop_header(&bundle, &hdr, "POST", "/v1/auth/refresh", body).expect("valid"));
        assert!(!verify_pop_header(&bundle, &hdr, "GET", "/v1/auth/refresh", body).expect("method mismatch"));
        assert!(!verify_pop_header(&bundle, &hdr, "POST", "/v1/auth/me", body).expect("path mismatch"));
        assert!(!verify_pop_header(&bundle, &hdr, "POST", "/v1/auth/refresh", b"{}").expect("body mismatch"));
    }
}
