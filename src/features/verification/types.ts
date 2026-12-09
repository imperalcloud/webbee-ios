/**
 * Verification Center domain types.
 *
 * Strictly aligned with live Imperal Auth Gateway (`https://auth.imperal.io`) contracts:
 * - Confirmations: GET /v1/confirmations/active, POST /v1/confirmations/{id}/confirm|reject|accept|cancel
 * - Device Flow Approve / Deny: POST /v1/auth/cli/device/approve, POST /v1/auth/cli/device/deny
 * - Sessions: GET /v1/auth/sessions, POST /v1/auth/sessions/{id}/revoke, POST /v1/auth/sessions/revoke-others
 * - Agents & Rooms: GET /v1/agents (fallback /v1/agents/rooms) + GET /v1/agents/live-sessions
 */

export type GateDecision = 'confirm' | 'cancel' | 'accept' | 'reject';

export type VerificationSection = 'all' | 'approvals' | 'device' | 'sessions' | 'agents';

export type CanonicalAgentState = 'work' | 'wait' | 'fail' | 'idle';

export interface ConfirmationGate {
  confirmation_id: string;
  action: string;
  app_id?: string;
  params?: Record<string, unknown>;
  user_id: string;
  status: string;
  created_at?: number | string;
  ttl?: number;
  requires_panel_release: boolean;
  /** Host-derived from requires_panel_release === true per room-nodes-contract-v2 Part 1. */
  human_only: boolean;
  released_via?: string;
  released_at?: number | string;
  summary?: string;
}

export interface DeviceApproveResponse {
  ok: boolean;
  status?: string;
  user_code?: string;
  client_name?: string;
  message?: string;
}

export interface DeviceDenyResponse {
  ok: boolean;
  status?: string;
  user_code?: string;
  message?: string;
  /** True when the gateway returned 404/405 because /v1/auth/cli/device/deny is not deployed yet. */
  unsupported?: boolean;
}

export interface ActiveSession {
  session_id: string;
  device_name?: string;
  surface?: string;
  platform?: string;
  user_agent?: string;
  ip_address?: string;
  created_at?: number | string;
  last_seen_at?: number | string;
  expires_at?: number | string;
  is_current?: boolean;
  scopes?: string[];
}

export interface RevokeOthersResponse {
  ok: boolean;
  revoked_count?: number;
}

export interface OrchestraAgentSession {
  id: string;
  name?: string;
  title?: string;
  surface?: string;
  state: CanonicalAgentState;
  task?: string;
  project?: string;
  roomName?: string;
  done?: number;
  all?: number;
  progress?: number;
  need?: string;
  needs?: number;
  error?: string;
  moved_at?: number;
  updatedAt?: number;
  online?: boolean;
  mode?: string;
  source?: string;
}

export interface OrchestraRoomSummary {
  id: string;
  name: string;
  goal?: string;
  master_session?: string;
  master_session_id?: string;
  member_count?: number;
}

export interface VerificationSectionErrors {
  confirmations?: string;
  sessions?: string;
  agents?: string;
  rooms?: string;
}

export interface VerificationSnapshot {
  confirmations: ConfirmationGate[];
  sessions: ActiveSession[];
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
  /** Unix timestamp in milliseconds when snapshot was fetched. */
  fetchedAt: number;
  errors: VerificationSectionErrors;
}

export interface ConfirmationDecideResponse {
  ok: boolean;
  confirmation_id: string;
  status: string;
  decision?: GateDecision;
  released_via?: string;
  released_at?: number | string;
}

export interface SessionRevokeResponse {
  ok: boolean;
  session_id?: string;
  revoked_count?: number;
}
