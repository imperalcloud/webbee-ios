import React, { useCallback, useMemo, useState } from 'react';
import {
  DeclarativeRenderer,
  ImperalUIProvider,
  type UIAction,
  type UINode,
} from '@imperal/ui-kit';
import {
  CheckCircle2,
  ExternalLink,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { UiAlert, UiBadge, UiEmpty, type ResolvedLocale } from '../../../lib/ui-helpers';
import type { VerificationCopy } from '../i18n';
import type { ConfirmationGate, GateDecision } from '../types';
import { DEFAULT_PANEL_URL } from '../verificationApi';

export interface ApprovalsPanelProps {
  gates: ConfirmationGate[];
  locale: ResolvedLocale;
  copy: VerificationCopy['approvals'];
  pendingGateId: string | null;
  panelUrl?: string;
  onDecide: (
    confirmationId: string,
    decision: GateDecision
  ) => Promise<{ ok: boolean; panelOnly?: boolean; alreadyResolved?: boolean; error?: string }>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
}

interface GateFeedback {
  kind: 'success' | 'info' | 'error';
  message: string;
}

const VALID_DECISIONS = new Set<GateDecision>(['confirm', 'cancel', 'accept', 'reject']);

export const ApprovalsPanel: React.FC<ApprovalsPanelProps> = ({
  gates,
  locale,
  copy,
  pendingGateId,
  panelUrl = DEFAULT_PANEL_URL,
  onDecide,
  onOpenExternalUrl,
}) => {
  const [feedback, setFeedback] = useState<GateFeedback | null>(null);

  const pendingGates = useMemo(
    () =>
      gates.filter((g) => {
        const st = (g.status || "pending").toLowerCase();
        return st === 'pending' || st === 'active' || st === 'open';
      }),
    [gates]
  );

  const hasMoneyGate = useMemo(
    () => pendingGates.some((g) => g.requires_panel_release || g.human_only),
    [pendingGates]
  );

  const handleOpenPanel = useCallback(() => {
    if (onOpenExternalUrl) {
      void onOpenExternalUrl(panelUrl);
      return;
    }
    if (typeof window !== 'undefined') {
      window.open(panelUrl, '_blank', 'noopener,noreferrer');
    }
  }, [onOpenExternalUrl, panelUrl]);

  const handleAction = useCallback(
    async (action: UIAction) => {
      const actionRecord = action as unknown as Record<string, unknown>;
      const actionName =
        typeof actionRecord.action === 'string'
          ? actionRecord.action
          : typeof actionRecord.event === 'string'
            ? actionRecord.event
            : '';
      if (actionName !== 'gate.decide') return;

      const payload = (actionRecord.payload ?? actionRecord.params ?? {}) as Record<
        string,
        unknown
      >;
      const confirmationId =
        typeof payload.confirmation_id === 'string' ? payload.confirmation_id : '';
      const rawDecision = typeof payload.decision === 'string' ? payload.decision : '';
      if (!confirmationId || !VALID_DECISIONS.has(rawDecision as GateDecision)) {
        return;
      }

      // Map DGateCard "cancel" button to gateway /reject (clean Bearer JWT sibling of /accept)
      const decision: GateDecision = rawDecision === "cancel" ? "reject" : (rawDecision as GateDecision);
      const targetGate = gates.find((g) => g.confirmation_id === confirmationId);
      if (targetGate?.requires_panel_release && (decision === 'confirm' || decision === 'accept')) {
        setFeedback({ kind: 'info', message: copy.panelOnlyError });
        return;
      }

      setFeedback(null);
      const result = await onDecide(confirmationId, decision);
      if (result.ok) {
        setFeedback({
          kind: 'success',
          message:
            decision === 'confirm' || decision === 'accept'
              ? copy.approvedOk
              : copy.rejectedOk,
        });
      } else if (result.panelOnly) {
        setFeedback({ kind: 'info', message: copy.panelOnlyError });
      } else if (result.alreadyResolved) {
        setFeedback({ kind: 'info', message: copy.alreadyResolved });
      } else if (result.error) {
        setFeedback({ kind: 'error', message: result.error });
      }
    },
    [copy, gates, onDecide]
  );

  return (
    <section
      data-testid="approvals-panel"
      aria-label={copy.title}
      className="rounded-[var(--imp-radius-lg)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-4 sm:p-5 shadow-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--imp-radius-md)] bg-[var(--imp-status-wait-bg)] text-[var(--imp-status-wait-ink)]">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[var(--imp-color-text)]">
                {copy.title}
              </h2>
              {pendingGates.length > 0 && (
                <UiBadge
                  label={String(pendingGates.length)}
                  variant="warning"
                  size="sm"
                  dot
                />
              )}
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--imp-color-text-muted)]">
              {copy.subtitle}
            </p>
          </div>
        </div>
      </header>

      {hasMoneyGate && (
        <div
          data-testid="money-gate-notice"
          className="mt-4 flex flex-col gap-3 rounded-[var(--imp-radius-md)] border border-[var(--imp-gate-money-ink)]/25 bg-[var(--imp-gate-money-bg)] p-3.5 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--imp-gate-money-ink)]">
              {copy.moneyBannerTitle}
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--imp-color-text-muted)]">
              {copy.moneyBannerDesc}
            </p>
          </div>
          <button
            type="button"
            data-testid="open-panel-release-btn"
            onClick={handleOpenPanel}
            className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--imp-color-text)] transition-colors hover:bg-[var(--imp-color-surface-2)]"
          >
            <span>{copy.openPanelBtn}</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      )}

      {feedback && (
        <div className="mt-3" data-testid="approvals-feedback" role="status" aria-live="polite">
          {feedback.kind === 'success' ? (
            <div className="flex items-start gap-2 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-success)]/30 bg-[var(--imp-color-success)]/10 px-3 py-2.5 text-xs text-[var(--imp-color-text)]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--imp-color-success)]" />
              <span>{feedback.message}</span>
            </div>
          ) : (
            <UiAlert
              variant={feedback.kind === 'error' ? 'error' : 'info'}
              message={feedback.message}
            />
          )}
        </div>
      )}

      <div className="mt-4 space-y-3">
        {gates.length === 0 ? (
          <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/50 py-2">
            <UiEmpty title={copy.emptyTitle} description={copy.emptyDesc} />
          </div>
        ) : (
          <ImperalUIProvider locale={locale} contained onAction={handleAction}>
            <div className="space-y-3">
              {gates.map((gate) => {
                const isBusy = pendingGateId === gate.confirmation_id;
                const gateNode: UINode = {
                  id: `gate-${gate.confirmation_id}`,
                  type: 'gatecard',
                  props: {
                    confirmation_id: gate.confirmation_id,
                    action: gate.action,
                    app_id: gate.app_id,
                    params: gate.params,
                    user_id: gate.user_id,
                    status: gate.status,
                    created_at: gate.created_at,
                    ttl: gate.ttl,
                    requires_panel_release: gate.requires_panel_release,
                    human_only: gate.human_only,
                    released_via: gate.released_via,
                    released_at: gate.released_at,
                    on_decide: {
                      type: 'event',
                      action: 'gate.decide',
                    },
                  },
                };

                return (
                  <div
                    key={gate.confirmation_id}
                    data-testid={`approval-card-${gate.confirmation_id}`}
                    className={isBusy ? 'opacity-70 pointer-events-none transition-opacity' : ''}
                  >
                    <DeclarativeRenderer node={gateNode} />
                    {gate.requires_panel_release &&
                      (gate.status || "pending").toLowerCase() === 'pending' && (
                        <div className="mt-2 flex items-center justify-end">
                          <button
                            type="button"
                            onClick={handleOpenPanel}
                            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-surface-2)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text)] transition-colors hover:bg-[var(--imp-color-surface-3)]"
                          >
                            <ShieldCheck className="h-3.5 w-3.5 text-[var(--imp-color-primary)]" />
                            <span>{copy.openPanelBtn}</span>
                            <ExternalLink className="h-3.5 w-3.5 opacity-70" />
                          </button>
                        </div>
                      )}
                  </div>
                );
              })}
            </div>
          </ImperalUIProvider>
        )}
      </div>
    </section>
  );
};
