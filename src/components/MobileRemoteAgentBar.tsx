import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Laptop,
  Loader2,
  RefreshCw,
  Send,
  Share2,
  ShieldAlert,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import type { ConfirmationGate, GateDecision } from '@imperal/ui-kit/work';
import type { LiveAgentSession } from '../features/verification/verificationApi';

export interface MobileRemoteAgentBarProps {
  agent: LiveAgentSession;
  isRu: boolean;
  pendingGate?: ConfirmationGate | null;
  poking?: boolean;
  decidingGate?: boolean;
  onSteer: (sessionId: string, prompt: string) => Promise<void> | void;
  onWake: (sessionId: string) => Promise<void> | void;
  onRefresh?: () => void;
  onShareAgent?: (agent: LiveAgentSession) => void;
  onClose?: () => void;
  onDecideGate?: (
    confirmationId: string,
    decision: GateDecision,
    answerText?: string
  ) => Promise<void> | void;
  onOpenSecurityCenter?: () => void;
}

function getAgentStateLabel(state: LiveAgentSession['state'], isRu: boolean): string {
  switch (state) {
    case 'work':
      return isRu ? 'Работает' : 'Working';
    case 'wait':
      return isRu ? 'Ждёт ответа' : 'Waiting for you';
    case 'fail':
      return isRu ? 'Ошибка' : 'Failed';
    default:
      return isRu ? 'Ожидает' : 'Idle';
  }
}

function getAgentMachineLabel(agent: LiveAgentSession): string {
  const segments: string[] = [];
  if (agent.device) segments.push(agent.device);
  if (
    agent.surface &&
    !segments.some((s) => s.toLowerCase().includes(agent.surface!.toLowerCase()))
  ) {
    segments.push(agent.surface);
  }
  if (agent.project) {
    const folder = agent.project.split(/[\\/]/).filter(Boolean).pop() || agent.project;
    if (!segments.some((s) => s.toLowerCase() === folder.toLowerCase())) {
      segments.push(folder);
    }
  }
  return segments.join(' · ');
}

function readGateChoices(gate: ConfirmationGate | null | undefined): string[] {
  const params = gate?.params;
  if (!params || typeof params !== 'object') return [];
  const raw = params.choices ?? params.options ?? params.answers;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (typeof item === 'string') return item.trim();
      if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        const label = obj.label ?? obj.title ?? obj.value;
        if (typeof label === 'string') return label.trim();
      }
      return '';
    })
    .filter((s) => s.length > 0)
    .slice(0, 4);
}

export const MobileRemoteAgentBar: React.FC<MobileRemoteAgentBarProps> = ({
  agent,
  isRu,
  pendingGate = null,
  poking = false,
  decidingGate = false,
  onSteer,
  onWake,
  onRefresh,
  onShareAgent,
  onClose,
  onDecideGate,
  onOpenSecurityCenter,
}) => {
  const [instruction, setInstruction] = useState('');
  const [sending, setSending] = useState(false);

  const title = agent.name || agent.title || agent.project || agent.id;
  const machineLabel = getAgentMachineLabel(agent);
  const statusText = getAgentStateLabel(agent.state, isRu);
  const activeDetail = agent.need || agent.error || agent.summary || agent.task || '';
  const choices = readGateChoices(pendingGate);
  const progressPct =
    typeof agent.progress === 'number' && Number.isFinite(agent.progress)
      ? Math.max(0, Math.min(100, Math.round(agent.progress)))
      : null;

  const statusToneClass =
    agent.state === 'fail'
      ? 'text-danger'
      : agent.state === 'wait'
        ? 'text-warning'
        : agent.state === 'work'
          ? 'text-primary'
          : 'text-success';

  const statusDotClass =
    agent.state === 'fail'
      ? 'status-dot status-dot-fail'
      : agent.state === 'wait'
        ? 'status-dot status-dot-wait'
        : agent.state === 'work'
          ? 'status-dot status-dot-work'
          : 'status-dot status-dot-ok';

  const handleSteerSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = instruction.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await onSteer(agent.id, text);
      setInstruction('');
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      data-testid="mobile-remote-agent-bar"
      aria-label={title}
      className="imp-remote-agent-bar mx-3 mt-2 mb-1 p-2.5 shrink-0"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className={`${statusDotClass} shrink-0`} aria-hidden="true" />
            <span className="truncate text-xs font-semibold text-body">{title}</span>
            <span className={`shrink-0 text-2xs font-medium ${statusToneClass}`}>
              {statusText}
            </span>
          </div>
          {machineLabel && (
            <div className="mt-0.5 flex items-center gap-1 text-2xs text-muted min-w-0">
              <Laptop className="h-3 w-3 shrink-0" />
              <span className="truncate">{machineLabel}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          {onRefresh && (
            <IconButton
              size="sm"
              label={isRu ? 'Обновить статус' : 'Refresh status'}
              onClick={onRefresh}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            />
          )}
          {onShareAgent && (
            <IconButton
              size="sm"
              label={isRu ? 'Доступ и шаринг' : 'Sharing & access'}
              data-testid="remote-agent-share-btn"
              onClick={() => onShareAgent(agent)}
              icon={<Share2 className="h-3.5 w-3.5" />}
            />
          )}
          {onClose && (
            <IconButton
              size="sm"
              label={isRu ? 'Скрыть панель агента' : 'Dismiss agent bar'}
              data-testid="remote-agent-close-btn"
              onClick={onClose}
              icon={<X className="h-3.5 w-3.5" />}
            />
          )}
        </div>
      </div>

      {activeDetail && (
        <div className="imp-remote-agent-detail mt-1.5 flex items-start gap-1.5 px-2.5 py-1.5 text-xs text-body/90">
          {agent.state === 'fail' ? (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-danger" />
          ) : agent.state === 'wait' ? (
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
          ) : agent.state === 'work' ? (
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-success" />
          )}
          <span className="line-clamp-2 min-w-0 flex-1 leading-snug">{activeDetail}</span>
        </div>
      )}

      {progressPct !== null && agent.state === 'work' && (
        <div className="mt-1.5 flex items-center gap-2">
          <div className="imp-remote-agent-progress-track h-1.5 flex-1 overflow-hidden">
            <div
              className="imp-remote-agent-progress-fill h-full"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <span className="font-mono text-2xs text-muted tabular-nums">{progressPct}%</span>
        </div>
      )}

      {pendingGate && (
        <div
          data-testid="remote-agent-pending-gate"
          className="imp-remote-agent-gate mt-2 p-2 space-y-1.5"
        >
          <div className="flex items-start gap-1.5 text-xs text-body">
            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" />
            <span className="min-w-0 flex-1 leading-snug">
              {pendingGate.summary || pendingGate.action}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {onDecideGate && choices.length > 0 ? (
              choices.map((choice) => (
                <Button
                  key={choice}
                  size="xs"
                  variant="primary"
                  disabled={decidingGate}
                  onClick={() => void onDecideGate(pendingGate.confirmation_id, 'confirm', choice)}
                >
                  {choice}
                </Button>
              ))
            ) : (
              onDecideGate &&
              !pendingGate.requires_panel_release && (
                <>
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={decidingGate}
                    onClick={() => void onDecideGate(pendingGate.confirmation_id, 'confirm')}
                  >
                    {isRu ? 'Подтвердить' : 'Approve'}
                  </Button>
                  <Button
                    size="xs"
                    variant="danger"
                    disabled={decidingGate}
                    onClick={() => void onDecideGate(pendingGate.confirmation_id, 'reject')}
                  >
                    {isRu ? 'Отклонить' : 'Reject'}
                  </Button>
                </>
              )
            )}
            {onOpenSecurityCenter && (
              <Button size="xs" variant="ghost" onClick={onOpenSecurityCenter}>
                Security Center
              </Button>
            )}
          </div>
        </div>
      )}

      <form onSubmit={(e) => void handleSteerSubmit(e)} className="mt-2 flex items-center gap-1.5">
        <input
          type="text"
          value={instruction}
          onChange={(e) => setInstruction(e.target.value)}
          placeholder={
            isRu ? 'Направить агента на этой машине…' : 'Send instruction to this agent…'
          }
          data-testid="remote-agent-steer-input"
          className="imp-remote-agent-input h-9 min-w-0 flex-1 px-3 text-xs text-body placeholder:text-muted"
        />
        {instruction.trim() ? (
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={sending}
            data-testid="remote-agent-steer-send"
            leading={
              sending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )
            }
          >
            {isRu ? 'Указать' : 'Steer'}
          </Button>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={poking}
            data-testid="remote-agent-wake-btn"
            onClick={() => void onWake(agent.id)}
            leading={
              poking ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )
            }
          >
            {isRu ? 'Разбудить' : 'Wake'}
          </Button>
        )}
      </form>
    </section>
  );
};
