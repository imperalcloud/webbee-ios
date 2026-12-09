import React, { useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, ShieldCheck, ShieldOff } from 'lucide-react';
import { UiAlert } from '../../../lib/ui-helpers';
import { formatDeviceCodeInput, normalizeDeviceCode } from '../verificationApi';
import type { VerificationCopy } from '../i18n';
import type { DeviceApproveResponse, DeviceDenyResponse } from '../types';

export interface DeviceVerifyCardProps {
  copy: VerificationCopy['device'];
  busy?: boolean;
  denying?: boolean;
  onApprove: (normalizedCode: string) => Promise<DeviceApproveResponse>;
  onDeny?: (normalizedCode: string) => Promise<DeviceDenyResponse>;
}

export const DeviceVerifyCard: React.FC<DeviceVerifyCardProps> = ({
  copy,
  busy = false,
  denying = false,
  onApprove,
  onDeny,
}) => {
  const [rawCode, setRawCode] = useState('');
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'info' | 'error';
    message: string;
  } | null>(null);

  const normalized = normalizeDeviceCode(rawCode);
  const isPending = busy || denying;
  const canSubmit = normalized.length >= 4 && !isPending;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (normalized.length < 4) {
      setFeedback({ kind: 'error', message: copy.invalidCode });
      return;
    }
    setFeedback(null);
    try {
      const res = await onApprove(normalized);
      const clientSuffix = res.client_name ? ` (${res.client_name})` : '';
      setFeedback({
        kind: 'success',
        message: `${copy.successTitle} ${copy.successDesc}${clientSuffix}`,
      });
      setRawCode('');
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : copy.invalidCode,
      });
    }
  };

  const handleDeny = async () => {
    if (!onDeny) return;
    if (normalized.length < 4) {
      setFeedback({ kind: 'error', message: copy.invalidCode });
      return;
    }
    setFeedback(null);
    try {
      const res = await onDeny(normalized);
      if (res.unsupported) {
        setFeedback({
          kind: 'info',
          message: copy.denyUnavailable,
        });
        return;
      }
      setFeedback({
        kind: 'info',
        message: `${copy.deniedTitle} ${copy.deniedDesc}`,
      });
      setRawCode('');
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : copy.invalidCode,
      });
    }
  };

  return (
    <section
      data-testid="verification-device-card"
      className="rounded-[var(--imp-radius-lg)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-card)] p-4 sm:p-5 shadow-xs"
    >
      <div className="flex items-start gap-3">
        <div
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--imp-radius-md)] bg-[var(--imp-color-primary-soft,rgba(37,99,235,0.12))] text-[var(--imp-color-primary)]"
          aria-hidden="true"
        >
          <KeyRound className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold tracking-tight text-[var(--imp-color-text)]">
            {copy.title}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-[var(--imp-color-text-muted)]">
            {copy.subtitle}
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <div>
          <label
            htmlFor="imp-device-code-input"
            className="mb-1.5 block text-xs font-medium text-[var(--imp-color-text-muted)]"
          >
            {copy.inputLabel}
          </label>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <input
              id="imp-device-code-input"
              data-testid="device-code-input"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="one-time-code"
              autoCorrect="off"
              spellCheck={false}
              maxLength={12}
              value={rawCode}
              disabled={isPending}
              onChange={(e) => {
                setRawCode(formatDeviceCodeInput(e.target.value));
                if (feedback) setFeedback(null);
              }}
              placeholder={copy.inputPlaceholder}
              className="min-h-[44px] flex-1 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-input)] px-3.5 py-2.5 font-mono text-base font-semibold tracking-[0.18em] text-[var(--imp-color-text)] placeholder:font-normal placeholder:tracking-[0.12em] placeholder:text-[var(--imp-color-text-placeholder)] focus:border-[var(--imp-color-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--imp-color-primary)]/20 disabled:opacity-60"
            />
            <div className="flex flex-wrap items-stretch gap-2 sm:flex-nowrap">
              <button
                type="submit"
                data-testid="device-code-submit"
                disabled={!canSubmit}
                className="inline-flex min-h-[44px] flex-1 shrink-0 items-center justify-center gap-2 rounded-[var(--imp-radius-md)] bg-[var(--imp-color-primary)] px-4 py-2.5 text-sm font-medium text-[var(--imp-color-text-on-primary)] transition-opacity hover:opacity-95 active:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 sm:flex-initial"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>{copy.approvingBtn}</span>
                  </>
                ) : (
                  <>
                    <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{copy.approveBtn}</span>
                  </>
                )}
              </button>
              {onDeny && (
                <button
                  type="button"
                  data-testid="device-code-deny"
                  disabled={!canSubmit}
                  onClick={() => void handleDeny()}
                  className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border)] bg-[var(--imp-color-surface-2)] px-3.5 py-2.5 text-sm font-medium text-[var(--imp-status-fail-ink)] transition-colors hover:bg-[var(--imp-status-fail-bg)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {denying ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>{copy.denyingBtn}</span>
                    </>
                  ) : (
                    <>
                      <ShieldOff className="h-4 w-4" aria-hidden="true" />
                      <span>{copy.denyBtn}</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          <p className="mt-1.5 text-[11px] text-[var(--imp-color-text-subtle)]">
            {copy.helperText}
          </p>
        </div>

        {feedback && (
          <div data-testid="device-code-feedback" role="status" aria-live="polite">
            {feedback.kind === 'success' ? (
              <div className="flex items-start gap-2 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-success)]/30 bg-[var(--imp-color-success)]/10 px-3 py-2.5 text-xs text-[var(--imp-color-text)]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--imp-color-success)]" />
                <span>{feedback.message}</span>
              </div>
            ) : feedback.kind === 'info' ? (
              <UiAlert variant="info" message={feedback.message} />
            ) : (
              <UiAlert variant="error" message={feedback.message} />
            )}
          </div>
        )}
      </form>
    </section>
  );
};
