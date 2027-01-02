/**
 * Canonical Imperal Gateway API contract manifest for `webbee-ios` (TS, Rust, Watch Swift).
 *
 * SSoT snapshot synchronized strictly with Master's final Variant B OpenAPI contract
 * (`sha256=e0d40510dd16`, 439 paths / 522 routes, Realtime Chat Sync v1 + Coworking & Sharing v2 + Variant B + Blocks 1–7).
 *
 * Every `/v1/*` endpoint invoked anywhere in `src/`, `src-tauri/src/`, or
 * `src-tauri/gen/apple/` MUST exist in `GATEWAY_CONTRACT_ROUTES` with a matching
 * HTTP method, and MUST NEVER appear in `FORBIDDEN_LEGACY_GATEWAY_ROUTES`.
 *
 * Enforced automatically on every `pnpm test` via `src/lib/__tests__/gatewayContract.test.ts`.
 */

export type GatewayHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'WS';

export interface GatewayRouteContract {
  /** Normalized route path with `{param}` placeholders, e.g. `/v1/shares/{param}`. */
  path: string;
  /** Exact HTTP methods (or `WS`) mounted on live `auth.imperal.io`. */
  methods: readonly GatewayHttpMethod[];
  /** Gateway router source file (from live release audit). */
  gatewayModule: string;
  /** Optional canonical JSON request body required keys (from OpenAPI schema). */
  bodyRequired?: readonly string[];
  /** Optional canonical JSON request body allowed keys (from OpenAPI schema properties). */
  bodyAllowed?: readonly string[];
  /** Optional strict (`additionalProperties: false`) allowed JSON request body keys. */
  strictBodyAllowed?: readonly string[];
  /** Optional canonical query parameters (from OpenAPI schema). */
  queryParams?: readonly string[];
}

export const GATEWAY_CONTRACT_SNAPSHOT = {
  host: 'https://auth.imperal.io',
  release: '2026-12-26_realtime-chat-sync-v1',
  auditedAt: '2026-12-26',
  openApiSha256: 'e0d40510dd166fdd30500a9bc66399261d156aa19a11104a30081e4cde777c5c',
  pathCount: 439,
  routeCount: 522,
} as const;

/**
 * Endpoints that previously caused 404/drift or do NOT exist on live `auth.imperal.io`.
 * Any re-introduction anywhere in TS, Rust, or Swift production code fails CI immediately.
 */
export const FORBIDDEN_LEGACY_GATEWAY_ROUTES: Readonly<Record<string, string>> = {
  '/v1/settings': 'Does not exist (404) on live gateway; use canonical GET/PATCH /v1/me/settings (with `{ security: ... }` for Zero-Trust settings).',
  '/v1/auth/sessions/device-key': 'Does not exist (404) on live gateway; use canonical /v1/auth/sessions/current/device-key + /challenge flow.',
  '/v1/auth/cli/device/code': 'Returns HTTP 405 on live gateway; use canonical POST /v1/auth/cli/device/authorize.',
  '/v1/agent/sessions/{param}/message': 'Does not exist (404) on live gateway; use POST /v1/agents/{id}/poke or /v1/agent/sessions/{id}/inject.',
  '/v1/agents/{param}/passport': 'Does not exist (404) on live gateway.',
};

/**
 * Non-client allowlist entries in `src-tauri/src/http_proxy.rs` (`is_public_auth_path`)
 * kept strictly for backward-compatible unauthenticated proxy pass-through checks.
 */
export const ALLOWED_PROXY_PUBLIC_ALLOWLIST_ONLY: readonly string[] = [];

/**
 * Concrete static instantiations of parametric routes used in client code.
 * Example: `/v1/extensions/file-reader/call` is a concrete call to `/v1/extensions/{param}/call`.
 */
export const STATIC_PARAM_ROUTE_ALIASES: Readonly<Record<string, string>> = {
  '/v1/extensions/file-reader/call': '/v1/extensions/{param}/call',
  '/v1/confirmations/{param}/{param}': '/v1/confirmations/{param}/confirm',
  '/v1/shares/{param}/{param}': '/v1/shares/{param}/accept',
};

/**
 * Complete canonical registry of every `/v1/*` route mounted on live `auth.imperal.io`
 * that `webbee-ios` (iOS WebView TS, Tauri Rust, Apple Watch Swift) depends on.
 */
export const GATEWAY_CONTRACT_ROUTES: readonly GatewayRouteContract[] = [
  // ─── Auth, Zero-Trust Login, Device Flow, Sessions & Device Keys ───────────
  { path: '/v1/auth/.well-known/auth-config', methods: ['GET'], gatewayModule: 'app/auth/router.py' },
  { path: '/v1/auth/login', methods: ['POST'], gatewayModule: 'app/auth/router.py', bodyRequired: ['email', 'password'] },
  { path: '/v1/auth/login/poll', methods: ['POST'], gatewayModule: 'app/auth/router.py', bodyRequired: ['approval_token'] },
  { path: '/v1/auth/register', methods: ['POST'], gatewayModule: 'app/auth/router.py' },
  { path: '/v1/auth/forgot-password', methods: ['POST'], gatewayModule: 'app/auth/router.py' },
  { path: '/v1/auth/refresh', methods: ['POST'], gatewayModule: 'app/auth/router.py', bodyRequired: ['refresh_token'] },
  { path: '/v1/auth/logout', methods: ['POST'], gatewayModule: 'app/auth/router.py', bodyRequired: ['refresh_token'] },
  { path: '/v1/auth/me', methods: ['GET'], gatewayModule: 'app/auth/router.py' },
  { path: '/v1/auth/sessions', methods: ['GET'], gatewayModule: 'app/auth/sessions_router.py' },
  { path: '/v1/auth/sessions/{param}/revoke', methods: ['POST'], gatewayModule: 'app/auth/sessions_router.py' },
  { path: '/v1/auth/sessions/revoke-others', methods: ['POST'], gatewayModule: 'app/auth/sessions_router.py' },
  { path: '/v1/auth/sessions/revoke-all', methods: ['POST'], gatewayModule: 'app/auth/sessions_router.py' },
  {
    path: '/v1/auth/sessions/current/device-key',
    methods: ['GET', 'POST', 'DELETE'],
    gatewayModule: 'app/auth/device_keys.py',
    bodyRequired: ['challenge', 'device_name', 'key_kind', 'proof', 'public_key'],
    strictBodyAllowed: ['challenge', 'device_name', 'key_kind', 'proof', 'public_key'],
  },
  { path: '/v1/auth/sessions/current/device-key/challenge', methods: ['POST'], gatewayModule: 'app/auth/device_keys.py' },
  { path: '/v1/auth/sessions/device-key/pending/{param}', methods: ['GET'], gatewayModule: 'app/auth/device_keys.py' },
  {
    path: '/v1/auth/sessions/device-key/pending/{param}/approve',
    methods: ['POST'],
    gatewayModule: 'app/auth/device_keys.py',
    strictBodyAllowed: ['device_assertion', 'device_nonce', 'device_ts'],
  },
  { path: '/v1/auth/sessions/device-key/pending/{param}/deny', methods: ['POST'], gatewayModule: 'app/auth/device_keys.py' },
  { path: '/v1/auth/cli/device/authorize', methods: ['POST'], gatewayModule: 'app/auth/device_router.py', bodyRequired: ['code_challenge'] },
  { path: '/v1/auth/cli/device/token', methods: ['POST'], gatewayModule: 'app/auth/device_router.py', bodyRequired: ['code_verifier', 'device_code'] },
  { path: '/v1/auth/cli/device/approve', methods: ['POST'], gatewayModule: 'app/auth/device_router.py', bodyRequired: ['user_code'] },
  { path: '/v1/auth/cli/device/deny', methods: ['POST'], gatewayModule: 'app/auth/device_router.py', bodyRequired: ['user_code'] },
  { path: '/v1/auth/cli/device/requests', methods: ['GET'], gatewayModule: 'app/auth/device_router.py' },
  { path: '/v1/auth/cli/device/requests/{param}/approve', methods: ['POST'], gatewayModule: 'app/auth/device_router.py' },
  { path: '/v1/auth/cli/device/requests/{param}/deny', methods: ['POST'], gatewayModule: 'app/auth/device_router.py' },
  { path: '/v1/auth/cli/device/{param}', methods: ['GET'], gatewayModule: 'app/auth/device_router.py' },

  // ─── Conversations, Chat & Projects ────────────────────────────────────────
  {
    path: '/v1/conversations',
    methods: ['GET', 'POST'],
    gatewayModule: 'app/conversations/router.py',
    queryParams: ['limit', 'include_archived', 'project_id', 'owner_id'],
    strictBodyAllowed: ['owner_id', 'primary_surface', 'project_id', 'title'],
  },
  { path: '/v1/conversations/shared', methods: ['GET'], gatewayModule: 'app/conversations/router.py', queryParams: ['limit'] },
  { path: '/v1/conversations/{param}', methods: ['PATCH', 'DELETE'], gatewayModule: 'app/conversations/router.py' },
  { path: '/v1/conversations/{param}/activate', methods: ['POST'], gatewayModule: 'app/conversations/router.py' },
  {
    path: '/v1/conversations/{param}/control',
    methods: ['POST'],
    gatewayModule: 'app/conversations/router.py',
    queryParams: ['owner_id'],
    bodyRequired: ['action'],
    strictBodyAllowed: ['action', 'client_msg_id', 'mode', 'owner_id', 'surface', 'text', 'turn_id'],
  },
  {
    path: '/v1/conversations/{param}/steer',
    methods: ['POST'],
    gatewayModule: 'app/conversations/router.py',
    queryParams: ['owner_id'],
    bodyRequired: ['text'],
    bodyAllowed: ['client_msg_id', 'owner_id', 'surface', 'text'],
  },
  {
    path: '/v1/conversations/{param}/events',
    methods: ['GET'],
    gatewayModule: 'app/conversations/router.py',
    queryParams: ['after', 'owner_id'],
  },
  {
    path: '/v1/conversations/{param}/messages',
    methods: ['GET'],
    gatewayModule: 'app/conversations/router.py',
    queryParams: ['limit', 'before_seq', 'after_seq', 'owner_id'],
  },
  { path: '/v1/chat/messages', methods: ['GET'], gatewayModule: 'app/chat/router.py', queryParams: ['limit', 'after_ts', 'include_apps'] },
  {
    path: '/v1/chat/send',
    methods: ['POST'],
    gatewayModule: 'app/chat/router.py',
    bodyRequired: ['text'],
    bodyAllowed: [
      'attachments',
      'client_msg_id',
      'conversation_id',
      'ext_id',
      'owner_id',
      'surface',
      'text',
      'voice_mode',
    ],
  },
  { path: '/v1/chat/stop', methods: ['POST'], gatewayModule: 'app/chat/router.py', bodyRequired: ['assistant_message_id'] },
  { path: '/v1/chat/turn/{param}/live', methods: ['GET'], gatewayModule: 'app/chat/router.py', queryParams: ['after'] },
  { path: '/v1/chat/turn/{param}/stream', methods: ['GET'], gatewayModule: 'app/chat/router.py', queryParams: ['after'] },
  {
    path: '/v1/chat/projects',
    methods: ['GET', 'POST'],
    gatewayModule: 'app/collab/router.py',
    queryParams: ['include_archived'],
    bodyRequired: ['name'],
    strictBodyAllowed: ['color', 'description', 'icon', 'name'],
  },
  {
    path: '/v1/chat/projects/{param}',
    methods: ['PATCH', 'DELETE'],
    gatewayModule: 'app/collab/router.py',
    strictBodyAllowed: ['archived', 'color', 'description', 'icon', 'name'],
  },
  { path: '/v1/chat/projects/{param}/members', methods: ['GET'], gatewayModule: 'app/collab/router.py' },
  {
    path: '/v1/projects/{param}/sources',
    methods: ['GET', 'POST'],
    gatewayModule: 'app/projects/sources_router.py',
    queryParams: ['owner_id'],
    bodyRequired: ['kind', 'label'],
    strictBodyAllowed: ['agents_may_write', 'config', 'credential', 'kind', 'label', 'rights', 'root', 'secret'],
  },
  {
    path: '/v1/projects/{param}/sources/{param}',
    methods: ['PATCH', 'DELETE'],
    gatewayModule: 'app/projects/sources_router.py',
    queryParams: ['owner_id'],
    strictBodyAllowed: ['agents_may_write', 'label'],
  },
  { path: '/v1/projects/{param}/sources/{param}/check', methods: ['POST'], gatewayModule: 'app/projects/sources_router.py', queryParams: ['owner_id'] },
  { path: '/v1/projects/{param}/sources/{param}/content', methods: ['GET'], gatewayModule: 'app/projects/sources_router.py', queryParams: ['path', 'owner_id'] },
  {
    path: '/v1/projects/{param}/sources/{param}/files',
    methods: ['GET', 'PUT', 'PATCH', 'DELETE'],
    gatewayModule: 'app/projects/sources_router.py',
    queryParams: ['path', 'owner_id'],
    strictBodyAllowed: ['from', 'new_path', 'path', 'to'],
  },
  {
    path: '/v1/projects/{param}/sources/{param}/files/signed-url',
    methods: ['POST'],
    gatewayModule: 'app/projects/sources_router.py',
    queryParams: ['owner_id'],
    bodyRequired: ['path'],
    strictBodyAllowed: ['path', 'ttl_seconds'],
  },

  // ─── Sharing, Presence & Coworking ─────────────────────────────────────────
  {
    path: '/v1/presence/heartbeat',
    methods: ['POST'],
    gatewayModule: 'app/presence/router.py',
    bodyRequired: ['resource_id', 'resource_type'],
    strictBodyAllowed: ['device_id', 'owner_id', 'resource_id', 'resource_type', 'session_id', 'status', 'surface'],
  },
  {
    path: '/v1/presence/{param}/{param}',
    methods: ['GET'],
    gatewayModule: 'app/presence/router.py',
    queryParams: ['owner_id'],
  },
  {
    path: '/v1/shares',
    methods: ['GET', 'POST'],
    gatewayModule: 'app/collab/router.py',
    queryParams: ['direction', 'resource_type', 'resource_id', 'include_revoked'],
    bodyRequired: ['resource_type', 'resource_id', 'grantee_kind', 'grantee_id', 'right'],
  },
  { path: '/v1/shared-with-me', methods: ['GET'], gatewayModule: 'app/collab/router.py', queryParams: ['resource_type'] },
  {
    path: '/v1/shares/{param}',
    methods: ['PATCH', 'DELETE'],
    gatewayModule: 'app/collab/router.py',
    strictBodyAllowed: ['constraints', 'expires_at', 'right'],
  },
  { path: '/v1/shares/{param}/accept', methods: ['POST'], gatewayModule: 'app/collab/router.py' },
  { path: '/v1/shares/{param}/decline', methods: ['POST'], gatewayModule: 'app/collab/router.py' },
  { path: '/v1/shares/{param}/link', methods: ['POST'], gatewayModule: 'app/collab/router.py' },
  { path: '/v1/shares/{param}/open', methods: ['GET'], gatewayModule: 'app/collab/router.py', queryParams: ['owner'] },
  { path: '/v1/shares/{param}/resend', methods: ['POST'], gatewayModule: 'app/collab/router.py' },

  // ─── Agents, Rooms & Steering ──────────────────────────────────────────────
  { path: '/v1/agents', methods: ['GET'], gatewayModule: 'app/agents_room/router.py' },
  { path: '/v1/agents/live-sessions', methods: ['GET'], gatewayModule: 'app/agents_room/router.py' },
  { path: '/v1/agents/boards', methods: ['GET', 'PUT'], gatewayModule: 'app/agents_room/router.py' },
  { path: '/v1/agents/rooms', methods: ['GET'], gatewayModule: 'app/agents_room/router.py' },
  {
    path: '/v1/agents/rooms/act',
    methods: ['POST'],
    gatewayModule: 'app/agents_room/router.py',
    bodyRequired: ['op', 'room'],
    strictBodyAllowed: ['board', 'goal', 'name', 'op', 'order', 'role', 'room', 'session', 'version'],
  },
  { path: '/v1/agents/rooms/of/{param}', methods: ['GET'], gatewayModule: 'app/agents_room/router.py' },
  {
    path: '/v1/agents/{param}/poke',
    methods: ['POST'],
    gatewayModule: 'app/agents_room/router.py',
    strictBodyAllowed: ['from_session', 'iid', 'owner_id', 'project_id', 'reason', 'text'],
  },
  { path: '/v1/agent/sessions/{param}/inject', methods: ['POST'], gatewayModule: 'app/agent_sessions/router.py', bodyRequired: ['text'] },
  {
    path: '/v1/agent/sessions/{param}/label',
    methods: ['PATCH'],
    gatewayModule: 'app/agent_sessions/router.py',
    bodyRequired: ['label'],
    strictBodyAllowed: ['label'],
  },

  // ─── 2-Step Confirmations & Live Hub Events ────────────────────────────────
  { path: '/v1/confirmations/active', methods: ['GET'], gatewayModule: 'app/confirmations/router.py', queryParams: ['owner_id', 'include_shared'] },
  { path: '/v1/confirmations/{param}', methods: ['GET'], gatewayModule: 'app/confirmations/router.py' },
  {
    path: '/v1/confirmations/{param}/decide',
    methods: ['POST'],
    gatewayModule: 'app/confirmations/router.py',
    bodyRequired: ['decision'],
    bodyAllowed: ['action_id', 'decision', 'device_assertion', 'device_key_kind', 'device_nonce', 'device_ts', 'owner_id', 'text'],
  },
  { path: '/v1/confirmations/{param}/confirm', methods: ['POST'], gatewayModule: 'app/confirmations/router.py' },
  { path: '/v1/confirmations/{param}/reject', methods: ['POST'], gatewayModule: 'app/confirmations/router.py' },
  { path: '/v1/confirmations/{param}/accept', methods: ['POST'], gatewayModule: 'app/confirmations/router.py' },
  { path: '/v1/confirmations/{param}/cancel', methods: ['POST'], gatewayModule: 'app/confirmations/router.py' },
  { path: '/v1/events/contract', methods: ['GET'], gatewayModule: 'app/events/router.py' },
  { path: '/v1/events/stream', methods: ['GET'], gatewayModule: 'app/events/router.py', queryParams: ['tenant_id', 'token', 'user_id', 'source_types', 'scopes'] },

  // ─── Settings, Notifications & APNs Push Devices ───────────────────────────
  { path: '/v1/me/settings', methods: ['GET', 'PATCH'], gatewayModule: 'app/settings/router.py' },
  { path: '/v1/me/notifications', methods: ['GET'], gatewayModule: 'app/notification/router.py', queryParams: ['limit', 'before'] },
  { path: '/v1/me/notifications/seen', methods: ['POST'], gatewayModule: 'app/notification/router.py' },
  {
    path: '/v1/me/notifications/push/devices',
    methods: ['GET', 'POST'],
    gatewayModule: 'app/notification/router.py',
    queryParams: ['platform'],
    bodyRequired: ['device_id', 'token'],
  },
  { path: '/v1/me/notifications/push/devices/{param}', methods: ['DELETE'], gatewayModule: 'app/notification/router.py' },

  // ─── Voice (STT, TTS, Reply Pref, Live Voice WebSocket) ────────────────────
  { path: '/v1/voice/voices', methods: ['GET'], gatewayModule: 'app/voice/router.py' },
  { path: '/v1/voice/reply-pref', methods: ['GET', 'PUT'], gatewayModule: 'app/voice/router.py', bodyRequired: ['mode'] },
  { path: '/v1/voice/stt', methods: ['POST'], gatewayModule: 'app/voice/router.py' },
  { path: '/v1/voice/speak', methods: ['POST'], gatewayModule: 'app/voice/router.py' },
  { path: '/v1/voice/speak/live', methods: ['POST'], gatewayModule: 'app/voice/router.py' },
  { path: '/v1/voice/live/ticket', methods: ['POST'], gatewayModule: 'app/voice/router.py' },
  { path: '/v1/voice/live', methods: ['WS'], gatewayModule: 'app/voice/router.py' },

  // ─── Files, Extensions, Marketplace, Automations, Billing, BYOLLM, Telegram ─
  { path: '/v1/files', methods: ['GET', 'POST'], gatewayModule: 'app/files/router.py', queryParams: ['conversation_id', 'project_id', 'owner_id', 'limit'] },
  { path: '/v1/files/{param}', methods: ['GET', 'DELETE'], gatewayModule: 'app/files/router.py', queryParams: ['owner_id'] },
  { path: '/v1/files/{param}/content', methods: ['GET'], gatewayModule: 'app/files/router.py', queryParams: ['owner_id'] },
  { path: '/v1/files/{param}/signed-url', methods: ['POST'], gatewayModule: 'app/files/router.py', queryParams: ['owner_id'] },
  { path: '/v1/extensions/{param}/view-spec', methods: ['GET'], gatewayModule: 'app/extension_call/router.py', queryParams: ['slot'] },
  { path: '/v1/extensions/{param}/call', methods: ['POST'], gatewayModule: 'app/extension_call/router.py', bodyRequired: ['function', 'user_id'] },
  { path: '/v1/extensions/{param}/batch', methods: ['POST'], gatewayModule: 'app/extension_call/router.py', bodyRequired: ['calls', 'user_id'] },
  { path: '/v1/extensions/{param}/batch/stream', methods: ['POST'], gatewayModule: 'app/extension_call/router.py', bodyRequired: ['calls', 'user_id'] },
  { path: '/v1/me/extensions', methods: ['GET'], gatewayModule: 'app/user_extensions/router.py' },
  { path: '/v1/me/extensions/disable', methods: ['POST'], gatewayModule: 'app/user_extensions/router.py', bodyRequired: ['app_id'] },
  { path: '/v1/me/extensions/disable/{param}', methods: ['DELETE'], gatewayModule: 'app/user_extensions/router.py' },
  { path: '/v1/marketplace/apps', methods: ['GET'], gatewayModule: 'app/marketplace/router.py', queryParams: ['search', 'category', 'sort', 'page', 'per_page'] },
  { path: '/v1/marketplace/apps/{param}', methods: ['GET'], gatewayModule: 'app/marketplace/router.py' },
  { path: '/v1/marketplace/apps/{param}/icon', methods: ['GET'], gatewayModule: 'app/marketplace/router.py' },
  { path: '/v1/marketplace/apps/{param}/install', methods: ['POST', 'DELETE'], gatewayModule: 'app/marketplace/router.py' },
  {
    path: '/v1/marketplace/apps/{param}/reviews',
    methods: ['GET', 'POST'],
    gatewayModule: 'app/marketplace/router.py',
    queryParams: ['sort', 'page', 'per_page'],
    bodyRequired: ['body', 'rating'],
  },
  { path: '/v1/marketplace/categories', methods: ['GET'], gatewayModule: 'app/marketplace/router.py', queryParams: ['lang', 'all'] },
  { path: '/v1/automations', methods: ['GET', 'POST'], gatewayModule: 'app/automations/router.py', bodyRequired: ['prompt'] },
  { path: '/v1/automations/{param}', methods: ['DELETE'], gatewayModule: 'app/automations/router.py' },
  { path: '/v1/automations/{param}/pause', methods: ['POST'], gatewayModule: 'app/automations/router.py' },
  { path: '/v1/automations/{param}/resume', methods: ['POST'], gatewayModule: 'app/automations/router.py' },
  { path: '/v1/billing/plans', methods: ['GET'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/pricing-schema', methods: ['GET'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/wallet', methods: ['GET'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/payment-providers', methods: ['GET'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/payment-methods', methods: ['GET'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/payment-methods/setup', methods: ['POST'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/payment-methods/{param}', methods: ['DELETE'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/payment-methods/{param}/default', methods: ['PUT'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/portal', methods: ['POST'], gatewayModule: 'app/billing/router.py' },
  { path: '/v1/billing/topup-config', methods: ['GET'], gatewayModule: 'app/billing/router.py' },
  {
    path: '/v1/billing/topup',
    methods: ['POST'],
    gatewayModule: 'app/billing/router.py',
    bodyRequired: ['price_cents', 'tokens'],
    bodyAllowed: ['off_session', 'price_cents', 'provider', 'purchase_key', 'save_payment_method', 'tokens'],
  },
  {
    path: '/v1/billing/checkout',
    methods: ['POST'],
    gatewayModule: 'app/billing/router.py',
    bodyRequired: ['plan'],
    bodyAllowed: ['period', 'plan', 'provider', 'purchase_key'],
  },
  { path: '/v1/billing/subscribe', methods: ['POST'], gatewayModule: 'app/billing/router.py', bodyRequired: ['plan_id'] },
  { path: '/v1/me/llm', methods: ['GET', 'PUT', 'DELETE'], gatewayModule: 'app/me/llm_router.py' },
  { path: '/v1/me/llm/keys/{param}', methods: ['DELETE'], gatewayModule: 'app/me/llm_router.py' },
  { path: '/v1/me/llm/models', methods: ['GET'], gatewayModule: 'app/me/llm_router.py', queryParams: ['provider', 'slot', 'refresh'] },
  { path: '/v1/me/llm/test', methods: ['POST'], gatewayModule: 'app/me/llm_router.py', bodyRequired: ['provider'] },
  { path: '/v1/me/llm/oauth/openrouter/start', methods: ['POST'], gatewayModule: 'app/me/llm_router.py' },
  { path: '/v1/me/llm/oauth/openrouter/exchange', methods: ['POST'], gatewayModule: 'app/me/llm_router.py', bodyRequired: ['code', 'state'] },
  { path: '/v1/connectors/telegram/status', methods: ['GET'], gatewayModule: 'app/connectors/telegram_router.py' },
  { path: '/v1/connectors/telegram/link', methods: ['POST'], gatewayModule: 'app/connectors/telegram_router.py' },
  { path: '/v1/connectors/telegram/unlink', methods: ['POST'], gatewayModule: 'app/connectors/telegram_router.py' },

  // ─── Activity Center v0.20.2: Cloud SSH Connections, Active Tasks & Coding Remote ─
  { path: '/v1/connections', methods: ['GET', 'POST'], gatewayModule: 'app/connections/router.py' },
  { path: '/v1/connections/{param}', methods: ['DELETE'], gatewayModule: 'app/connections/router.py' },
  { path: '/v1/connections/{param}/test', methods: ['POST'], gatewayModule: 'app/connections/router.py' },
  { path: '/v1/tasks/active', methods: ['GET'], gatewayModule: 'app/tasks/router.py' },
  { path: '/v1/tasks/{param}/cancel', methods: ['POST'], gatewayModule: 'app/tasks/router.py' },
  {
    path: '/v1/me/coding-remote',
    methods: ['GET', 'PUT'],
    gatewayModule: 'app/coding_remote/me_router.py',
    strictBodyAllowed: ['enabled', 'mirror', 'session_id', 'steer'],
  },
  { path: '/v1/me/coding-remote/off', methods: ['POST'], gatewayModule: 'app/coding_remote/me_router.py' },
];

const ROUTE_BY_PATH = new Map<string, GatewayRouteContract>(
  GATEWAY_CONTRACT_ROUTES.map((route) => [route.path, route])
);

/**
 * Normalizes any raw `/v1/...` string literal extracted from TS, Rust, or Swift
 * into the canonical `{param}` template path used in `GATEWAY_CONTRACT_ROUTES`.
 */
export function normalizeGatewayPath(raw: string): string {
  let p = raw.trim();
  const v1Index = p.indexOf('/v1/');
  if (v1Index > 0) p = p.slice(v1Index);
  p = p.split('?')[0].split('#')[0];
  // JS template interpolation `${...}`
  p = p.replace(/\$\{[^}]*\}/g, '{param}');
  // Swift string interpolation `\(... )`
  p = p.replace(/\\\([^)]*\)/g, '{param}');
  // Rust format placeholders `{}` or `{id}`
  p = p.replace(/\{[^}]*\}/g, '{param}');
  // Trailing query template attached directly after static segment, e.g. `/v1/shares${qs}` -> `/v1/shares{param}`
  p = p.replace(/(?<!\/)\{param\}$/, '');
  // Clean trailing punctuation from template/format strings
  p = p.replace(/[.,:;`'")\]}\s]+$/, '');
  // Normalize repeated slashes
  p = p.replace(/\/{2,}/g, '/');
  // Restore malformed trailing `{param` if `}` was stripped above
  p = p.replace(/\/\{param$/, '/{param}');
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}

/**
 * Resolves a normalized client path against the canonical live gateway manifest.
 */
export function findGatewayRouteContract(rawOrNormalizedPath: string): GatewayRouteContract | undefined {
  const normalized = normalizeGatewayPath(rawOrNormalizedPath);
  const direct = ROUTE_BY_PATH.get(normalized);
  if (direct) return direct;
  const alias = STATIC_PARAM_ROUTE_ALIASES[normalized];
  if (alias) return ROUTE_BY_PATH.get(alias);
  // Segment-wise parametric match (e.g., `/v1/extensions/my-app/call` -> `/v1/extensions/{param}/call`)
  const parts = normalized.split('/');
  for (const route of GATEWAY_CONTRACT_ROUTES) {
    const rParts = route.path.split('/');
    if (rParts.length !== parts.length) continue;
    let matches = true;
    for (let i = 0; i < rParts.length; i++) {
      if (rParts[i] === '{param}') continue;
      if (rParts[i] !== parts[i]) {
        matches = false;
        break;
      }
    }
    if (matches) return route;
  }
  return undefined;
}
