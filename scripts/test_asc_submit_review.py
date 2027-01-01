#!/usr/bin/env python3
"""Unit tests for scripts/asc_submit_review.py (App Store Connect API v1 automation)."""

from __future__ import annotations

import base64
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import asc_submit_review as asc  # noqa: E402


class FakeAscClient:
    """In-memory mock of AscClient recording every HTTP request."""

    def __init__(self, handler) -> None:
        self._handler = handler
        self.calls: list[tuple[str, str, dict[str, Any] | None, dict[str, Any] | None]] = []

    def request(
        self,
        method: str,
        path: str,
        params: dict[str, Any] | None = None,
        payload: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        self.calls.append((method, path, params, payload))
        return self._handler(method, path, params, payload)


def _encode_der_int(value: bytes) -> bytes:
    stripped = value.lstrip(b"\x00") or b"\x00"
    if stripped[0] & 0x80:
        stripped = b"\x00" + stripped
    return bytes([0x02, len(stripped)]) + stripped


def _encode_der_ecdsa(r: bytes, s: bytes) -> bytes:
    body = _encode_der_int(r) + _encode_der_int(s)
    return bytes([0x30, len(body)]) + body


class TestJwtAndDerConversion(unittest.TestCase):
    def test_der_ecdsa_sig_to_raw_handles_standard_and_padded_ints(self) -> None:
        # r with high bit set -> DER adds leading 0x00 (33 bytes)
        r = b"\x8f" + b"\x11" * 31
        # s with leading zero byte -> DER strips to 31 bytes
        s = b"\x00\x22" + b"\x33" * 30
        der = _encode_der_ecdsa(r, s)

        raw = asc.der_ecdsa_sig_to_raw(der, component_len=32)
        self.assertEqual(len(raw), 64)
        self.assertEqual(raw[:32], r)
        self.assertEqual(raw[32:], s)

    def test_der_ecdsa_sig_to_raw_rejects_invalid_sequence(self) -> None:
        with self.assertRaises(ValueError):
            asc.der_ecdsa_sig_to_raw(b"\x31\x00")

    def test_make_asc_jwt_with_real_openssl_p256_key(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            key_path = Path(tmpdir) / "AuthKey_TEST.p8"
            proc = subprocess.run(
                ["openssl", "ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", str(key_path)],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 0, msg=proc.stderr)

            token = asc.make_asc_jwt(
                key_id="KEY1234567",
                issuer_id="11111111-2222-3333-4444-555555555555",
                key_path=key_path,
                now_ts=1700000000,
                ttl_seconds=900,
            )
            parts = token.split(".")
            self.assertEqual(len(parts), 3)

            def b64dec(segment: str) -> bytes:
                pad = "=" * (-len(segment) % 4)
                return base64.urlsafe_b64decode(segment + pad)

            header = json.loads(b64dec(parts[0]).decode("utf-8"))
            payload = json.loads(b64dec(parts[1]).decode("utf-8"))
            sig = b64dec(parts[2])

            self.assertEqual(header, {"alg": "ES256", "kid": "KEY1234567", "typ": "JWT"})
            self.assertEqual(payload["iss"], "11111111-2222-3333-4444-555555555555")
            self.assertEqual(payload["aud"], "appstoreconnect-v1")
            self.assertEqual(payload["iat"], 1700000000)
            self.assertEqual(payload["exp"], 1700000900)
            self.assertEqual(len(sig), 64)


class TestReleaseNotes(unittest.TestCase):
    def test_sanitize_release_notes_fallback_and_truncation(self) -> None:
        self.assertEqual(asc.sanitize_release_notes("   "), asc.DEFAULT_WHATS_NEW)
        cleaned = asc.sanitize_release_notes("Line 1  \r\n\r\n\r\nLine 2\t ")
        self.assertEqual(cleaned, "Line 1\n\nLine 2")

        huge = "A" * (asc.MAX_WHATS_NEW_CHARS + 500)
        truncated = asc.sanitize_release_notes(huge)
        self.assertLessEqual(len(truncated), asc.MAX_WHATS_NEW_CHARS)
        self.assertTrue(truncated.endswith("..."))


class TestAscSubmissionFlow(unittest.TestCase):
    def test_full_new_version_submission_flow(self) -> None:
        build_polls = {"count": 0}

        def handler(method: str, path: str, params: Any, body: Any) -> dict[str, Any]:
            if method == "GET" and path == "/v1/apps":
                self.assertEqual(params["filter[bundleId]"], "io.imperal.webbee.mobile")
                return {"data": [{"id": "app-1", "type": "apps"}]}

            if method == "GET" and path == "/v1/builds":
                build_polls["count"] += 1
                state = "PROCESSING" if build_polls["count"] == 1 else "VALID"
                return {
                    "data": [
                        {
                            "id": "build-3",
                            "type": "builds",
                            "attributes": {
                                "version": "3",
                                "processingState": state,
                                "usesNonExemptEncryption": None,
                            },
                            "relationships": {
                                "preReleaseVersion": {
                                    "data": {"id": "prv-023", "type": "preReleaseVersions"}
                                }
                            },
                        }
                    ],
                    "included": [
                        {
                            "id": "prv-023",
                            "type": "preReleaseVersions",
                            "attributes": {"version": "0.2.3", "platform": "IOS"},
                        }
                    ],
                }

            if method == "PATCH" and path == "/v1/builds/build-3":
                self.assertEqual(body["data"]["attributes"]["usesNonExemptEncryption"], False)
                return {"data": {"id": "build-3", "type": "builds"}}

            if method == "GET" and path == "/v1/apps/app-1/appStoreVersions":
                return {
                    "data": [
                        {
                            "id": "ver-022",
                            "type": "appStoreVersions",
                            "attributes": {
                                "versionString": "0.2.2",
                                "appStoreState": "READY_FOR_SALE",
                                "platform": "IOS",
                            },
                        }
                    ]
                }

            if method == "POST" and path == "/v1/appStoreVersions":
                attrs = body["data"]["attributes"]
                self.assertEqual(attrs["platform"], "IOS")
                self.assertEqual(attrs["versionString"], "0.2.3")
                self.assertEqual(attrs["releaseType"], "AFTER_APPROVAL")
                return {
                    "data": {
                        "id": "ver-023",
                        "type": "appStoreVersions",
                        "attributes": {
                            "versionString": "0.2.3",
                            "appStoreState": "PREPARE_FOR_SUBMISSION",
                            "platform": "IOS",
                        },
                    }
                }

            if method == "PATCH" and path == "/v1/appStoreVersions/ver-023/relationships/build":
                self.assertEqual(body, {"data": {"type": "builds", "id": "build-3"}})
                return {}

            if method == "GET" and path == "/v1/appStoreVersions/ver-023/appStoreVersionLocalizations":
                return {
                    "data": [
                        {"id": "loc-en", "attributes": {"locale": "en-US"}},
                        {"id": "loc-ru", "attributes": {"locale": "ru"}},
                    ]
                }

            if method == "PATCH" and path.startswith("/v1/appStoreVersionLocalizations/"):
                self.assertEqual(body["data"]["attributes"]["whatsNew"], "Release 0.2.3 improvements")
                return {"data": {"id": path.rsplit("/", 1)[-1]}}

            if method == "GET" and path == "/v1/apps/app-1/reviewSubmissions":
                return {"data": []}

            if method == "POST" and path == "/v1/reviewSubmissions":
                self.assertEqual(body["data"]["attributes"]["platform"], "IOS")
                return {"data": {"id": "sub-1", "attributes": {"state": "READY_FOR_REVIEW"}}}

            if method == "POST" and path == "/v1/reviewSubmissionItems":
                rel = body["data"]["relationships"]
                self.assertEqual(rel["reviewSubmission"]["data"]["id"], "sub-1")
                self.assertEqual(rel["appStoreVersion"]["data"]["id"], "ver-023")
                return {"data": {"id": "sub-item-1"}}

            if method == "PATCH" and path == "/v1/reviewSubmissions/sub-1":
                self.assertEqual(body["data"]["attributes"]["submitted"], True)
                return {"data": {"id": "sub-1", "attributes": {"state": "WAITING_FOR_REVIEW"}}}

            raise AssertionError(f"Unexpected call: {method} {path} params={params} body={body}")

        client = FakeAscClient(handler)
        result = asc.run_submission_flow(
            client,
            asc.SubmitConfig(
                bundle_id="io.imperal.webbee.mobile",
                version="0.2.3",
                build_number="3",
                whats_new="Release 0.2.3 improvements",
                release_type="AFTER_APPROVAL",
                poll_timeout_seconds=60,
                poll_interval_seconds=1,
                submit=True,
            ),
            sleep_fn=lambda _: None,
        )

        self.assertEqual(build_polls["count"], 2)
        self.assertEqual(result.app_id, "app-1")
        self.assertEqual(result.version_id, "ver-023")
        self.assertEqual(result.version_action, "created")
        self.assertEqual(result.build_id, "build-3")
        self.assertEqual(result.build_number, "3")
        self.assertEqual(result.localizations_updated, 2)
        self.assertEqual(result.review_submission_id, "sub-1")
        self.assertEqual(result.review_state, "WAITING_FOR_REVIEW")

    def test_reuses_and_renames_existing_editable_draft_and_skips_submit_when_no_submit(self) -> None:
        def handler(method: str, path: str, params: Any, body: Any) -> dict[str, Any]:
            if method == "GET" and path == "/v1/apps":
                return {"data": [{"id": "app-1"}]}
            if method == "GET" and path == "/v1/builds":
                return {
                    "data": [
                        {
                            "id": "build-5",
                            "attributes": {
                                "version": "5",
                                "processingState": "VALID",
                                "usesNonExemptEncryption": False,
                            },
                            "relationships": {
                                "preReleaseVersion": {"data": {"id": "prv-024", "type": "preReleaseVersions"}}
                            },
                        }
                    ],
                    "included": [
                        {
                            "id": "prv-024",
                            "type": "preReleaseVersions",
                            "attributes": {"version": "0.2.4", "platform": "IOS"},
                        }
                    ],
                }
            if method == "GET" and path == "/v1/apps/app-1/appStoreVersions":
                return {
                    "data": [
                        {
                            "id": "ver-draft",
                            "attributes": {
                                "versionString": "0.2.3",
                                "appStoreState": "PREPARE_FOR_SUBMISSION",
                                "releaseType": "MANUAL",
                            },
                        }
                    ]
                }
            if method == "PATCH" and path == "/v1/appStoreVersions/ver-draft":
                self.assertEqual(body["data"]["attributes"]["versionString"], "0.2.4")
                self.assertEqual(body["data"]["attributes"]["releaseType"], "AFTER_APPROVAL")
                return {
                    "data": {
                        "id": "ver-draft",
                        "attributes": {
                            "versionString": "0.2.4",
                            "appStoreState": "PREPARE_FOR_SUBMISSION",
                        },
                    }
                }
            if method == "PATCH" and path == "/v1/appStoreVersions/ver-draft/relationships/build":
                return {}
            if method == "GET" and path == "/v1/appStoreVersions/ver-draft/appStoreVersionLocalizations":
                return {"data": [{"id": "loc-en", "attributes": {"locale": "en-US"}}]}
            if method == "PATCH" and path == "/v1/appStoreVersionLocalizations/loc-en":
                return {"data": {"id": "loc-en"}}
            raise AssertionError(f"Unexpected call: {method} {path}")

        client = FakeAscClient(handler)
        result = asc.run_submission_flow(
            client,
            asc.SubmitConfig(
                bundle_id="io.imperal.webbee.mobile",
                version="0.2.4",
                build_number=None,
                whats_new="Updated notes",
                release_type="AFTER_APPROVAL",
                submit=False,
            ),
            sleep_fn=lambda _: None,
        )

        self.assertEqual(result.version_id, "ver-draft")
        self.assertEqual(result.version_action, "updated_draft")
        self.assertEqual(result.review_submission_id, None)
        self.assertEqual(result.review_state, "PREPARE_FOR_SUBMISSION")
        # Export compliance was already False so PATCH /v1/builds/build-5 must not be called
        self.assertFalse(any(m == "PATCH" and p.startswith("/v1/builds/") for m, p, _, _ in client.calls))

    def test_idempotent_when_version_already_in_review(self) -> None:
        def handler(method: str, path: str, params: Any, body: Any) -> dict[str, Any]:
            if method == "GET" and path == "/v1/apps":
                return {"data": [{"id": "app-1"}]}
            if method == "GET" and path == "/v1/builds":
                return {
                    "data": [
                        {
                            "id": "build-3",
                            "attributes": {
                                "version": "3",
                                "processingState": "VALID",
                                "usesNonExemptEncryption": False,
                            },
                            "relationships": {
                                "preReleaseVersion": {"data": {"id": "prv-023", "type": "preReleaseVersions"}}
                            },
                        }
                    ],
                    "included": [
                        {
                            "id": "prv-023",
                            "type": "preReleaseVersions",
                            "attributes": {"version": "0.2.3", "platform": "IOS"},
                        }
                    ],
                }
            if method == "GET" and path == "/v1/apps/app-1/appStoreVersions":
                return {
                    "data": [
                        {
                            "id": "ver-023",
                            "attributes": {
                                "versionString": "0.2.3",
                                "appStoreState": "WAITING_FOR_REVIEW",
                            },
                        }
                    ]
                }
            raise AssertionError(f"Unexpected call after already-submitted check: {method} {path}")

        client = FakeAscClient(handler)
        result = asc.run_submission_flow(
            client,
            asc.SubmitConfig(
                bundle_id="io.imperal.webbee.mobile",
                version="0.2.3",
                build_number="3",
                whats_new="Notes",
            ),
            sleep_fn=lambda _: None,
        )

        self.assertEqual(result.version_action, "already_submitted")
        self.assertEqual(result.review_state, "WAITING_FOR_REVIEW")

    def test_reuses_ready_review_submission_with_existing_item(self) -> None:
        def handler(method: str, path: str, params: Any, body: Any) -> dict[str, Any]:
            if method == "GET" and path == "/v1/apps/app-1/reviewSubmissions":
                return {
                    "data": [
                        {
                            "id": "sub-existing",
                            "attributes": {"platform": "IOS", "state": "READY_FOR_REVIEW"},
                        }
                    ]
                }
            if method == "GET" and path == "/v1/reviewSubmissions/sub-existing/items":
                return {
                    "data": [
                        {
                            "id": "item-1",
                            "relationships": {
                                "appStoreVersion": {"data": {"id": "ver-023", "type": "appStoreVersions"}}
                            },
                        }
                    ]
                }
            if method == "PATCH" and path == "/v1/reviewSubmissions/sub-existing":
                self.assertEqual(body["data"]["attributes"]["submitted"], True)
                return {"data": {"id": "sub-existing", "attributes": {"state": "WAITING_FOR_REVIEW"}}}
            raise AssertionError(f"Unexpected call: {method} {path}")

        client = FakeAscClient(handler)
        sub_id, state = asc.submit_version_for_review(client, "app-1", "ver-023")
        self.assertEqual(sub_id, "sub-existing")
        self.assertEqual(state, "WAITING_FOR_REVIEW")
        self.assertFalse(any(p == "/v1/reviewSubmissionItems" for _, p, _, _ in client.calls))

    def test_wait_for_valid_build_fails_fast_on_invalid_build(self) -> None:
        def handler(method: str, path: str, params: Any, body: Any) -> dict[str, Any]:
            return {
                "data": [
                    {
                        "id": "build-bad",
                        "attributes": {"version": "9", "processingState": "INVALID"},
                        "relationships": {
                            "preReleaseVersion": {"data": {"id": "prv-023", "type": "preReleaseVersions"}}
                        },
                    }
                ],
                "included": [
                    {
                        "id": "prv-023",
                        "type": "preReleaseVersions",
                        "attributes": {"version": "0.2.3", "platform": "IOS"},
                    }
                ],
            }

        client = FakeAscClient(handler)
        with self.assertRaises(RuntimeError) as ctx:
            asc.wait_for_valid_build(
                client,
                "app-1",
                version="0.2.3",
                build_number="9",
                timeout_seconds=10,
                interval_seconds=1,
                sleep_fn=lambda _: None,
            )
        self.assertIn("INVALID", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
