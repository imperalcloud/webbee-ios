import React, { useEffect, useMemo, useState } from 'react';
import { lookupDeviceCode } from './deviceLookup';
import { canReleaseOnThisDevice } from '../../lib/deviceRelease';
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
import { ApprovalsPanel } from '@imperal/ui-kit/work';
import { DeviceVerifyCard } from '@imperal/ui-kit/work';
import { SessionsPanel } from '@imperal/ui-kit/work';
import { getVerificationCopy } from '@imperal/ui-kit/work';
import {
  useVerificationCenter,
  type UseVerificationCenterResult,
} from './useVerificationCenter';

import type { VerificationSection } from '@imperal/ui-kit/work';
import { Button, Chip, CountBadge } from '@imperal/ui-kit/controls';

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
  /** Whether the user is signed in (Rust gateway attaches auth headers automatically). */
  signedIn?: boolean;
  authenticated?: boolean;
  /** Signed-in user id for device-key approval signing. */
  userId?: string | null;
  /** Optional legacy token prop for tests/previews; never attached as a header in TS. */
  token?: string | null;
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
  signedIn,
  authenticated,
  userId = null,
  token = null,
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

  const resolvedSignedIn = signedIn ?? authenticated;

  const internalVc = useVerificationCenter({
    signedIn: resolvedSignedIn,
    userId,
    token,
    gatewayUrl,
    previewMode,
    enabled: !controller,
  });

  const vc = controller ?? internalVc;

  const isAuthenticated = previewMode || Boolean(resolvedSignedIn ?? (token && token.trim()));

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
      className={`mx-auto w-full min-w-0 max-w-5xl overflow-x-hidden ${
 compact ? 'px-0.5 py-0.5' : 'px-3.5 py-4 sm:px-6 sm:py-6'
 } ${className}`}
    >
      {/* Top Hero Header */}
      {!hideHeader && (
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-semibold tracking-tight text-body sm:text-xl">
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
              <p className="mt-1 text-xs leading-relaxed text-muted sm:text-sm">
                {copy.subtitle}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!compact && Math.floor(vc.snapshot.fetchedAt / 1000) > 0 && (
              <span className="hidden text-xs text-subtle sm:inline">
                {copy.lastUpdated}: {formatUnixRelative(Math.floor(vc.snapshot.fetchedAt / 1000))}
              </span>
            )}
            <Button
              data-testid="verification-refresh-btn"
              onClick={() => void vc.refresh()}
              disabled={!isAuthenticated || vc.refreshing}
              className="text-sm"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${vc.refreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{vc.refreshing ? copy.refreshing : copy.refresh}</span>
            </Button>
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
                  className="flex min-h-[68px] flex-col justify-between surface border p-3 text-left transition-colors hover:border-border-strong"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-muted">
                    <span>{copy.kpi.pendingApprovals}</span>
                    <ShieldCheck className="h-3.5 w-3.5 text-warning" />
                  </div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-body">
                    {vc.pendingConfirmations.length}
                  </div>
                </button>
              )}

              {allowSessions && (
                <button
                  type="button"
                  onClick={() => setActiveSection('sessions')}
                  className="flex min-h-[68px] flex-col justify-between surface border p-3 text-left transition-colors hover:border-border-strong"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-muted">
                    <span>{copy.kpi.activeDevices}</span>
                    <Smartphone className="h-3.5 w-3.5 text-primary" />
                  </div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-body">
                    {vc.sessions.length}
                  </div>
                </button>
              )}

              {allowAgents && (
                <button
                  type="button"
                  onClick={() => setActiveSection('agents')}
                  className="flex min-h-[68px] flex-col justify-between surface border p-3 text-left transition-colors hover:border-border-strong"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-muted">
                    <span>{copy.kpi.liveAgents}</span>
                    <Bot className="h-3.5 w-3.5 text-success" />
                  </div>
                  <div className="mt-1 text-xl font-semibold tabular-nums text-body">
                    {vc.agents.length}
                  </div>
                </button>
              )}

              {allowDevice && (
                <button
                  type="button"
                  onClick={() => setActiveSection('device')}
                  className="flex min-h-[68px] flex-col justify-between surface border p-3 text-left transition-colors hover:border-border-strong"
                >
                  <div className="flex items-center justify-between text-xs font-medium text-muted">
                    <span>{copy.tabs.device}</span>
                    <KeyRound className="h-3.5 w-3.5 text-accent" />
                  </div>
                  <div className="mt-1 text-xs font-medium text-primary">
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
              className={`imp-no-scrollbar mt-3 flex items-center gap-1.5 pb-0.5 ${
 compact ? 'flex-wrap' : 'overflow-x-auto'
 }`}
            >
              {sectionTabs.map((tab) => {
                const isActive = activeSection === tab.id;
                return (
                  <Chip
                    key={tab.id}
                    data-testid={`verification-tab-${tab.id}`}
                    selected={isActive}
                    onClick={() => setActiveSection(tab.id)}
                    className="shrink-0"
                  >
                    <span>{tab.label}</span>
                    {tab.badge !== undefined && tab.badge > 0 && (
                      <CountBadge count={tab.badge} quiet={!isActive} />
                    )}
                  </Chip>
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
          <div className={`${hideHeader && compact && allowedSections.length <= 1 ? '' : 'mt-3'} space-y-3 min-w-0 max-w-full`}>
            {showApprovals && (
              <ApprovalsPanel
                canReleaseHere={canReleaseOnThisDevice()}
                gates={vc.confirmations}
                locale={locale}
                copy={copy.approvals}
                pendingGateId={vc.pendingGateId}
                panelUrl={panelUrl}
                compact={compact}
                onDecide={vc.decideConfirmation}
                onOpenExternalUrl={onOpenExternalUrl}
              />
            )}

            {showDevice && (
              <DeviceVerifyCard
                onLookup={lookupDeviceCode}
                copy={copy.device}
                busy={vc.approvingDevice}
                denying={vc.denyingDevice}
                compact={compact}
                onApprove={vc.approveDeviceCode}
                onDeny={vc.denyDeviceCode}
              />
            )}

            {showSessions && (
              <SessionsPanel
                sessions={vc.sessions}
                copy={copy.sessions}
                pendingSessionId={vc.pendingSessionId}
                revokingOthers={vc.revokingOthers}
                compact={compact}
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
                compact={compact}
              />
            )}
          </div>
        </>
      )}
    </div>
  );
};
