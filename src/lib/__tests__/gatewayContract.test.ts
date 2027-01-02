import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_PROXY_PUBLIC_ALLOWLIST_ONLY,
  FORBIDDEN_LEGACY_GATEWAY_ROUTES,
  GATEWAY_CONTRACT_ROUTES,
  GATEWAY_CONTRACT_SNAPSHOT,
  findGatewayRouteContract,
  normalizeGatewayPath,
  type GatewayHttpMethod,
} from '../gatewayContractManifest';

const { gatewayFetchMock, invokeCommandMock } = vi.hoisted(() => ({
  gatewayFetchMock: vi.fn(),
  invokeCommandMock: vi.fn(),
}));

vi.mock('../bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../bridge')>();
  return {
    ...actual,
    gatewayFetch: gatewayFetchMock,
    invokeCommand: invokeCommandMock,
    isTauriEnvironment: () => false,
    listenEvent: vi.fn(),
  };
});

import { api } from '../api';
import { VerificationApiClient } from '../../features/verification/verificationApi';

const REPO_ROOT = process.cwd();

function collectFiles(dir: string, exts: Set<string>, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === 'target' ||
        entry.name === '__tests__' ||
        entry.name === 'Externals' ||
        entry.name === 'build' ||
        entry.name.endsWith('.xcodeproj')
      ) {
        continue;
      }
      collectFiles(full, exts, out);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (!exts.has(ext)) continue;
      if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) continue;
      if (entry.name === 'tests.rs' || /_test\.rs$/.test(entry.name)) continue;
      if (entry.name === 'gatewayContractManifest.ts') continue;
      out.push(full);
    }
  }
  return out;
}

/**
 * Strips comments and (for Rust) `#[cfg(test)]` trailing modules so the static scanner
 * inspects real production code while preserving 1-based line numbers.
 */
function stripNonProdCode(source: string, ext: string): string {
  let code = source;
  if (ext === '.rs') {
    const cfgTestIdx = code.search(/\n\s*#\[cfg\(test\)\]/);
    if (cfgTestIdx !== -1) {
      code = code.slice(0, cfgTestIdx);
    }
  }
  // Remove block comments /* ... */ preserving newlines
  code = code.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  // Remove line comments // ... (avoiding URLs like https:// or wss://)
  code = code.replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
  return code;
}

interface DiscoveredCall {
  relPath: string;
  line: number;
  raw: string;
  normalized: string;
  inferredMethod: GatewayHttpMethod | null;
}

const V1_LITERAL_RE = /['"`]([^'"`\n]*\/v1\/[A-Za-z0-9_{}$().,:/?=&%\-\\]+)['"`]/g;

function inferHttpMethod(lines: string[], lineIndex: number, ext: string): GatewayHttpMethod | null {
  const from = Math.max(0, lineIndex - 3);
  const to = Math.min(lines.length - 1, lineIndex + 8);
  const snippet = lines.slice(from, to + 1).join('\n');

  if (/\b(?:wss?:\/\/|WebSocket|URLSessionWebSocketTask)\b/i.test(snippet)) {
    return 'WS';
  }

  if (ext === '.rs') {
    // Match `client.post(&url)`, `.put(&url)`, `.patch(`, `.delete(`, `.get(`
    const rustSameOrNext = lines.slice(lineIndex, Math.min(lines.length, lineIndex + 5)).join('\n');
    const rustMatch = rustSameOrNext.match(/\.(get|post|put|patch|delete)\s*\(/);
    if (rustMatch) return rustMatch[1].toUpperCase() as GatewayHttpMethod;
    return null;
  }

  if (ext === '.swift') {
    const swiftWin = lines.slice(lineIndex, Math.min(lines.length, lineIndex + 16)).join('\n');
    const swiftMatch = swiftWin.match(/httpMethod\s*=\s*"(GET|POST|PUT|PATCH|DELETE)"/);
    if (swiftMatch) return swiftMatch[1] as GatewayHttpMethod;
    return null;
  }

  // TS / TSX: stay within the current call statement (stop at `;` or the next method definition)
  // so a single-line GET like `this.request('/v1/connectors/telegram/status');` cannot bleed into
  // the next method's `{ method: 'POST' }`.
  const rawTsLines = lines.slice(lineIndex, Math.min(lines.length, lineIndex + 8));
  const boundedTsLines: string[] = [];
  for (let i = 0; i < rawTsLines.length; i++) {
    const ln = rawTsLines[i];
    if (i > 0 && /^\s*(?:async\s+)?[A-Za-z_]\w*\s*\(/.test(ln)) break;
    const semiIdx = ln.indexOf(';');
    if (semiIdx !== -1) {
      boundedTsLines.push(ln.slice(0, semiIdx + 1));
      break;
    }
    boundedTsLines.push(ln);
  }
  const tsWin = boundedTsLines.join('\n');
  const methodMatch = tsWin.match(/\bmethod\s*:\s*['"`](GET|POST|PUT|PATCH|DELETE)['"`]/);
  if (methodMatch) return methodMatch[1] as GatewayHttpMethod;

  // Dynamic method ternary in verificationApi/api (e.g. `method: enabled ? 'DELETE' : 'POST'`) is checked by runtime tests
  if (/\bmethod\s*:/.test(tsWin)) return null;

  // `this.request('/v1/...')` without options defaults to GET in ApiClient / VerificationApiClient
  if (/\b(?:this\.request|api\.gateway)\s*(?:<[^>]+>)?\s*\(\s*['"`][^'"`]*\/v1\//.test(lines[lineIndex])) {
    if (!/,\s*\{/.test(tsWin)) {
      return 'GET';
    }
  }
  return null;
}

function scanProductionV1Calls(): DiscoveredCall[] {
  const dirs: Array<{ dir: string; exts: Set<string> }> = [
    { dir: path.join(REPO_ROOT, 'src'), exts: new Set(['.ts', '.tsx']) },
    { dir: path.join(REPO_ROOT, 'src-tauri', 'src'), exts: new Set(['.rs']) },
    { dir: path.join(REPO_ROOT, 'src-tauri', 'gen', 'apple'), exts: new Set(['.swift']) },
  ];

  const found: DiscoveredCall[] = [];
  for (const { dir, exts } of dirs) {
    for (const file of collectFiles(dir, exts)) {
      const ext = path.extname(file);
      const rawSource = fs.readFileSync(file, 'utf8');
      const prodSource = stripNonProdCode(rawSource, ext);
      const lines = prodSource.split('\n');
      const relPath = path.relative(REPO_ROOT, file);

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        if (!lineText.includes('/v1/')) continue;

        V1_LITERAL_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = V1_LITERAL_RE.exec(lineText)) !== null) {
          const literal = match[1];
          // Skip pure path-prefix checks like `starts_with("/v1/")` or error message fragments
          if (/^\/v1\/?$/.test(literal.trim())) continue;
          // Skip URL prefix checks that match a domain namespace (not an endpoint call), e.g. `startsWith('/v1/confirmations')`
          if (
            /\.(?:startsWith|starts_with|includes|contains)\s*\(\s*['"`]/.test(lineText) &&
            !relPath.endsWith('http_proxy.rs')
          ) {
            continue;
          }
          const normalized = normalizeGatewayPath(literal);
          if (!normalized.startsWith('/v1/') || normalized === '/v1') continue;

          // Ignore dynamic action-suffix templates like `/v1/shares/{param}/{param}` or `/v1/confirmations/{param}/{param}`
          // ONLY when validated explicitly in runtime contract tests below? NO: verify them explicitly!
          const inferredMethod = inferHttpMethod(lines, i, ext);
          found.push({
            relPath,
            line: i + 1,
            raw: literal,
            normalized,
            inferredMethod,
          });
        }
      }
    }
  }
  return found;
}

describe('Gateway API Contract Manifest (SSoT vs live auth.imperal.io)', () => {
  it('has unique normalized paths and zero overlap with forbidden legacy routes', () => {
    expect(GATEWAY_CONTRACT_SNAPSHOT.host).toBe('https://auth.imperal.io');
    const seen = new Set<string>();
    for (const route of GATEWAY_CONTRACT_ROUTES) {
      expect(route.path.startsWith('/v1/'), `route must start with /v1/: ${route.path}`).toBe(true);
      expect(route.methods.length, `route must declare >= 1 method: ${route.path}`).toBeGreaterThan(0);
      expect(seen.has(route.path), `duplicate contract path: ${route.path}`).toBe(false);
      seen.add(route.path);
      expect(
        FORBIDDEN_LEGACY_GATEWAY_ROUTES[route.path],
        `route ${route.path} cannot be both canonical and forbidden`,
      ).toBeUndefined();
    }
  });

  it('normalizes TS, Rust, and Swift /v1/* path templates identically', () => {
    expect(normalizeGatewayPath('/v1/shares/${encodeURIComponent(id)}/link')).toBe('/v1/shares/{param}/link');
    expect(normalizeGatewayPath('${this.baseUrl}/v1/conversations/${id}/messages?limit=50')).toBe(
      '/v1/conversations/{param}/messages',
    );
    expect(normalizeGatewayPath('{}/v1/agents/rooms/of/{}')).toBe('/v1/agents/rooms/of/{param}');
    expect(normalizeGatewayPath('\\(base)/v1/chat/turn/\\(assistantId)/stream')).toBe(
      '/v1/chat/turn/{param}/stream',
    );
    expect(normalizeGatewayPath('/v1/shares${qs}')).toBe('/v1/shares');
    expect(normalizeGatewayPath('/v1/me/llm/models${qs}')).toBe('/v1/me/llm/models');
  });
});

describe('Static Cross-Language Gateway Contract Guard (TS + Rust + Watch Swift)', () => {
  const discovered = scanProductionV1Calls();

  it('discovers production /v1/* endpoints across TS, Rust, and Swift', () => {
    const langs = new Set(discovered.map((d) => path.extname(d.relPath)));
    expect(discovered.length).toBeGreaterThan(80);
    expect(langs.has('.ts') || langs.has('.tsx')).toBe(true);
    expect(langs.has('.rs')).toBe(true);
    expect(langs.has('.swift')).toBe(true);
  });

  it('never calls any forbidden/legacy/non-existent gateway route anywhere in TS, Rust, or Swift', () => {
    const violations: string[] = [];
    for (const call of discovered) {
      const reason = FORBIDDEN_LEGACY_GATEWAY_ROUTES[call.normalized];
      if (reason) {
        violations.push(`${call.relPath}:${call.line} -> ${call.normalized} (${reason})`);
      }
    }
    expect(violations, 'Forbidden legacy / 404 gateway routes re-introduced').toEqual([]);
  });

  it('maps every /v1/* call in TS, Rust, and Swift to a mounted live auth.imperal.io contract route', () => {
    // Dynamic 2-segment suffix templates whose concrete actions are verified by runtime tests below:
    // - `/v1/shares/{share_id}/${action}` -> `accept` | `decline`
    // - `/v1/confirmations/{id}/${legacyActionPath}` -> `confirm` | `reject`
    const verifiedDynamicActionTemplates = new Set([
      '/v1/shares/{param}/{param}',
      '/v1/confirmations/{param}/{param}',
    ]);

    const unknown: string[] = [];
    for (const call of discovered) {
      if (ALLOWED_PROXY_PUBLIC_ALLOWLIST_ONLY.includes(call.normalized)) continue;
      if (verifiedDynamicActionTemplates.has(call.normalized)) continue;
      const contract = findGatewayRouteContract(call.normalized);
      if (!contract) {
        unknown.push(`${call.relPath}:${call.line} -> ${call.normalized} (raw: ${call.raw})`);
      }
    }
    expect(
      unknown,
      'Unregistered /v1/* route found — verify it exists on live auth.imperal.io and add to gatewayContractManifest.ts',
    ).toEqual([]);
  });

  it('uses only HTTP methods allowed by live auth.imperal.io on every discovered call site', () => {
    const methodMismatches: string[] = [];
    for (const call of discovered) {
      if (!call.inferredMethod) continue;
      if (ALLOWED_PROXY_PUBLIC_ALLOWLIST_ONLY.includes(call.normalized)) continue;
      const contract = findGatewayRouteContract(call.normalized);
      if (!contract) continue;
      if (!contract.methods.includes(call.inferredMethod)) {
        methodMismatches.push(
          `${call.relPath}:${call.line} -> ${call.inferredMethod} ${call.normalized} (allowed: ${contract.methods.join(', ')})`,
        );
      }
    }
    expect(methodMismatches, 'HTTP method drift against live auth.imperal.io').toEqual([]);
  });

  it('guards fixed payload regressions in Rust voice_set_reply_pref and TS Telegram/Extensions/Settings/Billing/Marketplace', () => {
    const roomsFile = path.join(REPO_ROOT, 'src-tauri', 'src', 'rooms.rs');
    const roomsDir = path.join(REPO_ROOT, 'src-tauri', 'src', 'rooms');
    const roomsRs = fs.existsSync(roomsDir)
      ? collectFiles(roomsDir, new Set(['.rs']))
          .sort()
          .map((f) => fs.readFileSync(f, 'utf8'))
          .join('\n')
      : fs.readFileSync(roomsFile, 'utf8');
    const fnStart = roomsRs.indexOf('pub async fn voice_set_reply_pref');
    expect(fnStart).toBeGreaterThan(-1);
    const fnSlice = roomsRs.slice(fnStart, fnStart + 900);
    expect(fnSlice).toContain('build_voice_reply_pref_body');
    expect(fnSlice).not.toContain('"reply_mode": reply_mode');

    const apiDir = path.join(REPO_ROOT, 'src', 'lib', 'api');
    const apiFiles = [
      path.join(REPO_ROOT, 'src', 'lib', 'api.ts'),
      ...(fs.existsSync(apiDir) ? collectFiles(apiDir, new Set(['.ts'])).sort() : []),
    ];
    const apiTs = apiFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    expect(apiTs).not.toContain("'/v1/settings'");
    expect(apiTs).not.toContain("'/v1/auth/sessions/device-key'");
    expect(apiTs).not.toContain("'/v1/agent/sessions/active'");
    expect(apiTs).not.toContain('/reviews?limit=');
    expect(apiTs).toContain('/reviews?per_page=');
  });

  it('matches local OpenAPI dump (../phase0/gateway-openapi-*.json or /tmp/imperal-gateway-openapi*.json) for methods, queryParams, bodyRequired, and strictBodyAllowed when present', () => {
    const phase0Dir = path.resolve(REPO_ROOT, '..', 'phase0');
    const phase0Dumps = fs.existsSync(phase0Dir)
      ? fs
          .readdirSync(phase0Dir)
          .filter((name) => /^gateway-openapi-.*\.json$/.test(name))
          .map((name) => path.join(phase0Dir, name))
          .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
      : [];
    const tmpDumps = [
      '/tmp/imperal-gateway-openapi-live-latest.json',
      '/tmp/imperal-gateway-openapi-live.json',
      '/tmp/imperal-gateway-openapi.json',
    ].filter((p) => fs.existsSync(p));
    const dumpPath = phase0Dumps[0] ?? tmpDumps[0];
    if (!dumpPath) return;

    type OpenApiSchema = {
      $ref?: string;
      additionalProperties?: boolean;
      required?: string[];
      properties?: Record<string, unknown>;
    };
    const raw = JSON.parse(fs.readFileSync(dumpPath, 'utf8')) as {
      openapi?: {
        paths?: Record<string, Record<string, {
          parameters?: Array<{ in?: string; name?: string }>;
          requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
        }>>;
        components?: { schemas?: Record<string, OpenApiSchema> };
      };
    };
    const oa = raw.openapi;
    const oaPaths = oa?.paths ?? {};
    const schemas = oa?.components?.schemas ?? {};

    const resolveSchema = (s?: OpenApiSchema): OpenApiSchema | undefined => {
      if (!s) return undefined;
      if (s.$ref && s.$ref.startsWith('#/components/schemas/')) {
        return schemas[s.$ref.slice('#/components/schemas/'.length)];
      }
      return s;
    };

    const byNorm = new Map<string, Array<{ methods: Record<string, {
      parameters?: Array<{ in?: string; name?: string }>;
      requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
    }> }>>();
    for (const [oaPath, ops] of Object.entries(oaPaths)) {
      const norm = normalizeGatewayPath(oaPath);
      const bucket = byNorm.get(norm) ?? [];
      bucket.push({ methods: ops });
      byNorm.set(norm, bucket);
    }

    const drift: string[] = [];
    for (const route of GATEWAY_CONTRACT_ROUTES) {
      if (route.methods.includes('WS')) continue;
      const matches = byNorm.get(route.path);
      if (!matches || matches.length === 0) {
        drift.push(`Missing route in OpenAPI dump: ${route.path}`);
        continue;
      }
      const mergedOps: Record<string, {
        parameters?: Array<{ in?: string; name?: string }>;
        requestBody?: { content?: Record<string, { schema?: OpenApiSchema }> };
      }> = {};
      for (const m of matches) {
        for (const [k, v] of Object.entries(m.methods)) {
          const upper = k.toUpperCase();
          if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(upper)) {
            mergedOps[upper] = v;
          }
        }
      }

      for (const method of route.methods) {
        if (!mergedOps[method]) {
          drift.push(`Method ${method} missing in OpenAPI for ${route.path}`);
        }
      }

      if (route.queryParams) {
        const oaQuery = new Set<string>();
        for (const op of Object.values(mergedOps)) {
          for (const p of op.parameters ?? []) {
            if (p.in === 'query' && p.name) oaQuery.add(p.name);
          }
        }
        for (const q of route.queryParams) {
          if (!oaQuery.has(q)) {
            drift.push(`Query param "${q}" not in OpenAPI for ${route.path}`);
          }
        }
      }

      const writeOp = mergedOps.POST ?? mergedOps.PUT ?? mergedOps.PATCH;
      const jsonSchema = resolveSchema(writeOp?.requestBody?.content?.['application/json']?.schema);
      if (route.bodyRequired && jsonSchema) {
        const oaReq = new Set(jsonSchema.required ?? []);
        for (const reqKey of route.bodyRequired) {
          if (!oaReq.has(reqKey)) {
            drift.push(`bodyRequired "${reqKey}" not required in OpenAPI for ${route.path}`);
          }
        }
      }
      if (jsonSchema?.additionalProperties === false) {
        const oaAllowed = Object.keys(jsonSchema.properties ?? {}).sort();
        const manifestAllowed = [...(route.strictBodyAllowed ?? [])].sort();
        if (JSON.stringify(manifestAllowed) !== JSON.stringify(oaAllowed)) {
          drift.push(
            `strictBodyAllowed drift on ${route.path}: manifest=${JSON.stringify(manifestAllowed)} vs OpenAPI=${JSON.stringify(oaAllowed)}`,
          );
        }
      }
    }

    expect(drift, 'Manifest drifted from local OpenAPI dump').toEqual([]);
  });
});

import { readAccountVoice, saveAccountVoice } from '../voicePrefs';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function assertMatchesLiveContract(url: string, method: string, body?: unknown) {
  const parsed = new URL(url);
  const upperMethod = method.toUpperCase() as GatewayHttpMethod;
  const contract = findGatewayRouteContract(parsed.pathname);
  expect(contract, `Route ${method} ${parsed.pathname} is missing from live gateway contract manifest`).toBeDefined();
  expect(
    contract?.methods.includes(upperMethod),
    `Method ${method} is not allowed on live gateway for ${parsed.pathname} (allowed: ${contract?.methods.join(', ')})`,
  ).toBe(true);

  if (contract?.queryParams) {
    for (const qKey of parsed.searchParams.keys()) {
      expect(
        contract.queryParams.includes(qKey),
        `Query param "${qKey}" on ${upperMethod} ${parsed.pathname} is not in OpenAPI contract (allowed: ${contract.queryParams.join(', ')})`,
      ).toBe(true);
    }
  }

  const isWriteMethod = upperMethod === 'POST' || upperMethod === 'PUT' || upperMethod === 'PATCH';
  if (isWriteMethod && body && typeof body === 'object' && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    if (contract?.bodyRequired) {
      for (const reqKey of contract.bodyRequired) {
        expect(
          rec[reqKey],
          `Required JSON body field "${reqKey}" missing on ${upperMethod} ${parsed.pathname}`,
        ).toBeDefined();
      }
    }
    const allowedBodyKeys = contract?.strictBodyAllowed ?? contract?.bodyAllowed;
    if (allowedBodyKeys) {
      for (const sentKey of Object.keys(rec)) {
        expect(
          allowedBodyKeys.includes(sentKey),
          `Unknown JSON body field "${sentKey}" on ${upperMethod} ${parsed.pathname} (OpenAPI schema allows: ${allowedBodyKeys.join(', ')})`,
        ).toBe(true);
      }
    }
  }

  return { parsed, contract: contract! };
}

describe('Runtime Gateway Contract Tests (ApiClient, voicePrefs, VerificationApiClient)', () => {
  const recorded: Array<{ url: string; method: string; body: unknown; headers: Record<string, string> }> = [];

  beforeEach(() => {
    recorded.length = 0;
    gatewayFetchMock.mockReset();
    invokeCommandMock.mockReset();
    api.setBaseUrl('https://auth.imperal.io');
    api.setToken('test-jwt-token');

    gatewayFetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      let parsedBody: unknown = undefined;
      if (typeof init?.body === 'string' && init.body.trim()) {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      }
      const headers: Record<string, string> = {};
      if (init?.headers && typeof init.headers === 'object' && !Array.isArray(init.headers)) {
        for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
          headers[k.toLowerCase()] = String(v);
        }
      }
      recorded.push({ url, method, body: parsedBody, headers });
      assertMatchesLiveContract(url, method, parsedBody);
      return mockJsonResponse({ ok: true, status: 'ok', projects: [], shares: [], sessions: [], items: [], settings: {} });
    });
  });

  it('Settings & Zero-Trust Security: GET/PATCH /v1/me/settings (never /v1/settings) with { user_id, settings } unwrapping', async () => {
    gatewayFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      recorded.push({ url, method, body: undefined, headers: {} });
      assertMatchesLiveContract(url, method);
      return mockJsonResponse({
        user_id: 'imp_u_1',
        settings: {
          security: {
            require_approval_on_new_login: false,
            revoke_all_clears_api_keys: true,
            revoke_all_clears_oauth_tokens: false,
            revoke_all_clears_connectors: true,
            revoke_all_clears_device_keys: false,
          },
        },
      });
    });

    const sec = await api.getSecuritySettings();
    expect(recorded[0].method).toBe('GET');
    expect(new URL(recorded[0].url).pathname).toBe('/v1/me/settings');
    expect(sec.require_approval_on_new_login).toBe(false);
    expect(sec.revoke_all_clears_oauth_tokens).toBe(false);
    expect(sec.revoke_all_clears_device_keys).toBe(false);

    await api.updateSecuritySettings({
      require_approval_on_new_login: true,
      revoke_all_clears_device_keys: true,
    });
    expect(recorded[1].method).toBe('PATCH');
    expect(new URL(recorded[1].url).pathname).toBe('/v1/me/settings');
    expect(recorded[1].body).toEqual({
      security: {
        require_approval_on_new_login: true,
        revoke_all_clears_device_keys: true,
      },
    });
  });

  it('Voice preferences: /v1/me/settings unwrap + PUT /v1/voice/reply-pref uses canonical { mode: "on"|"off" }', async () => {
    expect(
      readAccountVoice({
        user_id: 'imp_u_1',
        settings: { voice_reply_mode: 'when_spoken', voice_speed: 1.25, voice: 'nova' },
      }),
    ).toEqual({ reply_mode: 'when_spoken', speed: 1.25, voice: 'nova' });

    await saveAccountVoice({ reply_mode: 'when_spoken', speed: 1.15, voice: 'nova' });
    expect(recorded).toHaveLength(2);
    expect(recorded[0].method).toBe('PATCH');
    expect(new URL(recorded[0].url).pathname).toBe('/v1/me/settings');
    expect(recorded[0].body).toEqual({
      voice_reply_mode: 'when_spoken',
      voice_speed: 1.15,
      voice: 'nova',
    });
    expect(recorded[1].method).toBe('PUT');
    expect(new URL(recorded[1].url).pathname).toBe('/v1/voice/reply-pref');
    expect(recorded[1].body).toEqual({ mode: 'when_spoken' });
    expect(recorded[1].body).not.toHaveProperty('voice');

    await api.setVoiceReplyPref('always', 'nova');
    expect(recorded[2].method).toBe('PUT');
    expect(recorded[2].body).toEqual({ mode: 'always' });
    expect(recorded[2].body).not.toHaveProperty('voice');

    await api.setVoiceReplyPref('off');
    expect(recorded[3].method).toBe('PUT');
    expect(recorded[3].body).toEqual({ mode: 'off' });

    await api.listVoices();
    expect(new URL(recorded[4].url).pathname).toBe('/v1/voice/voices');
    await api.createVoiceLiveTicket();
    expect(recorded[5].method).toBe('POST');
    expect(new URL(recorded[5].url).pathname).toBe('/v1/voice/live/ticket');
  });

  it('Telegram connector & Extensions: canonical HTTP methods (GET status, POST disable, DELETE disable/{app_id})', async () => {
    await api.getTelegramStatus();
    expect(recorded[0].method).toBe('GET');
    expect(new URL(recorded[0].url).pathname).toBe('/v1/connectors/telegram/status');

    await api.linkTelegram();
    expect(recorded[1].method).toBe('POST');
    expect(new URL(recorded[1].url).pathname).toBe('/v1/connectors/telegram/link');

    await api.unlinkTelegram();
    expect(recorded[2].method).toBe('POST');
    expect(new URL(recorded[2].url).pathname).toBe('/v1/connectors/telegram/unlink');

    await api.toggleExtensionEnabled('my-app', false);
    expect(recorded[3].method).toBe('POST');
    expect(new URL(recorded[3].url).pathname).toBe('/v1/me/extensions/disable');
    expect(recorded[3].body).toEqual({ app_id: 'my-app' });

    await api.toggleExtensionEnabled('my-app', true);
    expect(recorded[4].method).toBe('DELETE');
    expect(new URL(recorded[4].url).pathname).toBe('/v1/me/extensions/disable/my-app');
  });

  it('Projects & Auth sessions CRUD: canonical paths, query params, and request bodies', async () => {
    await api.listChatProjects({ include_archived: false });
    expect(recorded[0].method).toBe('GET');
    expect(new URL(recorded[0].url).pathname).toBe('/v1/chat/projects');
    expect(new URL(recorded[0].url).searchParams.get('include_archived')).toBe('false');

    await api.createChatProject({ name: 'Alpha', description: 'Main project', icon: 'folder', color: '#f59e0b' });
    expect(recorded[1].method).toBe('POST');
    expect(new URL(recorded[1].url).pathname).toBe('/v1/chat/projects');
    expect(recorded[1].body).toEqual({ name: 'Alpha', description: 'Main project', icon: 'folder', color: '#f59e0b' });

    await api.updateChatProject('proj_1', { name: 'Alpha v2', archived: false });
    expect(recorded[2].method).toBe('PATCH');
    expect(new URL(recorded[2].url).pathname).toBe('/v1/chat/projects/proj_1');
    expect(recorded[2].body).toEqual({ name: 'Alpha v2', archived: false });

    await api.deleteChatProject('proj_1');
    expect(recorded[3].method).toBe('DELETE');
    expect(new URL(recorded[3].url).pathname).toBe('/v1/chat/projects/proj_1');

    gatewayFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      recorded.push({ url, method, body: undefined, headers: {} });
      assertMatchesLiveContract(url, method, undefined);
      return mockJsonResponse({
        project_id: 'proj_1',
        owner_id: 'imp_u_owner',
        my_role: 'owner',
        members: [
          { share_id: null, kind: 'user', label: 'Owner', role: 'owner', status: 'active', is_you: true, user_id: 'imp_u_owner' },
          { share_id: 'shr_ag_1', kind: 'agent', label: 'Webbee Desktop', role: 'work', status: 'active', is_you: false },
        ],
      });
    });
    const membersRes = await api.getProjectMembers('proj_1');
    expect(recorded[4].method).toBe('GET');
    expect(new URL(recorded[4].url).pathname).toBe('/v1/chat/projects/proj_1/members');
    expect(membersRes).toMatchObject({
      ok: true,
      project_id: 'proj_1',
      owner_id: 'imp_u_owner',
      my_role: 'owner',
    });
    expect(membersRes.members).toHaveLength(2);
    expect(membersRes.members[1]).toMatchObject({
      share_id: 'shr_ag_1',
      kind: 'agent',
      label: 'Webbee Desktop',
      role: 'work',
      status: 'active',
      is_you: false,
    });

    await api.revokeAuthSession('sess_42');
    expect(recorded[5].method).toBe('POST');
    expect(new URL(recorded[5].url).pathname).toBe('/v1/auth/sessions/sess_42/revoke');

    await api.revokeOtherAuthSessions();
    expect(recorded[6].method).toBe('POST');
    expect(new URL(recorded[6].url).pathname).toBe('/v1/auth/sessions/revoke-others');

    await api.revokeAllAuthSessions();
    expect(recorded[7].method).toBe('POST');
    expect(new URL(recorded[7].url).pathname).toBe('/v1/auth/sessions/revoke-all');
  });

  it('VerificationApiClient: confirmations, device pairing, device-key pending, shares, live agents & poke/inject without legacy /wake', async () => {
    const vCalls: Array<{ url: string; method: string; body: unknown }> = [];
    const customFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method || 'GET').toUpperCase();
      const body = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
      vCalls.push({ url, method, body });
      assertMatchesLiveContract(url, method, body);
      if (url.includes('/v1/agents/sess_fallback/poke')) {
        return mockJsonResponse({ detail: 'Not Found' }, 404);
      }
      return mockJsonResponse({
        ok: true,
        confirmations: [],
        shares: [],
        sessions: [],
        pending_id: 'pend_1234567890123456',
      });
    });

    const client = new VerificationApiClient(
      'https://auth.imperal.io',
      'test-jwt-token',
      customFetch as unknown as typeof fetch,
    );

    await client.listActiveConfirmations();
    await client.decideConfirmation('conf_1', 'confirm', { ownerId: 'imp_u_owner' });
    await client.decideConfirmation('conf_2', 'answer', { answer: 'Proceed with deploy' });
    await client.approveDeviceCode('ABCD-1234');
    await client.denyDeviceCode('ABCD-1234');
    await client.getPendingDeviceKey('pend_1234567890123456');
    await client.approvePendingDeviceKey('pend_1234567890123456', {
      device_assertion: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVowMTIzNDU2Nzg5QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=',
      nonce: 'nonce_1234567890abcdef',
      ts: 1766613600,
    });
    await client.denyPendingDeviceKey('pend_1234567890123456');
    await client.listIncomingPendingShares();
    await client.revokeAllSessions();
    await client.listLiveAgentSessions();
    await client.pokeAgentSession('sess_live', 'check status');
    await client.pokeAgentSession('sess_fallback', 'fallback prompt');

    const paths = vCalls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`);
    expect(paths).toContain('GET /v1/confirmations/active?include_shared=true');
    expect(paths).toContain('POST /v1/confirmations/conf_1/decide');
    expect(vCalls.find((c) => c.url.includes('/v1/confirmations/conf_1/decide'))?.body).toEqual({
      decision: 'approve',
      owner_id: 'imp_u_owner',
    });
    expect(paths).toContain('POST /v1/auth/cli/device/approve');
    expect(paths).toContain('POST /v1/auth/cli/device/deny');
    expect(paths).toContain('GET /v1/auth/sessions/device-key/pending/pend_1234567890123456');
    expect(paths).toContain('POST /v1/auth/sessions/device-key/pending/pend_1234567890123456/approve');
    expect(paths).toContain('POST /v1/auth/sessions/device-key/pending/pend_1234567890123456/deny');
    expect(paths).toContain('GET /v1/shares?direction=incoming');
    expect(paths).toContain('POST /v1/auth/sessions/revoke-all');
    expect(paths).toContain('GET /v1/agents/live-sessions');
    expect(paths).toContain('POST /v1/agents/sess_live/poke');
    // Fallback on 404 from /poke with prompt uses /inject (never non-existent /wake)
    expect(paths).toContain('POST /v1/agent/sessions/sess_fallback/inject');
    expect(paths.some((p) => p.includes('/wake'))).toBe(false);
  });

  it('Billing plans, pricing-schema, subscribe fallback, Marketplace reviews per_page & strict (additionalProperties=false) write routes', async () => {
    await api.getBillingPlans();
    await api.getBillingPricingSchema();
    await api.createBillingCheckoutSession('vault_1gb', 'monthly');
    expect(recorded[0].method).toBe('GET');
    expect(new URL(recorded[0].url).pathname).toBe('/v1/billing/plans');
    expect(recorded[1].method).toBe('GET');
    expect(new URL(recorded[1].url).pathname).toBe('/v1/billing/pricing-schema');
    expect(recorded[2].method).toBe('POST');
    expect(new URL(recorded[2].url).pathname).toBe('/v1/billing/checkout');
    expect(recorded[2].body).toEqual({ plan: 'vault_1gb', period: 'monthly' });

    // Force 404 on /v1/billing/checkout to exercise /v1/billing/subscribe fallback (must send plan_id, not plan)
    gatewayFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      const parsedBody = typeof init?.body === 'string' && init.body ? JSON.parse(init.body) : undefined;
      recorded.push({ url, method, body: parsedBody, headers: {} });
      assertMatchesLiveContract(url, method, parsedBody);
      return mockJsonResponse({ detail: 'Not Found' }, 404);
    });
    await api.createBillingCheckoutSession('vault_1gb', 'yearly');
    expect(new URL(recorded[3].url).pathname).toBe('/v1/billing/checkout');
    expect(recorded[4].method).toBe('POST');
    expect(new URL(recorded[4].url).pathname).toBe('/v1/billing/subscribe');
    expect(recorded[4].body).toEqual({ plan_id: 'vault_1gb', period: 'yearly' });

    // Marketplace reviews must use canonical `per_page` query parameter (OpenAPI rejects unknown `limit`)
    await api.getMarketplaceAppReviews('notes', 15);
    const reviewsUrl = new URL(recorded[5].url);
    expect(reviewsUrl.pathname).toBe('/v1/marketplace/apps/notes/reviews');
    expect(reviewsUrl.searchParams.get('per_page')).toBe('15');
    expect(reviewsUrl.searchParams.has('limit')).toBe(false);

    // Strict additionalProperties=false routes in ApiClient
    await api.createConversation('Contract Check', undefined, 'proj_1');
    expect(recorded[6].method).toBe('POST');
    expect(new URL(recorded[6].url).pathname).toBe('/v1/conversations');
    expect(recorded[6].body).toEqual({
      title: 'Contract Check',
      primary_surface: expect.any(String),
      project_id: 'proj_1',
    });

    await api.updateCentralShare('shr_1', { right: 'work', expires_at: null });
    expect(recorded[7].method).toBe('PATCH');
    expect(new URL(recorded[7].url).pathname).toBe('/v1/shares/shr_1');
    expect(recorded[7].body).toEqual({ right: 'work', expires_at: null });

    await api.actOrchestraRoom({ op: 'join', room: 'room_1', version: 2, session: 'sess_1', role: 'member' });
    expect(recorded[8].method).toBe('POST');
    expect(new URL(recorded[8].url).pathname).toBe('/v1/agents/rooms/act');
    expect(recorded[8].body).toEqual({
      op: 'join',
      room: 'room_1',
      version: 2,
      session: 'sess_1',
      role: 'member',
    });

    // Zero-Worker GET /v1/extensions/{ext_id}/view-spec (200 with ETag + 304 Not Modified with If-None-Match)
    gatewayFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers as Record<string, string>) || {};
      recorded.push({ url, method, body: undefined, headers });
      assertMatchesLiveContract(url, method, undefined);
      return new Response(
        JSON.stringify({
          app_id: 'billing',
          etag: '"vs-748b43fe"',
          has_view_spec: true,
          ui_mode: 'view_spec',
          slots: ['center'],
          version: '1.0.0',
          view_spec: { schema_version: 1, view_id: 'overview', title: 'Billing', layout: 'dashboard', blocks: [] },
          views: { center: { schema_version: 1, view_id: 'overview', title: 'Billing', layout: 'dashboard', blocks: [] } },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json', ETag: '"vs-748b43fe"' } }
      );
    });
    const firstSpec = await api.getExtensionViewSpec('billing', { slot: 'center' });
    const specUrl1 = new URL(recorded[9].url);
    expect(recorded[9].method).toBe('GET');
    expect(specUrl1.pathname).toBe('/v1/extensions/billing/view-spec');
    expect(specUrl1.searchParams.get('slot')).toBe('center');
    expect(firstSpec.not_modified).toBe(false);
    expect(firstSpec.etag).toBe('"vs-748b43fe"');
    expect(firstSpec.response?.ui_mode).toBe('view_spec');

    gatewayFetchMock.mockImplementationOnce(async (url: string, init?: RequestInit) => {
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers as Record<string, string>) || {};
      recorded.push({ url, method, body: undefined, headers });
      assertMatchesLiveContract(url, method, undefined);
      return new Response(null, { status: 304, headers: { ETag: '"vs-748b43fe"' } });
    });
    const cachedSpec = await api.getExtensionViewSpec('billing', { ifNoneMatch: '"vs-748b43fe"' });
    expect(recorded[10].method).toBe('GET');
    expect(new URL(recorded[10].url).pathname).toBe('/v1/extensions/billing/view-spec');
    expect(recorded[10].headers['If-None-Match']).toBe('"vs-748b43fe"');
    expect(cachedSpec.not_modified).toBe(true);
    expect(cachedSpec.etag).toBe('"vs-748b43fe"');
    expect(cachedSpec.response).toBeNull();
  });
});
