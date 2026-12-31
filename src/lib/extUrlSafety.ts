/**
 * Unified URL safety validator for Imperal extensions (`webbee-ios` / WKWebView).
 *
 * Canonical contract (aligned with `imperal-sdk v6.21.0` & `@imperal/ui-kit` view-spec):
 * - Allowed for links / navigation: `https://...`, relative `/...` (excluding protocol-relative `//`),
 *   `mailto:...`, and `tel:...`.
 * - Allowed for external redirects (OAuth / Checkout / Portal): strictly `https://...`.
 * - Allowed for media / embeds: `https://...` and relative `/...` (excluding `//`).
 * - Strictly blocked: `javascript:`, `data:`, `file:`, `vbscript:`, `blob:`, `http:`, protocol-relative `//`,
 *   embedded control characters, and malformed URLs.
 */

const BLOCKED_SCHEMES = new Set([
  'javascript:',
  'data:',
  'file:',
  'vbscript:',
  'blob:',
  'about:',
  'filesystem:',
  'http:',
]);

function stripAndValidateRaw(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Reject ASCII control chars (C0 / DEL) and newlines that could obfuscate schemes in WebViews.
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return null;
    }
  }
  // Explicitly reject protocol-relative URLs (`//evil.example`, `/\evil.example`, `\\evil.example`).
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\') || trimmed.startsWith('\\')) {
    return null;
  }
  return trimmed;
}

function isSafeRelativePath(value: string): boolean {
  if (!value.startsWith('/')) return false;
  if (value.startsWith('//') || value.startsWith('/\\')) return false;
  try {
    const parsed = new URL(value, 'https://imperal.invalid');
    if (parsed.origin !== 'https://imperal.invalid') return false;
    return parsed.pathname.startsWith('/');
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes an external HTTPS URL (for OAuth, Checkout, Portal, or external links).
 * Returns canonical `href` or `null` if rejected.
 */
export function sanitizeExternalHttpsUrl(raw: unknown): string | null {
  const value = stripAndValidateRaw(raw);
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return null;
    if (!parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Validates a declarative link / action navigation URL.
 * Allows: `https://...`, relative `/...` (not `//`), `mailto:...`, `tel:...`.
 * Blocks: `javascript:`, `data:`, `file:`, `http:`, `vbscript:`, `blob:`, `//`, etc.
 */
export function sanitizeLinkUrl(raw: unknown): string | null {
  const value = stripAndValidateRaw(raw);
  if (!value) return null;

  if (isSafeRelativePath(value)) {
    return value;
  }

  try {
    const parsed = new URL(value);
    const proto = parsed.protocol.toLowerCase();
    if (BLOCKED_SCHEMES.has(proto)) return null;
    if (proto === 'https:') {
      return parsed.hostname ? parsed.href : null;
    }
    if (proto === 'mailto:') {
      const addr = value.slice('mailto:'.length).trim();
      return addr.length > 0 ? value : null;
    }
    if (proto === 'tel:') {
      const num = value.slice('tel:'.length).trim();
      return num.length > 0 ? value : null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Validates a media / image / iframe asset URL.
 * Allows only `https://...` and safe relative `/...` paths (no `mailto:`/`tel:`/`data:`/`file:`/`javascript:`).
 */
export function sanitizeMediaUrl(raw: unknown): string | null {
  const value = stripAndValidateRaw(raw);
  if (!value) return null;
  if (isSafeRelativePath(value)) {
    return value;
  }
  return sanitizeExternalHttpsUrl(value);
}

/**
 * Resolves a declarative `open` / `navigate` target into a safe URL to open externally.
 * - `https://`, `mailto:`, `tel:` are returned directly once validated.
 * - Safe relative `/...` paths are resolved against `panelBaseUrl` (which itself must be `https://`).
 * - Everything else (`javascript:`, `data:`, `file:`, `http:`, `//...`) returns `null`.
 */
export function resolveSafeExternalActionUrl(
  raw: unknown,
  panelBaseUrl: string
): string | null {
  const safe = sanitizeLinkUrl(raw);
  if (!safe) return null;
  if (safe.startsWith('/')) {
    const safeBase = sanitizeExternalHttpsUrl(panelBaseUrl);
    if (!safeBase) return null;
    try {
      const resolved = new URL(safe, safeBase);
      return resolved.protocol === 'https:' ? resolved.href : null;
    } catch {
      return null;
    }
  }
  return safe;
}

export function isSafeLinkUrl(raw: unknown): boolean {
  return sanitizeLinkUrl(raw) !== null;
}

export function isSafeExternalHttpsUrl(raw: unknown): boolean {
  return sanitizeExternalHttpsUrl(raw) !== null;
}

export function isSafeMediaUrl(raw: unknown): boolean {
  return sanitizeMediaUrl(raw) !== null;
}
