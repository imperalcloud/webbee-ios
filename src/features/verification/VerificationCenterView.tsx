import React, { useEffect, useMemo, useState } from 'react';
import {
  Bot,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import {
  UiAlert,
  UiBadge,
  formatUnixRelative,
  resolveLocale,
  type ResolvedLocale,
} from '../../lib/ui-helpers';
import { AgentsPanel } from './components/AgentsPanel';
import { ApprovalsPanel } from './components/ApprovalsPanel';
import { DeviceVerifyCard } from './components/DeviceVerifyCard';
import { SessionsPanel } from './components/SessionsPanel';
import { getVerificationCopy } from './i18n';
import {
  useVerificationCenter,
  type UseVerificationCenterResult,
} from './useVerificationCenter';

import type { VerificationSection } from './types';

type ConcreteVerificationSection = Exclude<VerificationSection, 'all'>;

const ALL_CONCRETE_SECTIONS: ConcreteVerificationSection[] = [
  'approvals',
  'device',
  'sessions',
  'agents',
];

function resolveAllowedSections(
  sections?: VerificationSection[]
): ConcreteVerificationSection[] {
  if (!sections || sections.length === 0 || sections.includes('all')) {
    return ALL_CONCRETE_SECTIONS;
  }
  const unique: ConcreteVerificationSection[] = [];
  for (const s of sections) {
    if (
      (s === 'approvals' || s === 'device' || s === 'sessions' || s === 'agents') &&
      !unique.includes(s)
    ) {
      unique.push(s);
    }
  }
  return unique.length > 0 ? unique : ALL_CONCRETE_SECTIONS;
}

export interface VerificationCenterViewProps {
  /** Bearer JWT for auth.imperal.io. */
  token: string | null;
  gatewayUrl?: string;
  panelUrl?: string;
  /** Language override ('en' | 'ru' | 'auto'). */
  language?: string;
  /** Deterministic demo mode for previews/tests without network calls. */
  previewMode?: boolean;
  /** Compact layout flag for mobile sheets and desktop tray popovers. */
  compact?: boolean;
  /** Optional subset of sections to render (e.g. ["approvals", "device", "sessions"] for Security popover). */
  sections?: VerificationSection[];
  /** Optional shared hook instance to avoid duplicate polling across Security & Activity views. */
  controller?: UseVerificationCenterResult;
  /** Hide the top hero header when embedded inside a sheet or popover that already has a title bar. */
  hideHeader?: boolean;
  /** Optional handler to open external URLs (e.g. Tauri opener plugin for panel money gates). */
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
  /** Initial active filter tab. */
  initialSection?: VerificationSection;
  className?: string;
}

export const VerificationCenterView: React.FC<VerificationCenterViewProps> = ({
  token,
  gatewayUrl,
  panelUrl,
  language = 'auto',
  previewMode = false,
  compact = false,
  sections,
  controller,
  hideHeader = false,
  onOpenExternalUrl,
  initialSection = 'all',
  className = '',
}) => {
  const locale: ResolvedLocale = resolveLocale(language);
  const copy = useMemo(() => getVerificationCopy(locale), [locale]);

  const allowedSections = useMemo(
    () => resolveAllowedSections(sections),
    [sections]
  );

  const normalizeSection = (candidate: VerificationSection): VerificationSection => {
    if (allowedSections.length === 1) {
      return allowedSections[0];
    }
    if (candidate === 'all') {
      return 'all';
    }
    return allowedSections.includes(candidate) ? candidate : 'all';
  };

  const [activeSection, setActiveSection] = useState<VerificationSection>(() =>
    normalizeSection(initialSection)
  );

  useEffect(() => {
    setActiveSection((prev) => normalizeSection(prev));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowedSections.join(',')]);

  const internalVc = useVerificationCenter({
    token,
    gatewayUrl,
    previewMode,
    enabled: !controller,
  });

  const vc = controller ?? internalVc;

  const isAuthenticated = previewMode || Boolean(token && token.trim());

  const sectionTabs: Array<{
    id: VerificationSection;
    label: string;
    badge?: number;
  }> = useMemo(() => {
    const tabs: Array<{
      id: VerificationSection;
      label: string;
      badge?: number;
    }> = [];
    if (allowedSections.length > 1) {
      tabs.push({ id: 'all', label: copy.tabs.all });
    }
    for (const sec of allowedSections) {
      if (sec === 'approvals') {
        tabs.push({
          id: 'approvals',
          label: copy.tabs.approvals,
          badge: vc.pendingConfirmations.length || undefined,
        });
      } else if (sec === 'device') {
        tabs.push({ id: 'device', label: copy.tabs.device });
      } else if (sec === 'sessions') {
        tabs.push({
          id: 'sessions',
          label: copy.tabs.sessions,
          badge: vc.sessions.length || undefined,
        });
      } else if (sec === 'agents') {
        tabs.push({
          id: 'agents',
          label: copy.tabs.agents,
          badge: vc.agents.length || undefined,
        });
      }
    }
    return tabs;
  }, [
    allowedSections,
    copy.tabs,
    vc.pendingConfirmations.length,
    vc.sessions.length,
    vc.agents.length,
  ]);

  const allowApprovals = allowedSections.includes('approvals');
  const allowDevice = allowedSections.includes('device');
  const allowSessions = allowedSections.includes('sessions');
  const allowAgents = allowedSections.includes('agents');

  const showApprovals =
    allowApprovals && (activeSection === 'all' || activeSection === 'approvals');
  const showDevice =
    allowDevice && (activeSection === 'all' || activeSection === 'device');
  const showSessions =
    allowSessions && (activeSection === 'all' || activeSection === 'sessions');
  const showAgents =
    allowAgents && (activeSection === 'all' || activeSection === 'agents');

  const kpiGridCols = compact
    ? allowedSections.length <= 2
      ? 'grid-cols-2'
      : 'grid-cols-2'
    : allowedSections.length === 1
      ? 'grid-cols-1'
      : allowedSections.length === 2
        ? 'grid-cols-2'
        : allowedSections.length === 3
          ? 'grid-cols-3'
          : 'grid-cols-2 sm:grid-cols-4';

  return (
    <div
      data-testid="verification-center"
      className={`mx-auto w-full max-w-5xl ${
        compact ? 'px-3 py-3' : 'px-3.5 py-4 sm:px-6 sm:py-6'
      } ${className}`}
    >
      {/* Top Hero Header */}
      {!hideHeader && (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-[var(--imp-color-text)] sm:text-xl">
                {copy.title}
              </h1>
              {previewMode && (
                <UiBadge label={copy.previewBadge} variant="info" size="sm" />
              )}
              {vc.attentionCount > 0 ? (
                <UiBadge
                  label={`${vc.attentionCount}`}
                  variant="warning"
                  size="sm"
                  dot
                />
              ) : (
                isAuthenticated &&
                !vc.loading && (
                  <UiBadge label={copy.allClear} variant="success" size="sm" dot />
                )
              )}
            </div>
            {!compact && (
              <p className="mt-1 text-xs leading-relaxed text-[var(--imp-color-text-muted)] sm:text-sm">
                {copy.subtitle}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!compact && Math.floor(vc.snapshot.fetchedAt / 1000) > 0 && (
              <span className="hidden text-[11px] text-[var(--imp-color-text-subtle)] sm:inline">
                {copy.lastUpdated}: {formatUnixRelative(Math.floor(vc.snapshot.fetchedAt / 1000), locale)}
              </span>
            )}
            <button
              type="button"
              data-testid="verification-refresh-btn"
              onClick={() => void vc.refresh()}
              disabled={!isAuthenticated || vc.refreshing}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--imp-color-text)] transition-colors hover:bg-[var(--imp-color-surface-2)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${vc.refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{vc.refreshing ? copy.refreshing : copy.refresh}</span>
            </button>
          </div>
        </header>
      )}

      {/* Unauthenticated guard */}
      {!isAuthenticated ? (
        <div className={hideHeader ? '' : 'mt-5'}>
          <UiAlert
            variant="info"
            title={copy.authRequiredTitle}
            message={copy.authRequiredMessage}
          />
        </div>
      ) : (
        <>
          {/* Summary KPI Strip (omitted when single-section compact view) */}
          {!(compact && allowedSections.length <= 1) && (
            <div
              data-testid="verification-kpi-strip"
              className={`${hideHeader ? '' : 'mt-4'} grid gap-2.5 ${kpiGridCols}`}
            >
              {allowApprovals && (
                <button
                  type="button"
                  onClick={() => setActiveSection('approvals')}
                  className="flex min-h-[68px] flex-col justify-between rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-3 text-left transition-colors hover:border-[var(--imp-color-border-strong)]"
                >
                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--imp-color-text-muted)]">
                    <span>{copy.kpi.pendingApprovals}</span>
                    <ShieldCheck className="h-3.5 w-3.5 text-[var(--imp-color-warning)]" />
                  </div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--imp-color-text)]">
                    {vc.pendingConfirmations.length}
                  </div>
                </button>
              )}

              {allowSessions && (
                <button
                  type="button"
                  onClick={() => setActiveSection('sessions')}
                  className="flex min-h-[68px] flex-col justify-between rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-3 text-left transition-colors hover:border-[var(--imp-color-border-strong)]"
                >
                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--imp-color-text-muted)]">
                    <span>{copy.kpi.activeDevices}</span>
                    <Smartphone className="h-3.5 w-3.5 text-[var(--imp-color-primary)]" />
                  </div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--imp-color-text)]">
                    {vc.sessions.length}
                  </div>
                </button>
              )}

              {allowAgents && (
                <button
                  type="button"
                  onClick={() => setActiveSection('agents')}
                  className="flex min-h-[68px] flex-col justify-between rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-3 text-left transition-colors hover:border-[var(--imp-color-border-strong)]"
                >
                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--imp-color-text-muted)]">
                    <span>{copy.kpi.liveAgents}</span>
                    <Bot className="h-3.5 w-3.5 text-[var(--imp-status-work-ink)]" />
                  </div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--imp-color-text)]">
                    {vc.agents.length}
                  </div>
                </button>
              )}

              {allowDevice && (
                <button
                  type="button"
                  onClick={() => setActiveSection('device')}
                  className="flex min-h-[68px] flex-col justify-between rounded-[var(--imp-radius-md)] border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-3 text-left transition-colors hover:border-[var(--imp-color-border-strong)]"
                >
                  <div className="flex items-center justify-between text-[11px] font-medium text-[var(--imp-color-text-muted)]">
                    <span>{copy.tabs.device}</span>
                    <KeyRound className="h-3.5 w-3.5 text-[var(--imp-color-accent)]" />
                  </div>
                  <div className="mt-1 text-xs font-medium text-[var(--imp-color-primary)]">
                    {copy.device.approveBtn} →
                  </div>
                </button>
              )}
            </div>
          )}

          {/* Section Filter Pills (touch-safe 44px height, hidden when single section) */}
          {sectionTabs.length > 1 && (
            <nav
              aria-label={copy.title}
              className="imp-no-scrollbar mt-4 flex items-center gap-1.5 overflow-x-auto pb-0.5"
            >
              {sectionTabs.map((tab) => {
                const isActive = activeSection === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`verification-tab-${tab.id}`}
                    aria-pressed={isActive}
                    onClick={() => setActiveSection(tab.id)}
                    className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)]'
                        : 'border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
                    }`}
                  >
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && (
                      <span
                        className={`inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-semibold ${
                          isActive
                            ? 'bg-white/20 text-[var(--imp-color-text-on-primary)]'
                            : 'bg-[var(--imp-color-surface-2)] text-[var(--imp-color-text)]'
                        }`}
                      >
                        {tab.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Partial gateway error banner (non-blocking) */}
          {Object.keys(vc.snapshot.errors).length > 0 && (
            <div className="mt-3 space-y-2">
              {Object.entries(vc.snapshot.errors).map(([section, msg]) =>
                msg ? (
                  <UiAlert
                    key={section}
                    variant="warning"
                    title={section}
                    message={msg}
                  />
                ) : null
              )}
            </div>
          )}

          {/* Main Sections Stack */}
          <div className={`${hideHeader && compact && allowedSections.length <= 1 ? '' : 'mt-4'} space-y-4`}>
            {showApprovals && (
              <ApprovalsPanel
                gates={vc.confirmations}
                locale={locale}
                copy={copy.approvals}
                pendingGateId={vc.pendingGateId}
                panelUrl={panelUrl}
                onDecide={vc.decideConfirmation}
                onOpenExternalUrl={onOpenExternalUrl}
              />
            )}

            {showDevice && (
              <DeviceVerifyCard
                copy={copy.device}
                busy={vc.approvingDevice}
                denying={vc.denyingDevice}
                onApprove={vc.approveDeviceCode}
                onDeny={vc.denyDeviceCode}
              />
            )}

            {showSessions && (
              <SessionsPanel
                sessions={vc.sessions}
                locale={locale}
                copy={copy.sessions}
                pendingSessionId={vc.pendingSessionId}
                revokingOthers={vc.revokingOthers}
                onRevoke={vc.revokeSession}
                onRevokeOthers={vc.revokeOtherSessions}
              />
            )}

            {showAgents && (
              <AgentsPanel
                agents={vc.agents}
                rooms={vc.rooms}
                locale={locale}
                copy={copy.agents}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
};
