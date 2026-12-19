import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildPreviewVerificationSnapshot,
  VerificationApiClient,
  VerificationApiError,
} from './verificationApi';
import type {
  ActiveSession,
  ConfirmationGate,
  DeviceApproveResponse,
  DeviceDenyResponse,
  GateDecision,
  OrchestraAgentSession,
  OrchestraRoomSummary,
  VerificationSnapshot,
} from '@imperal/ui-kit/work';

export interface UseVerificationCenterOptions {
  /** Bearer JWT for auth.imperal.io. When absent and previewMode is false, client stays unauthenticated. */
  token: string | null;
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
  agents: OrchestraAgentSession[];
  rooms: OrchestraRoomSummary[];
  loading: boolean;
  refreshing: boolean;
  /** Number of pending confirmations + agents waiting on user input. */
  attentionCount: number;
  pendingGateId: string | null;
  pendingSessionId: string | null;
  revokingOthers: boolean;
  approvingDevice: boolean;
  denyingDevice: boolean;
  refresh: () => Promise<void>;
  approveDeviceCode: (rawCode: string) => Promise<DeviceApproveResponse>;
  denyDeviceCode: (rawCode: string) => Promise<DeviceDenyResponse>;
  decideConfirmation: (
    confirmationId: string,
    decision: GateDecision
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  revokeSession: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  revokeOtherSessions: () => Promise<{ ok: boolean; revokedCount?: number; error?: string }>;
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
    token,
    gatewayUrl,
    previewMode = false,
    pollIntervalMs = 15_000,
    enabled = true,
  } = options;

  const client = useMemo(
    () => new VerificationApiClient({ token, gatewayUrl }),
    [token, gatewayUrl]
  );

  const [snapshot, setSnapshot] = useState<VerificationSnapshot>(() =>
    previewMode ? buildPreviewVerificationSnapshot() : EMPTY_SNAPSHOT
  );
  const [loading, setLoading] = useState<boolean>(!previewMode && Boolean(token));
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [pendingGateId, setPendingGateId] = useState<string | null>(null);
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null);
  const [revokingOthers, setRevokingOthers] = useState<boolean>(false);
  const [approvingDevice, setApprovingDevice] = useState<boolean>(false);
  const [denyingDevice, setDenyingDevice] = useState<boolean>(false);

  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (previewMode) {
      setSnapshot(buildPreviewVerificationSnapshot());
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (!token) {
      setSnapshot(EMPTY_SNAPSHOT);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      const next = await client.loadSnapshot();
      if (mountedRef.current) {
        setSnapshot(next);
      }
    } finally {
      inFlightRef.current = false;
      if (mountedRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [client, previewMode, token]);

  useEffect(() => {
    if (!enabled) return;
    void refresh();
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || previewMode || !token || pollIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      void refresh();
    }, pollIntervalMs);
    return () => window.clearInterval(timer);
  }, [enabled, pollIntervalMs, previewMode, refresh, token]);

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
    async (confirmationId: string, decision: GateDecision) => {
      setPendingGateId(confirmationId);
      try {
        if (previewMode) {
          const nextStatus =
            decision === 'confirm' || decision === 'accept' ? 'confirmed' : 'cancelled';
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

        const res = await client.decideConfirmation(confirmationId, decision);
        if (mountedRef.current) {
          setSnapshot((prev) => ({
            ...prev,
            confirmations: prev.confirmations.map((g) =>
              g.confirmation_id === confirmationId
                ? {
                    ...g,
                    status: res.status || (decision === 'confirm' ? 'confirmed' : 'cancelled'),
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
          return { ok: false, error: err.detail };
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

  const pendingConfirmations = useMemo(
    () =>
      snapshot.confirmations.filter((g) => {
        const s = (g.status || 'pending').toLowerCase();
        return s === 'pending' || s === 'active' || s === 'open' || s === 'awaiting';
      }),
    [snapshot.confirmations]
  );

  const waitingAgentsCount = useMemo(
    () => snapshot.agents.filter((a) => a.state === 'wait' || a.state === 'fail').length,
    [snapshot.agents]
  );

  const attentionCount = pendingConfirmations.length + waitingAgentsCount;

  return {
    snapshot,
    confirmations: snapshot.confirmations,
    pendingConfirmations,
    sessions: snapshot.sessions,
    agents: snapshot.agents,
    rooms: snapshot.rooms,
    loading,
    refreshing,
    attentionCount,
    pendingGateId,
    pendingSessionId,
    revokingOthers,
    approvingDevice,
    denyingDevice,
    refresh,
    approveDeviceCode,
    denyDeviceCode,
    decideConfirmation,
    revokeSession,
    revokeOtherSessions,
  };
}
