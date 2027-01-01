#!/usr/bin/env python3
"""Automate App Store Connect version creation, build attachment, release notes,
and App Review submission using the official App Store Connect API v1.

Zero third-party Python dependencies (uses stdlib + system `openssl` for ES256 JWT).
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

ASC_API_BASE = "https://api.appstoreconnect.apple.com"
DEFAULT_BUNDLE_ID = "io.imperal.webbee.mobile"
DEFAULT_WHATS_NEW = (
    "Performance improvements, stability updates, and refinements for Webbee Mobile."
)
MAX_WHATS_NEW_CHARS = 4000

EDITABLE_VERSION_STATES = frozenset(
    {
        "PREPARE_FOR_SUBMISSION",
        "DEVELOPER_REJECTED",
        "REJECTED",
        "METADATA_REJECTED",
        "INVALID_BINARY",
        "WAITING_FOR_EXPORT_COMPLIANCE",
    }
)

ALREADY_SUBMITTED_VERSION_STATES = frozenset(
    {
        "WAITING_FOR_REVIEW",
        "IN_REVIEW",
        "PENDING_APPLE_RELEASE",
        "PENDING_DEVELOPER_RELEASE",
        "PROCESSING_FOR_APP_STORE",
        "READY_FOR_SALE",
        "ACCEPTED",
    }
)

VALID_RELEASE_TYPES = frozenset({"AFTER_APPROVAL", "MANUAL"})


class AscApiError(RuntimeError):
    """Structured error returned by App Store Connect API v1."""

    def __init__(
        self,
        status: int,
        method: str,
        path: str,
        detail: str,
        errors: list[dict[str, Any]] | None = None,
    ) -> None:
        self.status = status
        self.method = method
        self.path = path
        self.detail = detail
        self.errors = errors or []
        super().__init__(f"ASC API {method} {path} failed with HTTP {status}: {detail}")


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def der_ecdsa_sig_to_raw(der: bytes, component_len: int = 32) -> bytes:
    """Convert an ASN.1 DER-encoded ECDSA signature to fixed-width raw r || s bytes."""
    if len(der) < 8 or der[0] != 0x30:
        raise ValueError("Invalid DER ECDSA signature: missing SEQUENCE header")

    idx = 1
    seq_len = der[idx]
    idx += 1
    if seq_len & 0x80:
        len_bytes = seq_len & 0x7F
        if len_bytes == 0 or idx + len_bytes > len(der):
            raise ValueError("Invalid DER ECDSA signature: truncated SEQUENCE length")
        seq_len = int.from_bytes(der[idx : idx + len_bytes], "big")
        idx += len_bytes

    if idx + seq_len > len(der):
        raise ValueError("Invalid DER ECDSA signature: SEQUENCE length out of bounds")

    parts: list[bytes] = []
    for _ in range(2):
        if idx >= len(der) or der[idx] != 0x02:
            raise ValueError("Invalid DER ECDSA signature: missing INTEGER tag")
        idx += 1
        if idx >= len(der):
            raise ValueError("Invalid DER ECDSA signature: truncated INTEGER length")
        int_len = der[idx]
        idx += 1
        if int_len & 0x80:
            len_bytes = int_len & 0x7F
            if len_bytes == 0 or idx + len_bytes > len(der):
                raise ValueError("Invalid DER ECDSA signature: bad INTEGER length")
            int_len = int.from_bytes(der[idx : idx + len_bytes], "big")
            idx += len_bytes
        if idx + int_len > len(der):
            raise ValueError("Invalid DER ECDSA signature: INTEGER out of bounds")
        raw_int = der[idx : idx + int_len].lstrip(b"\x00")
        idx += int_len
        if len(raw_int) > component_len:
            raise ValueError(
                f"ECDSA integer length {len(raw_int)} exceeds {component_len} bytes"
            )
        parts.append(raw_int.rjust(component_len, b"\x00"))

    return parts[0] + parts[1]


def sign_es256_openssl(signing_input: bytes, key_path: Path) -> bytes:
    """Sign bytes with an EC P-256 .p8 private key using system OpenSSL."""
    proc = subprocess.run(
        ["openssl", "dgst", "-sha256", "-sign", str(key_path)],
        input=signing_input,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"openssl ES256 signing failed (exit {proc.returncode}): {err}")
    return der_ecdsa_sig_to_raw(proc.stdout, component_len=32)


def make_asc_jwt(
    key_id: str,
    issuer_id: str,
    key_path: Path,
    now_ts: int | None = None,
    ttl_seconds: int = 900,
) -> str:
    """Create an App Store Connect API v1 ES256 JWT (max lifetime 20 min)."""
    now = int(time.time()) if now_ts is None else int(now_ts)
    ttl = max(60, min(int(ttl_seconds), 1140))
    header = {"alg": "ES256", "kid": key_id, "typ": "JWT"}
    payload = {
        "iss": issuer_id,
        "iat": now,
        "exp": now + ttl,
        "aud": "appstoreconnect-v1",
    }
    header_b64 = _b64url(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64url(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig_raw = sign_es256_openssl(signing_input, key_path)
    return f"{header_b64}.{payload_b64}.{_b64url(sig_raw)}"


def format_asc_errors(raw_body: str) -> tuple[str, list[dict[str, Any]]]:
    try:
        parsed = json.loads(raw_body)
    except Exception:
        return raw_body.strip() or "<empty response>", []
    errs = parsed.get("errors")
    if isinstance(errs, list) and errs:
        parts = []
        for e in errs:
            if not isinstance(e, dict):
                continue
            code = e.get("code", "")
            title = e.get("title", "")
            detail = e.get("detail", "")
            source = e.get("source")
            pointer = ""
            if isinstance(source, dict) and source.get("pointer"):
                pointer = f" ({source['pointer']})"
            msg = " - ".join(p for p in [code, title, detail] if p)
            parts.append(f"{msg}{pointer}")
        return "; ".join(parts) or raw_body.strip(), [e for e in errs if isinstance(e, dict)]
    return raw_body.strip(), []


class AscClient:
    """Thin HTTP client for App Store Connect API v1 with automatic JWT refresh."""

    def __init__(
        self,
        key_id: str,
        issuer_id: str,
        key_path: Path,
        base_url: str = ASC_API_BASE,
        timeout_seconds: int = 30,
    ) -> None:
        self.key_id = key_id
        self.issuer_id = issuer_id
        self.key_path = key_path
        self.base_url = base_url.rstrip("/")
        self.timeout_seconds = timeout_seconds
        self._token: str = ""
        self._token_exp: int = 0

    def _get_token(self) -> str:
        now = int(time.time())
        if not self._token or now >= self._token_exp - 90:
            ttl = 900
            self._token = make_asc_jwt(
                key_id=self.key_id,
                issuer_id=self.issuer_id,
                key_path=self.key_path,
                now_ts=now,
                ttl_seconds=ttl,
            )
            self._token_exp = now + ttl
        return self._token

    def request(
        self,
        method: str,
        path: str,
        params: dict[str, str] | None = None,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        url = f"{self.base_url}{path}"
        if params:
            query = urllib.parse.urlencode(params, safe="[],.")
            url = f"{url}?{query}"

        body_bytes: bytes | None = None
        headers = {
            "Authorization": f"Bearer {self._get_token()}",
            "Accept": "application/json",
        }
        if payload is not None:
            body_bytes = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"

        req = urllib.request.Request(url, data=body_bytes, headers=headers, method=method.upper())
        try:
            with urllib.request.urlopen(req, timeout=self.timeout_seconds) as resp:
                raw = resp.read().decode("utf-8")
                if not raw.strip():
                    return {}
                return json.loads(raw)
        except urllib.error.HTTPError as exc:
            raw = exc.read().decode("utf-8", errors="replace")
            detail, errors = format_asc_errors(raw)
            raise AscApiError(exc.code, method.upper(), path, detail, errors=errors) from exc


@dataclass
class SubmitConfig:
    bundle_id: str
    version: str
    build_number: str | None
    whats_new: str
    release_type: str = "AFTER_APPROVAL"
    poll_timeout_seconds: int = 1200
    poll_interval_seconds: int = 20
    uses_non_exempt_encryption: bool = False
    submit: bool = True


@dataclass
class SubmitResult:
    app_id: str
    version_id: str
    version_string: str
    build_id: str
    build_number: str
    version_action: str
    review_submission_id: str | None
    review_state: str
    localizations_updated: int


def sanitize_release_notes(text: str) -> str:
    """Normalize release notes and keep within Apple's 4000-character limit."""
    normalized = (
        text.replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\u2014", " - ")
        .replace("\u2013", " - ")
    )
    lines = [line.rstrip() for line in normalized.split("\n")]
    collapsed: list[str] = []
    blank_run = 0
    for line in lines:
        if line == "":
            blank_run += 1
            if blank_run <= 1:
                collapsed.append("")
        else:
            blank_run = 0
            collapsed.append(line)
    cleaned = "\n".join(collapsed).strip()
    if not cleaned:
        cleaned = DEFAULT_WHATS_NEW
    if len(cleaned) > MAX_WHATS_NEW_CHARS:
        cleaned = cleaned[: MAX_WHATS_NEW_CHARS - 3].rstrip() + "..."
    return cleaned


def derive_whats_new_from_git(repo_root: Path, version: str) -> str:
    """Build concise, user-friendly release notes from git history when none are provided."""
    try:
        tags_proc = subprocess.run(
            ["git", "tag", "--sort=-v:refname"],
            cwd=str(repo_root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        prev_tag = ""
        if tags_proc.returncode == 0:
            current_tags = {f"v{version}", version}
            for line in tags_proc.stdout.splitlines():
                tag = line.strip()
                if tag and tag not in current_tags:
                    prev_tag = tag
                    break

        rev_range = f"{prev_tag}..HEAD" if prev_tag else "HEAD~10..HEAD"
        log_proc = subprocess.run(
            ["git", "log", rev_range, "--no-merges", "--pretty=format:%s", "-n", "12"],
            cwd=str(repo_root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        if log_proc.returncode != 0 or not log_proc.stdout.strip():
            return DEFAULT_WHATS_NEW

        bullets: list[str] = []
        seen: set[str] = set()
        for raw_line in log_proc.stdout.splitlines():
            line = raw_line.strip()
            if not line:
                continue
            low = line.lower()
            if low.startswith(("merge ", "chore(release)", "release(ios): bump version")):
                continue
            if ":" in line:
                prefix, rest = line.split(":", 1)
                if len(prefix) <= 24 and "(" in prefix or prefix in {
                    "feat",
                    "fix",
                    "perf",
                    "refactor",
                    "release",
                    "ci",
                    "chore",
                }:
                    line = rest.strip()
            line = line.replace("\u2014", " - ").replace("\u2013", " - ").strip()
            if not line or line.lower() in seen:
                continue
            seen.add(line.lower())
            bullets.append(f"- {line[0].upper()}{line[1:]}" if len(line) > 1 else f"- {line}")
            if len(bullets) >= 6:
                break

        if not bullets:
            return DEFAULT_WHATS_NEW
        return sanitize_release_notes(f"What's new in {version}:\n" + "\n".join(bullets))
    except Exception:
        return DEFAULT_WHATS_NEW


def find_app_id(client: AscClient, bundle_id: str) -> str:
    resp = client.request(
        "GET",
        "/v1/apps",
        params={"filter[bundleId]": bundle_id, "limit": "5"},
    )
    items = resp.get("data") or []
    for item in items:
        attrs = item.get("attributes") or {}
        if attrs.get("bundleId") == bundle_id:
            return str(item["id"])
    if items:
        return str(items[0]["id"])
    raise RuntimeError(f"App with bundleId '{bundle_id}' not found in App Store Connect")


def _extract_prerelease_version_map(resp: dict[str, Any]) -> dict[str, str]:
    mapping: dict[str, str] = {}
    for inc in resp.get("included") or []:
        if inc.get("type") == "preReleaseVersions":
            ver = (inc.get("attributes") or {}).get("version")
            if ver:
                mapping[str(inc["id"])] = str(ver)
    return mapping


def _build_marketing_version(build: dict[str, Any], prerelease_map: dict[str, str]) -> str:
    rel = ((build.get("relationships") or {}).get("preReleaseVersion") or {}).get("data")
    if isinstance(rel, dict) and rel.get("id"):
        return prerelease_map.get(str(rel["id"]), "")
    return ""


def wait_for_valid_build(
    client: AscClient,
    app_id: str,
    version: str,
    build_number: str | None,
    timeout_seconds: int = 1200,
    interval_seconds: int = 20,
    sleep_fn: Callable[[float], None] = time.sleep,
    monotonic_fn: Callable[[], float] = time.monotonic,
    log_fn: Callable[[str], None] = print,
) -> tuple[str, str, dict[str, Any]]:
    """Wait until the target build appears in App Store Connect and becomes VALID."""
    deadline = monotonic_fn() + max(1, timeout_seconds)
    attempt = 0

    while True:
        attempt += 1
        resp = client.request(
            "GET",
            "/v1/builds",
            params={
                "filter[app]": app_id,
                "include": "preReleaseVersion",
                "sort": "-uploadedDate",
                "limit": "25",
            },
        )
        prerelease_map = _extract_prerelease_version_map(resp)
        builds = resp.get("data") or []

        matched: dict[str, Any] | None = None
        seen_summary: list[str] = []
        for b in builds:
            attrs = b.get("attributes") or {}
            b_ver = str(attrs.get("version") or "")
            m_ver = _build_marketing_version(b, prerelease_map)
            state = str(attrs.get("processingState") or "")
            expired = bool(attrs.get("expired"))
            seen_summary.append(f"{m_ver}({b_ver}):{state}")
            if expired:
                continue
            if m_ver and m_ver != version:
                continue
            if build_number and b_ver != str(build_number):
                continue
            matched = b
            break

        if matched is not None:
            attrs = matched.get("attributes") or {}
            b_id = str(matched["id"])
            b_ver = str(attrs.get("version") or "")
            state = str(attrs.get("processingState") or "")
            log_fn(
                f"[asc] Poll #{attempt}: found build id={b_id} version={version} ({b_ver}) "
                f"processingState={state}"
            )
            if state == "VALID":
                return b_id, b_ver, matched
            if state in {"FAILED", "INVALID"}:
                raise RuntimeError(
                    f"Build {version} ({b_ver}) entered terminal state {state} in App Store Connect"
                )
        else:
            want = f"{version} ({build_number})" if build_number else f"{version} (latest)"
            log_fn(
                f"[asc] Poll #{attempt}: waiting for build {want} to appear "
                f"(seen: {', '.join(seen_summary[:6]) or 'none'})"
            )

        if monotonic_fn() >= deadline:
            want = f"{version} ({build_number})" if build_number else f"{version} (latest)"
            raise TimeoutError(
                f"Timed out after {timeout_seconds}s waiting for build {want} to reach VALID state"
            )
        sleep_fn(interval_seconds)


def ensure_export_compliance(
    client: AscClient,
    build: dict[str, Any],
    uses_non_exempt_encryption: bool,
    log_fn: Callable[[str], None] = print,
) -> None:
    attrs = build.get("attributes") or {}
    if attrs.get("usesNonExemptEncryption") is None:
        b_id = str(build["id"])
        log_fn(
            f"[asc] Setting usesNonExemptEncryption={uses_non_exempt_encryption} on build {b_id}"
        )
        client.request(
            "PATCH",
            f"/v1/builds/{b_id}",
            payload={
                "data": {
                    "type": "builds",
                    "id": b_id,
                    "attributes": {
                        "usesNonExemptEncryption": uses_non_exempt_encryption,
                    },
                }
            },
        )


def ensure_app_store_version(
    client: AscClient,
    app_id: str,
    version: str,
    release_type: str,
    log_fn: Callable[[str], None] = print,
) -> tuple[str, str, str, bool]:
    """Return (version_id, app_store_state, action, has_released_history).

    Handles existing exact version, reusable PREPARE_FOR_SUBMISSION draft with a different
    version string, or creating a brand-new iOS App Store version.
    """
    resp = client.request(
        "GET",
        f"/v1/apps/{app_id}/appStoreVersions",
        params={"filter[platform]": "IOS", "limit": "25"},
    )
    versions = resp.get("data") or []
    has_released_history = any(
        (v.get("attributes") or {}).get("appStoreState")
        in {"READY_FOR_SALE", "DEVELOPER_REMOVED_FROM_SALE", "REMOVED_FROM_SALE", "REPLACED_WITH_NEW_VERSION"}
        for v in versions
    )

    exact = None
    reusable_draft = None
    for v in versions:
        attrs = v.get("attributes") or {}
        v_str = str(attrs.get("versionString") or "")
        v_state = str(attrs.get("appStoreState") or "")
        if v_str == version:
            exact = v
            break
        if v_state in EDITABLE_VERSION_STATES and reusable_draft is None:
            reusable_draft = v

    if exact is not None:
        v_id = str(exact["id"])
        v_state = str((exact.get("attributes") or {}).get("appStoreState") or "")
        log_fn(f"[asc] Found existing iOS App Store version {version} (id={v_id}, state={v_state})")
        if v_state in EDITABLE_VERSION_STATES:
            current_rt = (exact.get("attributes") or {}).get("releaseType")
            if current_rt != release_type:
                client.request(
                    "PATCH",
                    f"/v1/appStoreVersions/{v_id}",
                    payload={
                        "data": {
                            "type": "appStoreVersions",
                            "id": v_id,
                            "attributes": {"releaseType": release_type},
                        }
                    },
                )
        return v_id, v_state, "reused_existing", has_released_history

    if reusable_draft is not None:
        v_id = str(reusable_draft["id"])
        old_ver = str((reusable_draft.get("attributes") or {}).get("versionString") or "")
        v_state = str((reusable_draft.get("attributes") or {}).get("appStoreState") or "")
        log_fn(
            f"[asc] Updating editable draft version {old_ver} -> {version} "
            f"(id={v_id}, state={v_state}, releaseType={release_type})"
        )
        updated = client.request(
            "PATCH",
            f"/v1/appStoreVersions/{v_id}",
            payload={
                "data": {
                    "type": "appStoreVersions",
                    "id": v_id,
                    "attributes": {
                        "versionString": version,
                        "releaseType": release_type,
                    },
                }
            },
        )
        new_state = str(((updated.get("data") or {}).get("attributes") or {}).get("appStoreState") or v_state)
        return v_id, new_state, "updated_draft", has_released_history

    log_fn(f"[asc] Creating new iOS App Store version {version} (releaseType={release_type})")
    created = client.request(
        "POST",
        "/v1/appStoreVersions",
        payload={
            "data": {
                "type": "appStoreVersions",
                "attributes": {
                    "platform": "IOS",
                    "versionString": version,
                    "releaseType": release_type,
                },
                "relationships": {
                    "app": {
                        "data": {
                            "type": "apps",
                            "id": app_id,
                        }
                    }
                },
            }
        },
    )
    data = created.get("data") or {}
    v_id = str(data["id"])
    v_state = str((data.get("attributes") or {}).get("appStoreState") or "PREPARE_FOR_SUBMISSION")
    return v_id, v_state, "created", has_released_history


def attach_build_to_version(
    client: AscClient,
    version_id: str,
    build_id: str,
    log_fn: Callable[[str], None] = print,
) -> None:
    log_fn(f"[asc] Attaching build {build_id} to appStoreVersion {version_id}")
    client.request(
        "PATCH",
        f"/v1/appStoreVersions/{version_id}/relationships/build",
        payload={
            "data": {
                "type": "builds",
                "id": build_id,
            }
        },
    )


def update_whats_new_localizations(
    client: AscClient,
    version_id: str,
    whats_new: str,
    has_released_history: bool,
    log_fn: Callable[[str], None] = print,
) -> int:
    notes = sanitize_release_notes(whats_new)
    resp = client.request(
        "GET",
        f"/v1/appStoreVersions/{version_id}/appStoreVersionLocalizations",
        params={"limit": "50"},
    )
    locs = resp.get("data") or []
    updated_count = 0
    for loc in locs:
        loc_id = str(loc["id"])
        attrs = loc.get("attributes") or {}
        locale = str(attrs.get("locale") or "unknown")
        if attrs.get("whatsNew") == notes:
            log_fn(f"[asc] Localization {locale} already has up-to-date whatsNew")
            updated_count += 1
            continue
        try:
            client.request(
                "PATCH",
                f"/v1/appStoreVersionLocalizations/{loc_id}",
                payload={
                    "data": {
                        "type": "appStoreVersionLocalizations",
                        "id": loc_id,
                        "attributes": {"whatsNew": notes},
                    }
                },
            )
            log_fn(f"[asc] Updated whatsNew for locale {locale} ({len(notes)} chars)")
            updated_count += 1
        except AscApiError as exc:
            if not has_released_history and "whatsnew" in exc.detail.lower():
                log_fn(
                    f"[asc] Skipping whatsNew for initial version locale {locale}: {exc.detail}"
                )
                continue
            raise
    return updated_count


def _submission_contains_version(client: AscClient, submission_id: str, version_id: str) -> bool:
    resp = client.request(
        "GET",
        f"/v1/reviewSubmissions/{submission_id}/items",
        params={"limit": "50"},
    )
    for item in resp.get("data") or []:
        rel = ((item.get("relationships") or {}).get("appStoreVersion") or {}).get("data")
        if isinstance(rel, dict) and str(rel.get("id") or "") == version_id:
            return True
    return False


def submit_version_for_review(
    client: AscClient,
    app_id: str,
    version_id: str,
    log_fn: Callable[[str], None] = print,
) -> tuple[str, str]:
    """Submit appStoreVersion for App Review via the canonical Review Submissions v1 API."""
    existing = client.request(
        "GET",
        f"/v1/apps/{app_id}/reviewSubmissions",
        params={"filter[platform]": "IOS", "limit": "15"},
    )
    submissions = existing.get("data") or []

    open_submission_id: str | None = None
    for sub in submissions:
        sub_id = str(sub["id"])
        state = str((sub.get("attributes") or {}).get("state") or "")
        if state in {"WAITING_FOR_REVIEW", "IN_REVIEW"}:
            if _submission_contains_version(client, sub_id, version_id):
                log_fn(
                    f"[asc] Version {version_id} is already in active reviewSubmission "
                    f"{sub_id} (state={state})"
                )
                return sub_id, state
        elif state in {"READY_FOR_REVIEW", "UNRESOLVED_ISSUES"} and open_submission_id is None:
            open_submission_id = sub_id

    created_new_submission = False
    if open_submission_id is None:
        log_fn(f"[asc] Creating new IOS reviewSubmission for app {app_id}")
        created = client.request(
            "POST",
            "/v1/reviewSubmissions",
            payload={
                "data": {
                    "type": "reviewSubmissions",
                    "attributes": {"platform": "IOS"},
                    "relationships": {
                        "app": {
                            "data": {
                                "type": "apps",
                                "id": app_id,
                            }
                        }
                    },
                }
            },
        )
        open_submission_id = str((created.get("data") or {})["id"])
        created_new_submission = True
    else:
        log_fn(f"[asc] Reusing open reviewSubmission {open_submission_id}")

    if created_new_submission or not _submission_contains_version(client, open_submission_id, version_id):
        log_fn(
            f"[asc] Adding appStoreVersion {version_id} to reviewSubmission {open_submission_id}"
        )
        client.request(
            "POST",
            "/v1/reviewSubmissionItems",
            payload={
                "data": {
                    "type": "reviewSubmissionItems",
                    "relationships": {
                        "reviewSubmission": {
                            "data": {
                                "type": "reviewSubmissions",
                                "id": open_submission_id,
                            }
                        },
                        "appStoreVersion": {
                            "data": {
                                "type": "appStoreVersions",
                                "id": version_id,
                            }
                        },
                    },
                }
            },
        )

    log_fn(f"[asc] Submitting reviewSubmission {open_submission_id} for App Review...")
    submitted = client.request(
        "PATCH",
        f"/v1/reviewSubmissions/{open_submission_id}",
        payload={
            "data": {
                "type": "reviewSubmissions",
                "id": open_submission_id,
                "attributes": {"submitted": True},
            }
        },
    )
    final_state = str(
        ((submitted.get("data") or {}).get("attributes") or {}).get("state")
        or "WAITING_FOR_REVIEW"
    )
    log_fn(
        f"[asc] Review submission {open_submission_id} submitted successfully (state={final_state})"
    )
    return open_submission_id, final_state


def run_submission_flow(
    client: AscClient,
    config: SubmitConfig,
    sleep_fn: Callable[[float], None] = time.sleep,
    monotonic_fn: Callable[[], float] = time.monotonic,
    log_fn: Callable[[str], None] = print,
) -> SubmitResult:
    if config.release_type not in VALID_RELEASE_TYPES:
        raise ValueError(
            f"Unsupported release_type '{config.release_type}'; expected one of {sorted(VALID_RELEASE_TYPES)}"
        )

    app_id = find_app_id(client, config.bundle_id)
    log_fn(f"[asc] Resolved bundleId={config.bundle_id} -> app_id={app_id}")

    build_id, resolved_build_num, build_obj = wait_for_valid_build(
        client=client,
        app_id=app_id,
        version=config.version,
        build_number=config.build_number,
        timeout_seconds=config.poll_timeout_seconds,
        interval_seconds=config.poll_interval_seconds,
        sleep_fn=sleep_fn,
        monotonic_fn=monotonic_fn,
        log_fn=log_fn,
    )

    ensure_export_compliance(
        client=client,
        build=build_obj,
        uses_non_exempt_encryption=config.uses_non_exempt_encryption,
        log_fn=log_fn,
    )

    version_id, version_state, version_action, has_released_history = ensure_app_store_version(
        client=client,
        app_id=app_id,
        version=config.version,
        release_type=config.release_type,
        log_fn=log_fn,
    )

    if version_state in ALREADY_SUBMITTED_VERSION_STATES:
        log_fn(
            f"[asc] App Store version {config.version} (id={version_id}) is already in state "
            f"{version_state}; skipping mutation and duplicate submission."
        )
        return SubmitResult(
            app_id=app_id,
            version_id=version_id,
            version_string=config.version,
            build_id=build_id,
            build_number=resolved_build_num,
            version_action="already_submitted",
            review_submission_id=None,
            review_state=version_state,
            localizations_updated=0,
        )

    attach_build_to_version(client, version_id, build_id, log_fn=log_fn)

    locs_updated = update_whats_new_localizations(
        client=client,
        version_id=version_id,
        whats_new=config.whats_new,
        has_released_history=has_released_history,
        log_fn=log_fn,
    )

    if not config.submit:
        log_fn(
            f"[asc] Prepared version {config.version} (id={version_id}) with build {resolved_build_num}; "
            "skipping final submission (--no-submit)."
        )
        return SubmitResult(
            app_id=app_id,
            version_id=version_id,
            version_string=config.version,
            build_id=build_id,
            build_number=resolved_build_num,
            version_action=version_action,
            review_submission_id=None,
            review_state=version_state,
            localizations_updated=locs_updated,
        )

    sub_id, final_state = submit_version_for_review(
        client=client,
        app_id=app_id,
        version_id=version_id,
        log_fn=log_fn,
    )
    return SubmitResult(
        app_id=app_id,
        version_id=version_id,
        version_string=config.version,
        build_id=build_id,
        build_number=resolved_build_num,
        version_action=version_action,
        review_submission_id=sub_id,
        review_state=final_state,
        localizations_updated=locs_updated,
    )


def _resolve_version_from_repo(repo_root: Path) -> str:
    pkg_json = repo_root / "package.json"
    if pkg_json.is_file():
        data = json.loads(pkg_json.read_text(encoding="utf-8"))
        ver = str(data.get("version") or "").strip()
        if ver:
            return ver
    raise RuntimeError("Could not resolve app version from --version or package.json")


def _write_step_summary(result: SubmitResult) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if not summary_path:
        return
    lines = [
        "### App Store Connect Submission",
        "",
        f"- **Version**: `{result.version_string}` (build `{result.build_number}`)",
        f"- **App ID**: `{result.app_id}`",
        f"- **App Store Version ID**: `{result.version_id}` ({result.version_action})",
        f"- **Build ID**: `{result.build_id}`",
        f"- **Localizations updated**: `{result.localizations_updated}`",
        f"- **Review Submission ID**: `{result.review_submission_id or 'existing/none'}`",
        f"- **Status**: `{result.review_state}`",
        "",
    ]
    with open(summary_path, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines))


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Create/update iOS App Store version, attach build, update whatsNew, and submit for App Review."
    )
    parser.add_argument("--bundle-id", default=DEFAULT_BUNDLE_ID)
    parser.add_argument("--version", default="", help="CFBundleShortVersionString (defaults to package.json)")
    parser.add_argument("--build-number", default="", help="CFBundleVersion (defaults to latest VALID build for version)")
    parser.add_argument("--whats-new", default="", help="Release notes text (defaults to git log summary)")
    parser.add_argument(
        "--release-type",
        default="AFTER_APPROVAL",
        choices=sorted(VALID_RELEASE_TYPES),
    )
    parser.add_argument("--poll-timeout", type=int, default=1200)
    parser.add_argument("--poll-interval", type=int, default=20)
    parser.add_argument("--no-submit", action="store_true", help="Prepare version & attach build without submitting for review")
    parser.add_argument("--api-key-id", default=os.environ.get("APPLE_API_KEY_ID", ""))
    parser.add_argument("--api-issuer-id", default=os.environ.get("APPLE_API_ISSUER_ID", ""))
    parser.add_argument("--api-key-path", default=os.environ.get("APPLE_API_KEY_PATH", ""))
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    repo_root = Path(__file__).resolve().parent.parent

    key_id = args.api_key_id.strip()
    issuer_id = args.api_issuer_id.strip()
    key_path_str = args.api_key_path.strip()

    temp_key_file: Path | None = None
    try:
        if not key_id or not issuer_id:
            raise RuntimeError("Missing APPLE_API_KEY_ID or APPLE_API_ISSUER_ID")

        if key_path_str:
            key_path = Path(key_path_str)
        else:
            key_b64 = os.environ.get("APPLE_API_KEY_BASE64", "").strip()
            if not key_b64:
                raise RuntimeError("Missing APPLE_API_KEY_PATH or APPLE_API_KEY_BASE64")
            fd, tmp_name = tempfile.mkstemp(prefix="asc_key_", suffix=".p8")
            os.close(fd)
            temp_key_file = Path(tmp_name)
            temp_key_file.write_bytes(base64.b64decode(key_b64))
            os.chmod(temp_key_file, 0o600)
            key_path = temp_key_file

        if not key_path.is_file():
            raise RuntimeError(f"App Store Connect API key file not found: {key_path}")

        version = args.version.strip() or _resolve_version_from_repo(repo_root)
        build_number = args.build_number.strip() or None
        whats_new = args.whats_new.strip() or derive_whats_new_from_git(repo_root, version)

        client = AscClient(key_id=key_id, issuer_id=issuer_id, key_path=key_path)
        config = SubmitConfig(
            bundle_id=args.bundle_id.strip(),
            version=version,
            build_number=build_number,
            whats_new=whats_new,
            release_type=args.release_type,
            poll_timeout_seconds=args.poll_timeout,
            poll_interval_seconds=args.poll_interval,
            submit=not args.no_submit,
        )
        result = run_submission_flow(client, config)
        _write_step_summary(result)
        print(
            json.dumps(
                {
                    "ok": True,
                    "app_id": result.app_id,
                    "version_id": result.version_id,
                    "version": result.version_string,
                    "build_id": result.build_id,
                    "build_number": result.build_number,
                    "version_action": result.version_action,
                    "review_submission_id": result.review_submission_id,
                    "review_state": result.review_state,
                    "localizations_updated": result.localizations_updated,
                },
                indent=2,
            )
        )
        return 0
    finally:
        if temp_key_file is not None and temp_key_file.exists():
            try:
                temp_key_file.unlink()
            except OSError:
                pass


if __name__ == "__main__":
    sys.exit(main())
