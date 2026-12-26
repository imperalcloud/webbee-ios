import { isLiveConfirmation } from '@imperal/ui-kit/work';
import { canReleaseOnThisDevice, needsDeviceRelease, signDecision } from '../../lib/deviceRelease';
import { isTauriEnvironment, listenEvent } from '../../lib/bridge';
import { localStore } from '../../lib/localStore';
import { playWebbeeNotificationSound, sendWebbeeOsNotification } from '../../lib/notifications';

/** the kind a sign-in request's system notification carries: its click opens Security */
export const SIGN_IN_NOTIFICATION_KIND = 'sign_in_request';
const SIGN_IN_NOTIFY_GAP_MS = 30_000;

/** The name a new computer gives itself, as it may be shown: printable characters only, 40 at most. */
export function shortDeviceName(raw: string | undefined): string {
  // eslint-disable-next-line no-control-regex
  const clean = (raw || '').replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '').trim();
  return clean.length > 40 ? `${clean.slice(0, 39)}…` : clean;
}

/** Why the cloud did not take a decision, in plain words (spec 5.4) - never a bare "HTTP 403". */
export function decisionErrorText(err: { status: number; detail: string; code?: string }): string {
  const human = err.detail && !/^HTTP \d+$/.test(err.detail) && !/^[A-Za-z_]+$/.test(err.detail) ? err.detail : '';
  const code = (err.code || '').toLowerCase();
  if (err.status === 401) return tx('useVerificationCenter.your_sign_in_expired_sign');
  if (err.status === 404) return tx('useVerificationCenter.this_confirmation_is_no_longer');
  if (err.status === 410 || code.includes('expired')) return tx('useVerificationCenter.the_time_to_decide_has');
  if (err.status === 429) return tx('useVerificationCenter.too_many_tries_try_again');
  if (code.includes('device') || code.includes('assertion'))
    return tx('useVerificationCenter.the_cloud_did_not_accept_this_computer') + (human ? ` ${human}` : '');
  if (err.status === 403) return human || (tx('useVerificationCenter.you_may_not_decide_this'));
  if (err.status === 422) return tx('useVerificationCenter.the_cloud_did_not_take', { p: human ? `: ${human}` : '.' });
  if (err.status >= 500) return tx('useVerificationCenter.the_cloud_does_not_answer');
  return human || (tx('useVerificationCenter.it_did_not_work_code', { status: err.status }));
}
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildPreviewVerificationSnapshot,
  isRealLiveAgent,
  VerificationApiClient,
  VerificationApiError,
  normalizeSignInRequest,
  type LiveAgentSession,
} from './verificationApi';
import type { CloudShareRecord, SignInRequest } from '@imperal/ui-kit/work';
import type { ActiveSession, ConfirmationGate, DecisionRequestOptions, DeviceApproveResponse, DeviceDenyResponse, GateDecision, OrchestraRoomSummary, VerificationSnapshot } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';

export interface UseVerificationCenterOptions {
  /** Whether the user is signed in (Rust gateway attaches auth headers automatically). */
  signedIn?: boolean;
  /** Legacy alias for signedIn. */
  authenticated?: boolean;
  /** Current signed-in user id for device-key approval signing. */
  userId?: string | null;
  /** Optional legacy token flag for tests/previews; never attached as a header in TS. */
  token?: string | null;
  gatewayUrl?: string;
  /** Render deterministic mock snapshot (e.g. local visual preview / Storybook). */
  previewMode?: boolean;
  /** Auto-refresh interval in milliseconds (default 15s; 0 disables polling). */
  pollIntervalMs?: number;
  /** Pause polling when view is hidden or backgrounded. */
  enabled?: boolean;
}

export interface VerificationActionFeedback {
  kind: 'success' | 'error' | 'info';
  message: string;
  code?: string;
}

export interface UseVerificationCenterResult {
  snapshot: VerificationSnapshot;
  confirmations: ConfirmationGate[];
  pendingConfirmations: ConfirmationGate[];
  sessions: ActiveSession[];
  agents: LiveAgentSession[];
  rooms: OrchestraRoomSummary[];
  loading: boolean;
  refreshing: boolean;
  /** Number of pending confirmations + agents waiting on user input. */
  attentionCount: number;
  pendingGateId: string | null;
  pendingSessionId: string | null;
  pokingAgentId: string | null;
  revokingOthers: boolean;
  revokingAll: boolean;
  approvingDevice: boolean;
  denyingDevice: boolean;
  refresh: () => Promise<void>;
  pokeAgent: (
    sessionId: string,
    prompt?: string,
    ownerId?: string | null
  ) => Promise<{ ok: boolean; status?: string; attachHint?: string; error?: string }>;
  approveDeviceCode: (rawCode: string) => Promise<DeviceApproveResponse>;
  denyDeviceCode: (rawCode: string) => Promise<DeviceDenyResponse>;
  decideConfirmation: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  revokeSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  revokeOtherSessions: () => Promise<{ ok: boolean; revokedCount?: number; error?: string }>;
  revokeAllSessions: () => Promise<{
    ok: boolean;
    sessionsRevoked?: number;
    apiKeysRevoked?: number;
    oauthTokensRevoked?: number;
    connectorsDisconnected?: number;
    deviceKeysRevoked?: number;
    error?: string;
  }>;
  /** Approve another device's waiting key here (Touch ID, this Mac's signature); undefined where it cannot sign. */
  approvePendingDeviceKey?: (pendingId: string) => Promise<void>;
  denyPendingDeviceKey: (pendingId: string) => Promise<void>;
  /** new computers' sign-ins addressed to this account, still open (gateway contract v1.1) */
  signInRequests: SignInRequest[];
  approveSignInRequest: (requestId: string, userCode: string) => Promise<void>;
  denySignInRequest: (requestId: string) => Promise<void>;
  /** Pending incoming share invitations awaiting acceptance in Security Center. */
  incomingShares: CloudShareRecord[];
  pendingShareId: string | null;
  acceptIncomingShare: (shareId: string) => Promise<{ ok: boolean; error?: string | null }>;
  declineIncomingShare: (shareId: string) => Promise<{ ok: boolean; error?: string | null }>;
}

const EMPTY_SNAPSHOT: VerificationSnapshot = {
  confirmations: [],
  sessions: [],
  agents: [],
  rooms: [],
  fetchedAt: 0,
  errors: {},
};

export function useVerificationCenter(
  options: UseVerificationCenterOptions
): UseVerificationCenterResult {
  const {
    signedIn,
    authenticated,
    userId: _userId = null,
    token = null,
    gatewayUrl,
    previewMode = false,
    pollIntervalMs = 15_000,
    enabled = true,
  } = options;

  const isSignedIn = signedIn ?? authenticated ?? Boolean(token && token.trim());

  const client = useMemo(
    () => new VerificationApiClient({ token, gatewayUrl }),
    [token, gatewayUrl]
  );

  const [snapshot, setSnapshot] = useState<VerificationSnapshot>(() =>
    previewMode ? buildPreviewVerificationSnapshot() : EMPTY_SNAPSHOT
  );
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const [loading, setLoading] = useState<boolean>(!previewMode && isSignedIn);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [pendingGateId, setPendingGateId] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [pokingAgentId, setPokingAgentId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState<boolean>(false);
  const [revokingAll, setRevokingAll] = useState<boolean>(false);
  const [approvingDevice, setApprovingDevice] = useState<boolean>(false);
  const [denyingDevice, setDenyingDevice] = useState<boolean>(false);
  const [signInRequests, setSignInRequests] = useState<SignInRequest[]>([]);
  const [incomingShares, setIncomingShares] = useState<CloudShareRecord[]>([]);
  const [pendingShareId, setPendingShareId] = useState<string | null>(null);
  const notifiedRequestsRef = useRef<Set<string>>(new Set());
  const notifiedGatesRef = useRef<Set<string>>(new Set());
  const notifiedSharesRef = useRef<Set<string>>(new Set());
  const initialGatesLoadedRef = useRef(false);
  const initialSharesLoadedRef = useRef(false);
  const lastSignInNotifyRef = useRef(0);
  const decidedRequestsRef = useRef<Set<string>>(new Set());
  const decidedSharesRef = useRef<Set<string>>(new Set());

  // a notification of the system, not only a card inside Security (owner 12-18): a click opens Security. Raised
  // for a request first seen on the live stream OR in the list read every 15 s (owner 12-18: the stream was
  // reconnecting after a gateway restart and nothing sounded). Anyone who knows the address can start a sign-in,
  // so (security review 12-18): once per request and at most once per 30 s, the name the computer gives itself
  // cut short, neutral words and the address it comes from - never a push towards approving.
  const notifySignInRequest = useCallback((req: SignInRequest) => {
    if (!isTauriEnvironment() || previewMode) return;
    if (notifiedRequestsRef.current.has(req.request_id)) return;
    notifiedRequestsRef.current.add(req.request_id);
    const now = Date.now();
    if (now - lastSignInNotifyRef.current < SIGN_IN_NOTIFY_GAP_MS) return;
    lastSignInNotifyRef.current = now;
    const device = shortDeviceName(req.device_name);
    const who = device
      ? tx('unifiedSecurityCenter.sign_in_request', { device })
      : tx('unifiedSecurityCenter.sign_in_request_unnamed');
    const body = req.ip ? `${who} · ${tx('unifiedSecurityCenter.sign_in_address', { ip: req.ip })}` : who;
    void sendWebbeeOsNotification(tx('useVerificationCenter.sign_in_notification_title'), body, {
      force: true,
      kind: SIGN_IN_NOTIFICATION_KIND,
      requestId: req.request_id,
    });
    void playWebbeeNotificationSound({ force: true });
  }, [previewMode]);

  const notifyPendingGate = useCallback((gate: ConfirmationGate) => {
    if (!isTauriEnvironment() || previewMode) return;
    const gid = gate.confirmation_id;
    if (!gid || notifiedGatesRef.current.has(gid)) return;
    notifiedGatesRef.current.add(gid);
    const actionLabel = gate.summary || gate.action || 'Approval required';
    void sendWebbeeOsNotification(
      tx('unifiedSecurityCenter.security_center'),
      String(actionLabel).slice(0, 140),
      { force: true, kind: 'confirmation', confirmationId: gid }
    );
    void playWebbeeNotificationSound({ force: true });
  }, [previewMode]);

  const notifyIncomingShare = useCallback((share: CloudShareRecord) => {
    if (!isTauriEnvironment() || previewMode) return;
    if (!share.id || notifiedSharesRef.current.has(share.id)) return;
    notifiedSharesRef.current.add(share.id);
    const label = share.resource_label || share.resource_id;
    const who = share.granted_by_label || share.granted_by || tx('securityShares.someone');
    void sendWebbeeOsNotification(
      tx('securityShares.heading'),
      `${who} · ${label}`.slice(0, 140),
      { force: true, kind: 'incoming_share' }
    );
    void playWebbeeNotificationSound({ force: true });
  }, [previewMode]);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 0 ms cold-start hydration of live agents from isolated per-user SQLite cache
  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn) return;
    let cancelled = false;
    void localStore
      .getEntityCache<LiveAgentSession>('agents')
      .then((cached) => {
        if (cancelled || !mountedRef.current || cached.length === 0) return;
        setSnapshot((prev) =>
          prev.agents.length > 0 ? prev : { ...prev, agents: cached }
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, previewMode, isSignedIn]);

  const refresh = useCallback(async () => {
    if (previewMode) {
      setSnapshot(buildPreviewVerificationSnapshot());
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!isSignedIn) {
      setSnapshot(EMPTY_SNAPSHOT);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      // the open sign-in requests and pending incoming shares beside the snapshot
      const [next, requests, shares] = await Promise.all([
        client.loadSnapshot(),
        client.listSignInRequests().catch(() => null),
        client.listIncomingPendingShares().catch(() => null),
      ]);
      if (mountedRef.current) {
        setSnapshot(next);
        void localStore.replaceEntityCache('agents', next.agents);
        const liveGates = next.confirmations.filter((g) => isLiveConfirmation(g));
        if (initialGatesLoadedRef.current) {
          liveGates.forEach(notifyPendingGate);
        } else {
          liveGates.forEach((g) => {
            if (g.confirmation_id) notifiedGatesRef.current.add(g.confirmation_id);
          });
          initialGatesLoadedRef.current = true;
        }
        if (requests) {
          // a request decided here stays gone: the list can still carry it for a few seconds after the
          // approve (owner 12-18: the card came back and approve went twice)
          const open = requests.filter((r) => !decidedRequestsRef.current.has(r.request_id));
          setSignInRequests(open);
          open.forEach(notifySignInRequest);
        }
        if (shares) {
          const openShares = shares.filter((s) => !decidedSharesRef.current.has(s.id));
          setIncomingShares(openShares);
          if (initialSharesLoadedRef.current) {
            openShares.forEach(notifyIncomingShare);
          } else {
            openShares.forEach((s) => notifiedSharesRef.current.add(s.id));
            initialSharesLoadedRef.current = true;
          }
        }
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [client, isSignedIn, notifyIncomingShare, notifyPendingGate, notifySignInRequest, previewMode]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn || pollIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refresh();
    }, pollIntervalMs);
    const onForeground = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refresh();
    };
    window.addEventListener('focus', onForeground);
    window.addEventListener('webbee-foreground-resume', onForeground);
    document.addEventListener('visibilitychange', onForeground);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onForeground);
      window.removeEventListener('webbee-foreground-resume', onForeground);
      document.removeEventListener('visibilitychange', onForeground);
    };
  }, [enabled, isSignedIn, pollIntervalMs, previewMode, refresh]);

  const approveDeviceCode = useCallback(
    async (rawCode: string): Promise<DeviceApproveResponse> => {
      setApprovingDevice(true);
      try {
        if (previewMode) {
          const normalized = rawCode.trim().toUpperCase();
          return {
            ok: true,
            status: 'approved',
            user_code: normalized,
            client_name: 'Webbee CLI Preview',
          };
        }
        const res = await client.approveDeviceCode(rawCode);
        void refresh();
        return res;
      } finally {
        if (mountedRef.current) setApprovingDevice(false);
      }
    },
    [client, previewMode, refresh]
  );

  const denyDeviceCode = useCallback(
    async (rawCode: string): Promise<DeviceDenyResponse> => {
      setDenyingDevice(true);
      try {
        if (previewMode) {
          const normalized = rawCode.trim().toUpperCase();
          return {
            ok: true,
            status: 'denied',
            user_code: normalized,
          };
        }
        const res = await client.denyDeviceCode(rawCode);
        if (res.ok) {
          void refresh();
        }
        return res;
      } finally {
        if (mountedRef.current) setDenyingDevice(false);
      }
    },
    [client, previewMode, refresh]
  );

  const decideConfirmation = useCallback(
    async (
      confirmationId: string,
      decision: GateDecision,
      options?: DecisionRequestOptions
    ) => {
      setPendingGateId(confirmationId);
      try {
        if (previewMode) {
          const nextStatus =
            decision === 'approve' || decision === 'confirm' || decision === 'accept'
              ? 'confirmed'
              : decision === 'answer'
                ? 'answered'
                : 'cancelled';
          setSnapshot((prev) => ({
            ...prev,
            confirmations: prev.confirmations.map((g) =>
              g.confirmation_id === confirmationId
                ? {
                    ...g,
                    status: nextStatus,
                    released_via: 'mobile-preview',
                    released_at: Math.floor(Date.now() / 1000),
                  }
                : g
            ),
          }));
          return { ok: true };
        }

        // money / person-only "allow" on this Mac: Touch ID, then this device signs exactly this decision
        let opts = options;
        const gate = snapshotRef.current.confirmations.find((g) => g.confirmation_id === confirmationId);
        const approving = decision === 'approve' || decision === 'confirm' || decision === 'accept';
        if (approving && needsDeviceRelease(gate) && canReleaseOnThisDevice() && gate && !options?.deviceAssertion) {
          try {
            opts = { ...(options ?? {}), ...(await signDecision(gate, 'approve')) };
          } catch (err) {
            return {
              ok: false,
              error:
                tx('useVerificationCenter.not_confirmed_on_this_computer') +
                (err instanceof Error ? err.message : String(err)),
            };
          }
        }
        const res = await client.decideConfirmation(confirmationId, decision, opts);
        if (mountedRef.current) {
          setSnapshot((prev) => ({
            ...prev,
            confirmations: prev.confirmations.map((g) =>
              g.confirmation_id === confirmationId
                ? {
                    ...g,
                    status:
                      res.status ||
                      (decision === 'approve' || decision === 'confirm'
                        ? 'confirmed'
                        : decision === 'answer'
                          ? 'answered'
                          : 'cancelled'),
                    released_via: res.released_via ?? g.released_via,
                    released_at: res.released_at ?? Math.floor(Date.now() / 1000),
                  }
                : g
            ),
          }));
        }
        void refresh();
        return { ok: true };
      } catch (err) {
        if (err instanceof VerificationApiError) {
          if (err.isPanelOnlyMoneyGate) {
            return { ok: false, panelOnly: true, error: err.detail };
          }
          if (err.isAlreadyResolved) {
            void refresh();
            return { ok: false, alreadyResolved: true, error: err.detail };
          }
          return { ok: false, error: decisionErrorText(err) };
        }
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (mountedRef.current) setPendingGateId(null);
      }
    },
    [client, previewMode, refresh]
  );

  const revokeSession = useCallback(
    async (sessionId: string) => {
      setPendingSessionId(sessionId);
      try {
        if (previewMode) {
          setSnapshot((prev) => ({
            ...prev,
            sessions: prev.sessions.filter((s) => s.session_id !== sessionId),
          }));
          return { ok: true };
        }
        await client.revokeSession(sessionId);
        if (mountedRef.current) {
          setSnapshot((prev) => ({
            ...prev,
            sessions: prev.sessions.filter((s) => s.session_id !== sessionId),
          }));
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        if (mountedRef.current) setPendingSessionId(null);
      }
    },
    [client, previewMode]
  );

  const revokeOtherSessions = useCallback(async () => {
    setRevokingOthers(true);
    try {
      if (previewMode) {
        let removed = 0;
        setSnapshot((prev) => {
          removed = prev.sessions.filter((s) => !s.is_current).length;
          return {
            ...prev,
            sessions: prev.sessions.filter((s) => s.is_current),
          };
        });
        return { ok: true, revokedCount: removed };
      }
      const res = await client.revokeOtherSessions();
      if (mountedRef.current) {
        setSnapshot((prev) => ({
          ...prev,
          sessions: prev.sessions.filter((s) => s.is_current),
        }));
      }
      return { ok: true, revokedCount: res.revoked_count };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (mountedRef.current) setRevokingOthers(false);
    }
  }, [client, previewMode]);

  const revokeAllSessions = useCallback(async () => {
    setRevokingAll(true);
    try {
      if (previewMode) {
        setSnapshot((prev) => ({
          ...prev,
          sessions: [],
        }));
        return { ok: true, sessionsRevoked: snapshotRef.current.sessions.length };
      }
      const res = await client.revokeAllSessions();
      if (mountedRef.current) {
        setSnapshot((prev) => ({
          ...prev,
          sessions: [],
        }));
      }
      return {
        ok: res.ok,
        sessionsRevoked: res.sessions_revoked,
        apiKeysRevoked: res.api_keys_revoked,
        oauthTokensRevoked: res.oauth_tokens_revoked,
        connectorsDisconnected: res.connectors_disconnected,
        deviceKeysRevoked: res.device_keys_revoked,
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
      if (mountedRef.current) setRevokingAll(false);
    }
  }, [client, previewMode]);

  // another device's key asks or stopped asking (gateway event), or SSE reconnected: refresh at once
  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn || !isTauriEnvironment()) return;
    const offs: Array<() => void> = [];
    let gone = false;
    for (const evName of [
      'hub_device_key',
      'hub_events_reconnect',
      'hub_notifications',
      'hub_agents_poke',
      'hub_collab_share',
      'hub_presence_updated',
    ]) {
      void listenEvent(evName, () => void refresh()).then((u) => {
        if (gone) u();
        else offs.push(u);
      });
    }
    return () => {
      gone = true;
      offs.forEach((u) => u());
    };
  }, [enabled, isSignedIn, previewMode, refresh]);

  // a new computer asks to sign in, or its request closed: the card appears or goes at once; a finished sign-in
  // re-reads the sessions (the new computer is one of them now)
  useEffect(() => {
    if (!enabled || previewMode || !isSignedIn || !isTauriEnvironment()) return;
    let off: (() => void) | null = null;
    let gone = false;
    void listenEvent<{ action?: string; data?: unknown }>('hub_sign_in_request', (ev) => {
      const req = normalizeSignInRequest(ev?.data);
      if (!req) return;
      if (ev?.action === 'sign_in_request') {
        setSignInRequests((prev) => [req, ...prev.filter((r) => r.request_id !== req.request_id)]);
        notifySignInRequest(req);
        return;
      }
      setSignInRequests((prev) => prev.filter((r) => r.request_id !== req.request_id));
      const status = (ev?.data as { status?: string } | undefined)?.status;
      if (status === 'signed_in' || status === 'approved') void refresh();
    }).then((u) => {
      if (gone) u();
      else off = u;
    });
    return () => {
      gone = true;
      off?.();
    };
  }, [enabled, isSignedIn, notifySignInRequest, previewMode, refresh]);

  const approveSignInRequest = useCallback(
    async (requestId: string, userCode: string) => {
      try {
        await client.approveSignInRequest(requestId, userCode);
      } catch (err) {
        // the gateway's own words on the card (409 code_for_another_request, not_yours, an expired code)
        if (err instanceof VerificationApiError) throw new Error(err.detail && !/^HTTP \d+$/.test(err.detail) ? err.detail : decisionErrorText(err));
        throw err;
      }
      decidedRequestsRef.current.add(requestId);
      if (mountedRef.current) setSignInRequests((prev) => prev.filter((r) => r.request_id !== requestId));
      void refresh();
    },
    [client, refresh]
  );

  const denySignInRequest = useCallback(
    async (requestId: string) => {
      try {
        await client.denySignInRequest(requestId);
      } catch (err) {
        if (!(err instanceof VerificationApiError && err.status === 404)) {
          if (err instanceof VerificationApiError) throw new Error(decisionErrorText(err));
          throw err;
        }
        // 404 request_not_found: it is already over, so the card goes as well
      }
      decidedRequestsRef.current.add(requestId);
      if (mountedRef.current) setSignInRequests((prev) => prev.filter((r) => r.request_id !== requestId));
      void refresh();
    },
    [client, refresh]
  );

  const dropPending = useCallback((pendingId: string) => {
    setSnapshot((prev) => ({
      ...prev,
      sessions: prev.sessions.map((s) =>
        s.device_key?.pending_id === pendingId ? { ...s, device_key: { ...s.device_key, pending_id: null } } : s
      ),
    }));
  }, []);

  const approvePendingDeviceKey = useCallback(
    async (_pendingId: string) => {
      throw new Error(tx('unifiedSecurityCenter.approve_device_key_failed'));
    },
    []
  );

  const denyPendingDeviceKey = useCallback(
    async (pendingId: string) => {
      try {
        await client.denyPendingDeviceKey(pendingId);
      } catch (err) {
        if (err instanceof VerificationApiError) throw new Error(decisionErrorText(err));
        throw err;
      }
      if (mountedRef.current) dropPending(pendingId);
      void refresh();
    },
    [client, dropPending, refresh]
  );

  const pokeAgent = useCallback(
    async (sessionId: string, prompt?: string, ownerId?: string | null) => {
      const id = sessionId.trim();
      if (!id) return { ok: false, error: 'Missing session id' };
      setPokingAgentId(id);
      try {
        if (previewMode) {
          setSnapshot((prev) => ({
            ...prev,
            agents: prev.agents.map((a) =>
              a.id === id ? { ...a, state: 'work', moved_at: Math.floor(Date.now() / 1000) } : a
            ),
          }));
          return { ok: true, status: 'poked' };
        }
        const matched = snapshotRef.current.agents.find((a) => a.id === id) as
          | LiveAgentSession
          | undefined;
        const explicitOwner = typeof ownerId === 'string' && ownerId.trim() ? ownerId.trim() : null;
        const derivedOwner =
          matched &&
          (matched.resource_access?.kind === 'shared_in' ||
            matched.access_kind === 'shared_in' ||
            matched.access_kind === 'shared' ||
            matched.shared)
            ? matched.resource_access?.owner_id || matched.owner_id || null
            : null;
        const res = await client.pokeAgentSession(id, prompt, explicitOwner ?? derivedOwner);
        void refresh();
        return { ok: res.ok, status: res.status, attachHint: res.attach_hint };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        if (mountedRef.current) setPokingAgentId(null);
      }
    },
    [client, previewMode, refresh]
  );

  const pendingConfirmations = useMemo(
    () =>
      snapshot.confirmations.filter((g) => isLiveConfirmation(g)),
    [snapshot.confirmations]
  );

  const waitingAgentsCount = useMemo(
    () =>
      snapshot.agents.filter(
        (a) => isRealLiveAgent(a as LiveAgentSession) && (a.state === 'wait' || a.state === 'fail')
      ).length,
    [snapshot.agents]
  );

  const answerIncomingShare = useCallback(
    async (
      shareId: string,
      answer: 'accept' | 'decline'
    ): Promise<{ ok: boolean; error?: string | null }> => {
      setPendingShareId(shareId);
      try {
        if (previewMode) {
          decidedSharesRef.current.add(shareId);
          setIncomingShares((prev) => prev.filter((s) => s.id !== shareId));
          return { ok: true };
        }
        const res = await client.answerIncomingShare(shareId, answer);
        if (!res.ok) {
          return { ok: false, error: res.error || tx('securityShares.action_failed') };
        }
        decidedSharesRef.current.add(shareId);
        if (mountedRef.current) {
          setIncomingShares((prev) => prev.filter((s) => s.id !== shareId));
        }
        void refresh();
        return { ok: true };
      } finally {
        if (mountedRef.current) setPendingShareId(null);
      }
    },
    [client, previewMode, refresh]
  );

  const acceptIncomingShare = useCallback(
    (shareId: string) => answerIncomingShare(shareId, 'accept'),
    [answerIncomingShare]
  );

  const declineIncomingShare = useCallback(
    (shareId: string) => answerIncomingShare(shareId, 'decline'),
    [answerIncomingShare]
  );

  const attentionCount = pendingConfirmations.length + waitingAgentsCount + incomingShares.length;

  return {
    snapshot,
    confirmations: snapshot.confirmations,
    pendingConfirmations,
    sessions: snapshot.sessions,
    agents: snapshot.agents as LiveAgentSession[],
    rooms: snapshot.rooms,
    loading,
    refreshing,
    attentionCount,
    pendingGateId,
    pendingSessionId,
    pokingAgentId,
    revokingOthers,
    revokingAll,
    approvingDevice,
    denyingDevice,
    refresh,
    pokeAgent,
    approveDeviceCode,
    denyDeviceCode,
    decideConfirmation,
    revokeSession,
    revokeOtherSessions,
    revokeAllSessions,
    approvePendingDeviceKey: canReleaseOnThisDevice() && !previewMode ? approvePendingDeviceKey : undefined,
    denyPendingDeviceKey,
    signInRequests,
    approveSignInRequest,
    denySignInRequest,
    incomingShares,
    pendingShareId,
    acceptIncomingShare,
    declineIncomingShare,
  };
}
