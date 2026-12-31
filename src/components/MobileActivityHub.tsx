import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AgentReplyBox,
  LocalTasksPanel,
  RemoteControlPanel,
  ServersQuickList,
  UnifiedSessionsHub,
  formatRemoteControlSummary,
  gateOptions,
  normalizeTaskPhase,
  type ConfirmationGate,
  type DecisionRequestOptions,
  type GateDecision,
  type LocalTaskItem,
  type OrchestraRoomSummary,
  type RemoteControlSavePayload,
  type ServerQuickAddInput,
  type ServerQuickItem,
} from '@imperal/ui-kit/work';
import type { LiveAgentSession } from '../features/verification/verificationApi';
import { isRealLiveAgent } from '../features/verification/verificationApi';
import {
  addServerConnection,
  buildRemoteNodeItems,
  buildRemotePlaceOptions,
  cancelActiveTask,
  getCodingRemoteStatus,
  listActiveTasks,
  listServerConnections,
  removeServerConnection,
  saveCodingRemoteRoute,
  testServerConnection,
  turnOffCodingRemoteEverywhere,
  type CodingRemoteStatus,
} from '../lib/activityCenterApi';
import { canReleaseOnThisDevice } from '../lib/deviceRelease';
import { connectionsSettingsUrl } from '../lib/panelLinks';

export interface MobileActivityHubProps {
  open: boolean;
  signedIn: boolean;
  previewMode?: boolean;
  panelUrl?: string;
  agents: LiveAgentSession[];
  rooms: OrchestraRoomSummary[];
  refreshing: boolean;
  attentionCount: number;
  pendingConfirmations: ConfirmationGate[];
  pendingGateId: string | null;
  onRefresh: () => Promise<void>;
  onSelectAgent: (agent: LiveAgentSession) => void;
  onOpenSecurity: () => void;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  onDecideConfirmation: (
    confirmationId: string,
    decision: GateDecision,
    options?: DecisionRequestOptions
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  onPokeAgent: (
    sessionId: string,
    prompt?: string,
    ownerId?: string | null
  ) => Promise<{ ok: boolean; status?: string; attachHint?: string; error?: string }>;
}

const PREVIEW_SERVERS: ServerQuickItem[] = [
  {
    id: 'srv_prod_eu',
    label: 'eu-prod-01',
    endpoint: '66.78.41.10:22',
    username: 'deploy',
    status: 'connected',
  },
  {
    id: 'srv_stage_us',
    label: 'us-stage-02',
    endpoint: '10.24.0.18:22',
    username: 'ubuntu',
    status: 'pending',
  },
];

const PREVIEW_TASKS: LocalTaskItem[] = [
  {
    id: 'task_ios_sync',
    title: 'Sync @imperal/ui-kit v0.20.2',
    status: 'running',
    stage: 'Verifying mobile Activity Center',
    progress: 78,
    source: 'cloud',
    kind: 'agent',
  },
  {
    id: 'task_contract_audit',
    title: 'Gateway contract parity audit',
    status: 'done',
    stage: '47/47 Rust tests passed',
    progress: 100,
    source: 'cloud',
    kind: 'job',
  },
];

const PREVIEW_REMOTE: CodingRemoteStatus = {
  account: {
    enabled: true,
    places: ['web', 'tg', 'ios'],
  },
  tabs: [
    {
      sessionId: 'preview-agent-1',
      title: 'webbee-ios (main)',
      live: true,
      route: { enabled: true, places: ['web', 'tg', 'ios'] },
    },
  ],
  telegramLinked: true,
  placesAvailable: {
    web: { ok: true },
    tg: { ok: true },
    ios: { ok: true },
    desktop: { ok: true },
  },
};

function errorText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  return String(err || 'Request failed');
}

export const MobileActivityHub: React.FC<MobileActivityHubProps> = ({
  open,
  signedIn,
  previewMode = false,
  panelUrl,
  agents,
  rooms,
  refreshing,
  attentionCount,
  pendingConfirmations,
  pendingGateId,
  onRefresh,
  onSelectAgent,
  onOpenSecurity,
  onOpenExternalUrl,
  onDecideConfirmation,
  onPokeAgent,
}) => {
  const [servers, setServers] = useState<ServerQuickItem[]>(() =>
    previewMode ? PREVIEW_SERVERS : []
  );
  const [serversState, setServersState] = useState<'loading' | 'ok' | 'not_on_plan' | 'error'>(
    previewMode ? 'ok' : 'loading'
  );
  const [serversError, setServersError] = useState<string | null>(null);

  const [tasks, setTasks] = useState<LocalTaskItem[]>(() => (previewMode ? PREVIEW_TASKS : []));
  const [tasksLoading, setTasksLoading] = useState<boolean>(!previewMode);
  const [tasksError, setTasksError] = useState<string | null>(null);

  const [remoteStatus, setRemoteStatus] = useState<CodingRemoteStatus | null>(() =>
    previewMode ? PREVIEW_REMOTE : null
  );
  const [remoteLoading, setRemoteLoading] = useState<boolean>(!previewMode);
  const [remoteSaving, setRemoteSaving] = useState<boolean>(false);
  const [remoteError, setRemoteError] = useState<string | null>(null);

  const liveAgents = useMemo(() => agents.filter((a) => isRealLiveAgent(a)), [agents]);

  const loadServers = useCallback(async () => {
    if (previewMode) {
      setServers(PREVIEW_SERVERS);
      setServersState('ok');
      setServersError(null);
      return;
    }
    if (!signedIn) return;
    setServersState('loading');
    setServersError(null);
    try {
      const res = await listServerConnections();
      setServers(res.items);
      setServersState(res.state);
    } catch (err) {
      setServersState('error');
      setServersError(errorText(err));
    }
  }, [previewMode, signedIn]);

  const loadTasks = useCallback(async () => {
    if (previewMode) {
      setTasks(PREVIEW_TASKS);
      setTasksLoading(false);
      setTasksError(null);
      return;
    }
    if (!signedIn) return;
    setTasksLoading(true);
    setTasksError(null);
    try {
      const list = await listActiveTasks();
      setTasks(list);
    } catch (err) {
      setTasksError(errorText(err));
    } finally {
      setTasksLoading(false);
    }
  }, [previewMode, signedIn]);

  const loadRemote = useCallback(async () => {
    if (previewMode) {
      setRemoteStatus(PREVIEW_REMOTE);
      setRemoteLoading(false);
      setRemoteError(null);
      return;
    }
    if (!signedIn) return;
    setRemoteLoading(true);
    setRemoteError(null);
    try {
      const status = await getCodingRemoteStatus();
      setRemoteStatus(status);
    } catch (err) {
      setRemoteError(errorText(err));
    } finally {
      setRemoteLoading(false);
    }
  }, [previewMode, signedIn]);

  const refreshAll = useCallback(async () => {
    await Promise.allSettled([onRefresh(), loadServers(), loadTasks(), loadRemote()]);
  }, [onRefresh, loadServers, loadTasks, loadRemote]);

  useEffect(() => {
    if (!open) return;
    void Promise.allSettled([loadServers(), loadTasks(), loadRemote()]);
  }, [open, loadServers, loadTasks, loadRemote]);

  const handleTestServer = useCallback(
    async (id: string) => {
      if (previewMode) {
        return { ok: true, detail: 'SSH handshake OK (18 ms)' };
      }
      const res = await testServerConnection(id);
      void loadServers();
      return { ok: res.ok, detail: res.detail ?? undefined };
    },
    [previewMode, loadServers]
  );

  const handleRemoveServer = useCallback(
    async (id: string) => {
      if (previewMode) {
        setServers((prev) => prev.filter((item) => item.id !== id));
        return { ok: true };
      }
      try {
        await removeServerConnection(id);
        await loadServers();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorText(err) };
      }
    },
    [previewMode, loadServers]
  );

  const handleAddServer = useCallback(
    async (input: ServerQuickAddInput) => {
      if (previewMode) {
        setServers((prev) => [
          ...prev,
          {
            id: `srv_${Date.now()}`,
            label: input.label || input.endpoint,
            endpoint: input.endpoint,
            username: input.username,
            status: 'pending',
          },
        ]);
        return { ok: true };
      }
      try {
        await addServerConnection(input);
        await loadServers();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorText(err) };
      }
    },
    [previewMode, loadServers]
  );

  const handleManageServers = useCallback(() => {
    const url = connectionsSettingsUrl(panelUrl);
    if (onOpenExternalUrl) {
      void onOpenExternalUrl(url);
    } else if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, [onOpenExternalUrl, panelUrl]);

  const handleToggleRemoteEnabled = useCallback(
    async (enabled: boolean) => {
      if (previewMode) {
        setRemoteStatus((prev) => {
          const base = prev ?? PREVIEW_REMOTE;
          const places = enabled
            ? base.account.places.length > 0
              ? base.account.places
              : ['web', 'ios']
            : [];
          return { ...base, account: { enabled, places } };
        });
        return { ok: true };
      }
      setRemoteSaving(true);
      setRemoteError(null);
      try {
        const currentPlaces = remoteStatus?.account.places ?? [];
        const nextPlaces = enabled
          ? currentPlaces.length > 0
            ? currentPlaces
            : ['web', 'ios']
          : [];
        const updated = await saveCodingRemoteRoute({ enabled, places: nextPlaces });
        setRemoteStatus(updated);
        return { ok: true };
      } catch (err) {
        const msg = errorText(err);
        setRemoteError(msg);
        return { ok: false, error: msg };
      } finally {
        setRemoteSaving(false);
      }
    },
    [previewMode, remoteStatus]
  );

  const handleSaveRemote = useCallback(
    async (payload: RemoteControlSavePayload) => {
      if (previewMode) {
        setRemoteStatus((prev) => {
          const base = prev ?? PREVIEW_REMOTE;
          return {
            ...base,
            account: {
              enabled: payload.enabled && payload.places.length > 0,
              places: payload.enabled ? payload.places : [],
            },
          };
        });
        return { ok: true };
      }
      setRemoteSaving(true);
      setRemoteError(null);
      try {
        const route =
          payload.inheritAccount && payload.sessionId
            ? remoteStatus?.account ?? { enabled: false, places: [] }
            : { enabled: payload.enabled, places: payload.places };
        const updated = await saveCodingRemoteRoute(route, payload.sessionId);
        setRemoteStatus(updated);
        return { ok: true };
      } catch (err) {
        const msg = errorText(err);
        setRemoteError(msg);
        return { ok: false, error: msg };
      } finally {
        setRemoteSaving(false);
      }
    },
    [previewMode, remoteStatus]
  );

  const handleToggleRemoteNode = useCallback(
    async (nodeId: string, enabled: boolean) => {
      if (previewMode) {
        setRemoteStatus((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            tabs: prev.tabs.map((tab) =>
              tab.sessionId === nodeId
                ? {
                    ...tab,
                    route: {
                      enabled,
                      places: enabled ? prev.account.places : [],
                    },
                  }
                : tab
            ),
          };
        });
        return { ok: true };
      }
      setRemoteSaving(true);
      setRemoteError(null);
      try {
        const fallbackPlaces =
          remoteStatus?.account.places && remoteStatus.account.places.length > 0
            ? remoteStatus.account.places
            : ['web', 'ios'];
        const updated = await saveCodingRemoteRoute(
          { enabled, places: enabled ? fallbackPlaces : [] },
          nodeId
        );
        setRemoteStatus(updated);
        return { ok: true };
      } catch (err) {
        const msg = errorText(err);
        setRemoteError(msg);
        return { ok: false, error: msg };
      } finally {
        setRemoteSaving(false);
      }
    },
    [previewMode, remoteStatus]
  );

  const handleTurnOffRemoteEverywhere = useCallback(async () => {
    if (previewMode) {
      setRemoteStatus((prev) =>
        prev
          ? {
              ...prev,
              account: { enabled: false, places: [] },
              tabs: prev.tabs.map((t) => ({ ...t, route: { enabled: false, places: [] } })),
            }
          : prev
      );
      return { ok: true };
    }
    setRemoteSaving(true);
    setRemoteError(null);
    try {
      const updated = await turnOffCodingRemoteEverywhere();
      setRemoteStatus(updated);
      return { ok: true };
    } catch (err) {
      const msg = errorText(err);
      setRemoteError(msg);
      return { ok: false, error: msg };
    } finally {
      setRemoteSaving(false);
    }
  }, [previewMode]);

  const localWork = useMemo(() => {
    const running = tasks.filter((item) => normalizeTaskPhase(item.status) === 'running').length;
    return {
      running,
      held: pendingConfirmations.length,
    };
  }, [tasks, pendingConfirmations.length]);

  const remoteSummaryModel = useMemo(() => {
    if (!remoteStatus) return undefined;
    const accountOn = remoteStatus.account.enabled && remoteStatus.account.places.length > 0;
    const accountSummary = formatRemoteControlSummary(accountOn, remoteStatus.account.places);
    return {
      accountOn,
      accountSummary,
      routeFor: (sessionId: string): string | null => {
        const tab = remoteStatus.tabs.find((t) => t.sessionId === sessionId);
        const eff = tab?.route ?? remoteStatus.account;
        if (!eff.enabled || eff.places.length === 0) return null;
        return formatRemoteControlSummary(eff.enabled, eff.places);
      },
    };
  }, [remoteStatus]);

  const remotePlaceOptions = useMemo(
    () => buildRemotePlaceOptions(remoteStatus),
    [remoteStatus]
  );

  const remoteNodes = useMemo(
    () => buildRemoteNodeItems(remoteStatus, formatRemoteControlSummary),
    [remoteStatus]
  );

  const agentById = useMemo(() => {
    const map = new Map<string, LiveAgentSession>();
    for (const ag of liveAgents) {
      map.set(ag.id, ag);
    }
    return map;
  }, [liveAgents]);

  const canReleaseHere = canReleaseOnThisDevice();

  const renderRemotePanel = useCallback(
    (onDone: () => void) => (
      <RemoteControlPanel
        compact
        enabled={remoteStatus?.account.enabled ?? false}
        selectedPlaces={remoteStatus?.account.places ?? []}
        places={remotePlaceOptions}
        nodes={remoteNodes}
        loading={remoteLoading}
        saving={remoteSaving}
        error={remoteError}
        onToggleEnabled={handleToggleRemoteEnabled}
        onSave={handleSaveRemote}
        onToggleNode={handleToggleRemoteNode}
        onTurnOffEverywhere={handleTurnOffRemoteEverywhere}
        onRetry={() => void loadRemote()}
        onDone={onDone}
        testId="mobile-activity-remote-panel"
      />
    ),
    [
      remoteStatus,
      remotePlaceOptions,
      remoteNodes,
      remoteLoading,
      remoteSaving,
      remoteError,
      handleToggleRemoteEnabled,
      handleSaveRemote,
      handleToggleRemoteNode,
      handleTurnOffRemoteEverywhere,
      loadRemote,
    ]
  );

  const renderReplyBox = useCallback(
    (sessionId: string) => {
      const agent = agentById.get(sessionId);
      const pendingGate =
        pendingConfirmations.find((g) => {
          const rec = g as unknown as Record<string, unknown>;
          const gateSession =
            typeof rec.session_id === 'string'
              ? rec.session_id
              : typeof rec.conversation_id === 'string'
                ? rec.conversation_id
                : '';
          return gateSession === sessionId || (agent?.conversation_id && gateSession === agent.conversation_id);
        }) ?? null;
      const options = pendingGate ? gateOptions(pendingGate) : undefined;
      return (
        <AgentReplyBox
          sessionId={sessionId}
          waitingFor={agent?.question ?? null}
          options={options}
          pendingGate={pendingGate}
          onDecideGate={onDecideConfirmation}
          canReleaseHere={canReleaseHere}
          onOpenPendingControl={onOpenSecurity}
          onSend={async (text) => {
            if (previewMode) {
              return { ok: true, message: 'Sent (preview)' };
            }
            const res = await onPokeAgent(sessionId, text, agent?.owner_id ?? null);
            return { ok: res.ok, error: res.error };
          }}
          onSent={() => void onRefresh()}
          testId={`mobile-activity-reply-${sessionId}`}
        />
      );
    },
    [
      agentById,
      pendingConfirmations,
      onDecideConfirmation,
      canReleaseHere,
      onOpenSecurity,
      previewMode,
      onPokeAgent,
      onRefresh,
    ]
  );

  const serversPanel = useMemo(
    () => (
      <ServersQuickList
        items={servers}
        state={serversState}
        loading={serversState === 'loading'}
        error={serversError}
        onTest={handleTestServer}
        onRemove={handleRemoveServer}
        onAdd={handleAddServer}
        onManage={handleManageServers}
        onRetry={() => void loadServers()}
        testId="mobile-activity-servers-list"
      />
    ),
    [
      servers,
      serversState,
      serversError,
      handleTestServer,
      handleRemoveServer,
      handleAddServer,
      handleManageServers,
      loadServers,
    ]
  );

  const handleStopTask = useCallback(
    async (item: LocalTaskItem) => {
      if (previewMode) {
        setTasks((prev) =>
          prev.map((t) => (t.id === item.id ? { ...t, status: 'stopped', canStop: false } : t))
        );
        return { ok: true };
      }
      try {
        await cancelActiveTask(item.id);
        await loadTasks();
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorText(err) };
      }
    },
    [previewMode, loadTasks]
  );

  const tasksPanel = useMemo(
    () => (
      <LocalTasksPanel
        items={tasks}
        loading={tasksLoading}
        error={tasksError}
        onStop={handleStopTask}
        onRefresh={loadTasks}
        onSelectSession={(sessionId) => {
          const ag = agentById.get(sessionId);
          if (ag) onSelectAgent(ag);
        }}
        testId="mobile-activity-tasks-panel"
      />
    ),
    [tasks, tasksLoading, tasksError, handleStopTask, loadTasks, agentById, onSelectAgent]
  );

  return (
    <UnifiedSessionsHub
      agents={liveAgents}
      rooms={rooms}
      variant="sheet"
      refreshing={refreshing}
      onRefresh={refreshAll}
      onSelectAgent={onSelectAgent}
      onOpenPendingControl={onOpenSecurity}
      onManageServers={handleManageServers}
      pendingAttentionCount={attentionCount}
      pendingConfirmations={pendingConfirmations}
      pendingGateId={pendingGateId}
      onDecideConfirmation={onDecideConfirmation}
      canReleaseHere={canReleaseHere}
      localWork={localWork}
      remote={remoteSummaryModel}
      renderRemotePanel={renderRemotePanel}
      serversPanel={serversPanel}
      tasksPanel={tasksPanel}
      renderReplyBox={renderReplyBox}
    />
  );
};
