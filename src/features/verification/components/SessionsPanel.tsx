import React, { useState } from 'react';
import {
  CheckCircle2,
  Globe,
  Laptop,
  Loader2,
  LogOut,
  Smartphone,
  Terminal,
  Trash2,
} from 'lucide-react';
import {
  formatIsoShort,
  formatUnixRelative,
  UiAlert,
  UiBadge,
  UiEmpty,
  type ResolvedLocale,
} from '../../../lib/ui-helpers';
import type { VerificationCopy } from '../i18n';
import type { ActiveSession } from '../types';

export interface SessionsPanelProps {
  sessions: ActiveSession[];
  locale: ResolvedLocale;
  copy: VerificationCopy['sessions'];
  pendingSessionId: string | null;
  revokingOthers: boolean;
  onRevoke: (sessionId: string) => Promise<{ ok: boolean; error?: string }>;
  onRevokeOthers: () => Promise<{ ok: boolean; error?: string }>;
}

function renderDeviceIcon(session: ActiveSession): React.ReactNode {
  const hint = `${session.surface ?? ''} ${session.platform ?? ''} ${session.device_name ?? ''}`.toLowerCase();
  if (hint.includes('ios') || hint.includes('iphone') || hint.includes('android') || hint.includes('mobile')) {
    return <Smartphone className="h-4 w-4" aria-hidden="true" />;
  }
  if (hint.includes('terminal') || hint.includes('cli') || hint.includes('ssh')) {
    return <Terminal className="h-4 w-4" aria-hidden="true" />;
  }
  if (hint.includes('panel') || hint.includes('web') || hint.includes('browser')) {
    return <Globe className="h-4 w-4" aria-hidden="true" />;
  }
  return <Laptop className="h-4 w-4" aria-hidden="true" />;
}

function formatSessionTimestamp(
  value: number | string | undefined,
  locale: ResolvedLocale
): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const asSec = value > 1e12 ? Math.floor(value / 1000) : value;
    return formatUnixRelative(asSec, locale);
  }
  if (typeof value === 'string' && value.trim()) {
    return formatIsoShort(value);
  }
  return '-';
}

export const SessionsPanel: React.FC<SessionsPanelProps> = ({
  sessions,
  locale,
  copy,
  pendingSessionId,
  revokingOthers,
  onRevoke,
  onRevokeOthers,
}) => {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [confirmingOthers, setConfirmingOthers] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
    null
  );

  const otherSessionsCount = sessions.filter((s) => !s.is_current).length;

  const handleConfirmRevoke = async (sessionId: string) => {
    setFeedback(null);
    const res = await onRevoke(sessionId);
    setConfirmingId(null);
    if (res.ok) {
      setFeedback({ kind: 'success', message: copy.revokedOk });
    } else if (res.error) {
      setFeedback({ kind: 'error', message: res.error });
    }
  };

  const handleConfirmRevokeOthers = async () => {
    setFeedback(null);
    const res = await onRevokeOthers();
    setConfirmingOthers(false);
    if (res.ok) {
      setFeedback({ kind: 'success', message: copy.revokedOthersOk });
    } else if (res.error) {
      setFeedback({ kind: 'error', message: res.error });
    }
  };

  return (
    <section
      data-testid="sessions-panel"
      aria-label={copy.title}
      className="rounded-[var(--imp-radius-lg)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-4 sm:p-5 shadow-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--imp-color-text)]">
              {copy.title}
            </h2>
            <UiBadge label={String(sessions.length)} variant="default" size="sm" />
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--imp-color-text-muted)]">
            {copy.subtitle}
          </p>
        </div>

        {otherSessionsCount > 0 && (
          <div className="flex items-center gap-2">
            {confirmingOthers ? (
              <>
                <button
                  type="button"
                  onClick={() => setConfirmingOthers(false)}
                  disabled={revokingOthers}
                  className="inline-flex min-h-[44px] items-center rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-2)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text)]"
                >
                  {copy.cancelBtn}
                </button>
                <button
                  type="button"
                  data-testid="confirm-revoke-others-btn"
                  onClick={() => void handleConfirmRevokeOthers()}
                  disabled={revokingOthers}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-danger)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
                >
                  {revokingOthers && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{copy.confirmRevokeOthersBtn}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                data-testid="revoke-others-btn"
                onClick={() => setConfirmingOthers(true)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-2)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text)] transition-colors hover:bg-[var(--imp-color-surface-3)]"
              >
                <LogOut className="h-3.5 w-3.5 text-[var(--imp-color-danger)]" aria-hidden="true" />
                <span>{copy.revokeOthersBtn}</span>
              </button>
            )}
          </div>
        )}
      </header>

      {feedback && (
        <div className="mt-3" data-testid="sessions-feedback" role="status" aria-live="polite">
          {feedback.kind === 'success' ? (
            <div className="flex items-start gap-2 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-success)]/30 bg-[var(--imp-color-success)]/10 px-3 py-2.5 text-xs text-[var(--imp-color-text)]">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--imp-color-success)]" />
              <span>{feedback.message}</span>
            </div>
          ) : (
            <UiAlert variant="error" message={feedback.message} />
          )}
        </div>
      )}

      <div className="mt-4 space-y-2.5">
        {sessions.length === 0 ? (
          <div className="rounded-[var(--imp-radius-md)] border border-dashed border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/50 py-2">
            <UiEmpty title={copy.emptyTitle} description={copy.emptyDesc} />
          </div>
        ) : (
          sessions.map((session) => {
            const isBusy = pendingSessionId === session.session_id;
            const isConfirming = confirmingId === session.session_id;
            const metaParts = [
              session.platform || session.surface,
              session.ip_address,
              session.last_seen_at
                ? `${copy.lastActive}: ${formatSessionTimestamp(session.last_seen_at, locale)}`
                : null,
            ].filter(Boolean);

            return (
              <div
                key={session.session_id}
                data-testid={`session-row-${session.session_id}`}
                className="flex flex-col gap-3 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-0)]/60 p-3.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 items-start gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--imp-radius-md)] bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text-muted)]">
                    {renderDeviceIcon(session)}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-medium text-[var(--imp-color-text)]">
                        {session.device_name || copy.unknownDevice}
                      </span>
                      {session.is_current && (
                        <UiBadge label={copy.currentBadge} variant="success" size="sm" dot />
                      )}
                    </div>
                    {metaParts.length > 0 && (
                      <p className="mt-0.5 truncate text-xs text-[var(--imp-color-text-muted)]">
                        {metaParts.join(' · ')}
                      </p>
                    )}
                  </div>
                </div>

                {!session.is_current && (
                  <div className="flex shrink-0 items-center gap-2 self-end sm:self-center">
                    {isConfirming ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setConfirmingId(null)}
                          disabled={isBusy}
                          className="inline-flex min-h-[44px] items-center rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-2)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text)]"
                        >
                          {copy.cancelBtn}
                        </button>
                        <button
                          type="button"
                          data-testid={`confirm-revoke-${session.session_id}`}
                          onClick={() => void handleConfirmRevoke(session.session_id)}
                          disabled={isBusy}
                          className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-danger)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text-on-primary)] disabled:opacity-50"
                        >
                          {isBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          <span>{copy.confirmRevokeBtn}</span>
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        data-testid={`revoke-session-${session.session_id}`}
                        onClick={() => setConfirmingId(session.session_id)}
                        className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] px-3 py-2 text-xs font-medium text-[var(--imp-color-text)] transition-colors hover:border-[var(--imp-color-danger)]/40 hover:text-[var(--imp-color-danger)]"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{copy.revokeBtn}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
};
