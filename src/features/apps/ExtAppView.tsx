import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Coins,
  ExternalLink,
  KeyRound,
  PanelLeft,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { DeclarativeRenderer, type UIAction, type UINode } from '@imperal/ui-kit';
import { api } from '../../lib/api';
import { DEFAULT_PANEL_URL } from '../../lib/imperalConfig';
import { invokeCommand, isTauriRuntime, openExternalUrl } from '../../lib/bridge';
import {
  extractActionRedirectUrl,
  resolveExtensionPanels,
  resolveExtensionRuntimeMeta,
  type ExtensionRuntimeMeta,
  type ResolvedExtensionPanels,
} from '../../lib/extensionPanels';
import { beginGlobalLoading } from '../../lib/globalLoading';
import { buildExtensionFileTransferParams, normalizeFileRef } from '../../lib/files';
import { extractDeclarativeUiNode } from '@imperal/ui-kit/shell';
import { UiAlert, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { useOptionalDesktopShell } from '@imperal/ui-kit/shell';
import { useGlobalLoadingWhile } from '../../lib/globalLoading';
import type { ExtensionApp } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button, Chip, IconButton, SegmentedControl } from '@imperal/ui-kit/controls';

export interface ExtAppViewProps {
  appId: string;
  apps: ExtensionApp[];
  userId?: string;
  onBack: () => void;
  onSelectApp?: (appId: string) => void;
  onOpenCloudPanel: () => void;
}

type PanelSlotKey = 'left' | 'center' | 'right' | 'overlay';

interface LastPanelCall {
  fn: string;
  params: Record<string, unknown>;
}

function extractResponseError(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  if (res.status === 'error' || res.ok === false) {
    const err = res.error ?? res.detail ?? res.message;
    if (typeof err === 'string' && err.trim()) return err.trim();
  }
  return null;
}

function extractResponseMessage(res: Record<string, unknown> | null | undefined): string | null {
  if (!res || typeof res !== 'object') return null;
  const candidates = [
    res.message,
    res.summary,
    res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>).message : undefined,
    res.data && typeof res.data === 'object' ? (res.data as Record<string, unknown>).summary : undefined,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return null;
}

export const ExtAppView: React.FC<ExtAppViewProps> = ({
  appId,
  apps,
  userId,
  onBack,
  onOpenCloudPanel,
}) => {
  const { locale } = useI18n();
  const shell = useOptionalDesktopShell();

  const appMeta = apps.find((a) => a.app_id.toLowerCase() === appId.toLowerCase());
  const [runtimeMeta, setRuntimeMeta] = useState<ExtensionRuntimeMeta | null>(null);
  const [panels, setPanels] = useState<ResolvedExtensionPanels>(() =>
    resolveExtensionPanels(appId, appMeta?.ui)
  );

  const title =
    runtimeMeta?.name ||
    appMeta?.display_name ||
    appMeta?.title ||
    appMeta?.name ||
    (appId === 'billing' ? (tx('extAppView.billing')) : appId);

  const description =
    runtimeMeta?.description || appMeta?.short_description || appMeta?.description || '';

  const [leftUi, setLeftUi] = useState<UINode | null>(null);
  const [centerUi, setCenterUi] = useState<UINode | null>(null);
  const [rightUi, setRightUi] = useState<UINode | null>(null);
  const [rightOpen, setRightOpen] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [rightLoading, setRightLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [billingSection, setBillingSection] = useState<'account' | 'invoices' | 'analytics'>('account');
  const [liveWallet, setLiveWallet] = useState<{
    balance?: number;
    plan?: string;
    status?: string;
  } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    message: string;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const panelsRef = useRef<ResolvedExtensionPanels>(panels);
  panelsRef.current = panels;

  const lastCenterCallRef = useRef<LastPanelCall>({
    fn: appId === 'billing' ? '__panel__dashboard' : '__panel__center',
    params: appId === 'billing' ? { section: 'account' } : {},
  });
  const lastLeftCallRef = useRef<LastPanelCall | null>(null);

  const handleDeclarativeConfirm = useCallback((message: string): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      setPendingConfirm({
        message: message || (tx('extAppView.confirm_this_action')),
        resolve,
      });
    });
  }, [locale]);

  const settleConfirm = useCallback((accepted: boolean) => {
    setPendingConfirm((current) => {
      if (current) {
        current.resolve(accepted);
      }
      return null;
    });
  }, []);

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        settleConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm, settleConfirm]);

  const callExtensionRaw = useCallback(
    async (fnName: string, params: Record<string, unknown> = {}) => {
      const endLoading = beginGlobalLoading();
      try {
        return (isTauriRuntime()
          ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
              app_id: appId,
              function: fnName,
              params,
            })
          : await api.callExtension(appId, fnName, params, userId)) as Record<string, unknown>;
      } finally {
        endLoading();
      }
    },
    [appId, userId]
  );

  const refreshBillingWallet = useCallback(async () => {
    if (appId !== 'billing' || isPreviewRuntime()) return;
    try {
      const w = await api.getWallet({ silent: true });
      setLiveWallet({
        balance: w.balance,
        plan: w.plan,
        status: w.status,
      });
    } catch {
      // keep shell wallet summary if available
    }
  }, [appId]);

  const loadRightPanel = useCallback(
    async (fnOverride?: string, params: Record<string, unknown> = {}) => {
      const rightSlot = panelsRef.current.right;
      const fnName = fnOverride || rightSlot?.fnName;
      if (!fnName) return;
      setRightLoading(true);
      try {
        const res = await callExtensionRaw(fnName, params);
        const ui = extractDeclarativeUiNode(res);
        if (ui) {
          setRightUi(ui);
        } else {
          const errMsg = extractResponseError(res);
          if (errMsg) setError(errMsg);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setRightLoading(false);
      }
    },
    [callExtensionRaw]
  );

  // the app list is re-read every few seconds and hands a new object each time: the view reloads only when the
  // app itself changes (owner 12-18: "Billing reloads every 10-15 seconds while I touch nothing")
  const appMetaRef = useRef(appMeta);
  appMetaRef.current = appMeta;
  const titleRef = useRef(title);
  titleRef.current = title;
  const appUiKey = JSON.stringify(appMeta?.ui ?? null);
  const loadInitialView = useCallback(async () => {
    setLoading(true);
    setError(null);
    setNotice(null);
    setLeftUi(null);
    setCenterUi(null);
    setRightUi(null);
    setRightOpen(false);
    setBillingSection('account');

    if (isPreviewRuntime()) {
      setCenterUi({
        id: `preview-${appId}`,
        type: 'Card',
        props: {
          title: titleRef.current,
          subtitle: appId,
          content: {
            id: 'preview-text',
            type: 'Text',
            props: {
              text: tx('extAppView.native_desktop_screen_for_rendered', { title: titleRef.current }),
            },
          },
        },
      } as UINode);
      setLoading(false);
      return;
    }

    try {
      const meta = await resolveExtensionRuntimeMeta(appId, apps);
      setRuntimeMeta(meta);
      const resolved = resolveExtensionPanels(appId, meta?.ui || appMetaRef.current?.ui);
      setPanels(resolved);
      panelsRef.current = resolved;

      if (appId === 'billing') {
        void refreshBillingWallet();
      }

      const hasLeft = Boolean(resolved.left);
      const hasCenter = Boolean(resolved.center);
      const hasOverlay = Boolean(resolved.overlay);
      const hasRightOnly = !hasLeft && !hasCenter && !hasOverlay && Boolean(resolved.right);

      if (hasLeft || hasCenter || hasOverlay || hasRightOnly) {
        const tasks: Array<Promise<void>> = [];
        let loadedAnyUi = false;
        let lastErr: string | null = null;

        if (resolved.left) {
          const leftFn = resolved.left.fnName;
          lastLeftCallRef.current = { fn: leftFn, params: {} };
          tasks.push(
            callExtensionRaw(leftFn, {})
              .then((res) => {
                const ui = extractDeclarativeUiNode(res);
                if (ui) {
                  loadedAnyUi = true;
                  if (hasCenter || hasOverlay) {
                    setLeftUi(ui);
                  } else {
                    setCenterUi(ui);
                    lastCenterCallRef.current = { fn: leftFn, params: {} };
                  }
                } else {
                  const errMsg = extractResponseError(res);
                  if (errMsg) lastErr = errMsg;
                }
              })
              .catch((err) => {
                lastErr = err instanceof Error ? err.message : String(err);
              })
          );
        }

        const primarySlot = resolved.center || resolved.overlay || (hasRightOnly ? resolved.right : undefined);
        if (primarySlot) {
          const primaryFn = primarySlot.fnName;
          const primaryParams =
            appId === 'billing' && primaryFn === '__panel__dashboard'
              ? { section: 'account' }
              : {};
          lastCenterCallRef.current = { fn: primaryFn, params: primaryParams };
          tasks.push(
            callExtensionRaw(primaryFn, primaryParams)
              .then((res) => {
                const ui = extractDeclarativeUiNode(res);
                if (ui) {
                  loadedAnyUi = true;
                  setCenterUi(ui);
                } else {
                  const errMsg = extractResponseError(res);
                  if (errMsg) lastErr = errMsg;
                }
              })
              .catch((err) => {
                lastErr = err instanceof Error ? err.message : String(err);
              })
          );
        }

        await Promise.all(tasks);
        if (!loadedAnyUi && lastErr) {
          setError(lastErr);
        }
        return;
      }

      // Extension declares no ui.panels (e.g. thoughts or headless tool extension):
      // probe standard __panel__dashboard once silently; if none, show clean Tools overview card.
      try {
        const res = await callExtensionRaw('__panel__dashboard', {});
        const ui = extractDeclarativeUiNode(res);
        if (ui) {
          lastCenterCallRef.current = { fn: '__panel__dashboard', params: {} };
          setCenterUi(ui);
        }
      } catch {
        // Fallback overview card handles tool-only extensions cleanly
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- appMeta and title are read through refs; appUiKey says
    // when the app really changed
  }, [appId, appUiKey, callExtensionRaw, locale, refreshBillingWallet]);

  useEffect(() => {
    void loadInitialView();
  }, [loadInitialView]);

  const classifyTargetSlot = (fnName: string): PanelSlotKey | 'tool' => {
    const p = panelsRef.current;
    if (p.left && fnName === p.left.fnName) {
      return p.center || p.overlay ? 'left' : 'center';
    }
    if (p.center && fnName === p.center.fnName) return 'center';
    if (p.overlay && fnName === p.overlay.fnName) return 'overlay';
    if (p.right && fnName === p.right.fnName) return 'right';
    if (fnName.startsWith('__panel__')) return 'center';
    return 'tool';
  };

  const invokeAction = useCallback(
    async (fnName: string, params: Record<string, unknown> = {}) => {
      if (isPreviewRuntime()) return;
      setActionBusy(true);
      setError(null);
      setNotice(null);

      try {
        // Intercept Billing's native __checkout__ action (first-time subscription checkout)
        if (fnName === '__checkout__') {
          const plan =
            typeof params.plan === 'string' && params.plan.trim()
              ? params.plan.trim().toLowerCase()
              : 'pro';
          const period =
            typeof params.period === 'string' && params.period.trim()
              ? params.period.trim().toLowerCase()
              : 'monthly';
          const panelBase = (shell?.settings?.panel_url || DEFAULT_PANEL_URL).replace(/\/+$/, '');
          const panelCheckoutUrl = `${panelBase}/billing?checkout=1&plan=${encodeURIComponent(plan)}&period=${encodeURIComponent(period)}`;
          try {
            const checkoutRes = await api.createBillingCheckoutSession(plan, period);
            const targetUrl =
              (typeof checkoutRes.checkout_url === 'string' && checkoutRes.checkout_url.trim()) ||
              (typeof checkoutRes.url === 'string' && checkoutRes.url.trim()) ||
              panelCheckoutUrl;
            await openExternalUrl(targetUrl);
            setNotice(
              tx('extAppView.secure_stripe_checkout_opened_in')
            );
          } catch {
            // If direct checkout endpoint requires browser Stripe Elements, route seamlessly to web panel billing checkout
            await openExternalUrl(panelCheckoutUrl);
            setNotice(
              tx('extAppView.opened_imperal_web_panel_subscription')
            );
          }
          return;
        }

        if (
          appId === 'billing' &&
          fnName === '__panel__dashboard' &&
          typeof params.section === 'string' &&
          (params.section === 'account' ||
            params.section === 'invoices' ||
            params.section === 'analytics')
        ) {
          setBillingSection(params.section);
        }

        const slot = classifyTargetSlot(fnName);
        const res = await callExtensionRaw(fnName, params);

        const redirectUrl = extractActionRedirectUrl(res);
        if (redirectUrl) {
          void openExternalUrl(redirectUrl);
          setNotice(
            tx('extAppView.opened_secure_checkout_authorization_page')
          );
        }

        const errMsg = extractResponseError(res);
        if (errMsg) {
          setError(errMsg);
          return;
        }

        // Surface 2-step confirmation gates clearly if a money/destructive action returns one
        const dataObj =
          res?.data && typeof res.data === 'object'
            ? (res.data as Record<string, unknown>)
            : res;
        const gateId =
          typeof dataObj?.confirmation_id === 'string'
            ? dataObj.confirmation_id
            : typeof res?.confirmation_id === 'string'
              ? res.confirmation_id
              : '';
        const requiresPanelRelease = Boolean(
          dataObj?.requires_panel_release || res?.requires_panel_release
        );
        if (gateId) {
          setNotice(
            requiresPanelRelease
              ? tx('extAppView.this_payment_operation_requires_2')
              : tx('extAppView.a_2_step_confirmation_request')
          );
        }

        const ui = extractDeclarativeUiNode(res);
        if (slot === 'left') {
          lastLeftCallRef.current = { fn: fnName, params };
          if (ui) setLeftUi(ui);
          return;
        }
        if (slot === 'right') {
          if (ui) {
            setRightUi(ui);
            setRightOpen(true);
          }
          return;
        }
        if (slot === 'center' || slot === 'overlay') {
          lastCenterCallRef.current = { fn: fnName, params };
          if (ui) setCenterUi(ui);
          return;
        }

        // Mutating tool call (e.g. buy_tokens, change_plan, create_note, save_secret)
        const msg = extractResponseMessage(res);
        if (msg) {
          setNotice(msg);
        } else if (!redirectUrl && !gateId) {
          setNotice(tx('extAppView.action_completed'));
        }

        if (ui) {
          setCenterUi(ui);
        } else {
          // Refresh active panels to reflect the mutation
          const refreshes: Array<Promise<void>> = [];
          if (lastCenterCallRef.current.fn) {
            refreshes.push(
              callExtensionRaw(lastCenterCallRef.current.fn, lastCenterCallRef.current.params)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) setCenterUi(nextUi);
                })
                .catch(() => {})
            );
          }
          if (lastLeftCallRef.current && (panelsRef.current.center || panelsRef.current.overlay)) {
            refreshes.push(
              callExtensionRaw(lastLeftCallRef.current.fn, lastLeftCallRef.current.params)
                .then((r) => {
                  const nextUi = extractDeclarativeUiNode(r);
                  if (nextUi) setLeftUi(nextUi);
                })
                .catch(() => {})
            );
          }
          if (rightOpen && panelsRef.current.right) {
            refreshes.push(loadRightPanel());
          }
          await Promise.all(refreshes);
        }

        if (appId === 'billing') {
          void refreshBillingWallet();
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setActionBusy(false);
      }
    },
    [
      appId,
      callExtensionRaw,
      locale,
      loadRightPanel,
      refreshBillingWallet,
      rightOpen,
      shell?.settings?.panel_url,
    ]
  );

  const handleAction = useCallback(
    (action: UIAction) => {
      if (action.action === 'open' || action.action === 'navigate') {
        const target =
          (typeof action.params?.url === 'string' && action.params.url) ||
          (typeof action.params?.path === 'string' && action.params.path) ||
          (action as { url?: string }).url ||
          (action as { path?: string }).path;
        if (target) {
          try {
            const parsed = new URL(target, window.location.href);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
              void openExternalUrl(parsed.href);
            }
          } catch {
            // ignore invalid url
          }
        }
        return;
      }

      const fnName = action.function || action.action || lastCenterCallRef.current.fn;
      if (!fnName) return;
      // Merge top-level spread kwargs (e.g. ui.Call("__checkout__", plan="pro", period="monthly")) with action.params
      const mergedParams: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(action as unknown as Record<string, unknown>)) {
        if (k === 'action' || k === 'function' || k === 'params' || k === 'confirm' || k === 'type') {
          continue;
        }
        if (v !== undefined) {
          mergedParams[k] = v;
        }
      }
      if (action.params && typeof action.params === 'object') {
        Object.assign(mergedParams, action.params as Record<string, unknown>);
      }
      if (mergedParams.file_ref && typeof mergedParams.file_ref === 'object') {
        const normalizedFile = normalizeFileRef(mergedParams.file_ref);
        if (normalizedFile) {
          Object.assign(
            mergedParams,
            buildExtensionFileTransferParams(normalizedFile, mergedParams)
          );
        }
      }
      void invokeAction(fnName, mergedParams);
    },
    [invokeAction]
  );

  const walletBalance = liveWallet?.balance ?? shell?.wallet?.balance ?? shell?.user.balance_tokens ?? shell?.user.balance;
  const walletPlan = liveWallet?.plan ?? shell?.wallet?.plan ?? shell?.user.plan;
  const hasSplitSidebar = Boolean(leftUi && (panels.center || panels.overlay));
  const hasRightDrawer = Boolean(panels.right && (panels.left || panels.center || panels.overlay));
  const tools = runtimeMeta?.tools || appMeta?.tools || [];
  useGlobalLoadingWhile(Boolean(loading || actionBusy || rightLoading));

  return (
    <div data-testid="ext-app-view" className="relative flex flex-col h-full w-full pane-app overflow-hidden">
      <header className="px-4 sm:px-6 py-3 border-b divide-hairline pane-panel flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            onClick={onBack}
            size="xs" className="shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{tx('extAppView.apps')}</span>
          </Button>

          {hasSplitSidebar && (
            <IconButton
              onClick={() => setLeftOpen((v) => !v)}
              variant="secondary"
              size="sm"
              pressed={leftOpen}
              className="shrink-0"
              title={panels.left?.title || (tx('extAppView.sidebar'))}
              label={tx('extAppView.toggle_sidebar')}
              icon={<PanelLeft className="h-3.5 w-3.5" />}
            />
          )}

          <DeclarativeRenderer
            node={{
              id: `ext-header-icon-${appId}`,
              type: 'appicon',
              props: { app_id: appId, display_name: title },
            }}
          />

          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h1
                className="text-sm font-semibold text-body truncate"
                title={appId}
                data-app-id={appId}
              >
                {title}
              </h1>
              {appId === 'billing' && typeof walletBalance === 'number' && (
                <span className="hidden sm:inline-flex items-center gap-1 badge badge-primary py-0.5 text-xs font-mono">
                  <Coins className="h-3 w-3 text-primary" />
                  <span>{walletBalance.toLocaleString()}</span>
                  {walletPlan && <span className="text-muted uppercase">· {walletPlan}</span>}
                </span>
              )}
            </div>
            {description && (
              <p className="text-xs text-muted truncate">{description}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {appId === 'billing' && (
            <div className="hidden md:flex">
              <SegmentedControl<'account' | 'invoices' | 'analytics'>
                size="xs"
                options={[
                  { value: 'account', label: tx('extAppView.overview_plan') },
                  { value: 'invoices', label: tx('extAppView.invoices') },
                  { value: 'analytics', label: tx('extAppView.analytics') },
                ]}
                value={billingSection}
                onValueChange={(sec) => {
                  setBillingSection(sec);
                  void invokeAction('__panel__dashboard', { section: sec });
                }}
              />
            </div>
          )}

          {hasRightDrawer && (
            <Chip
              selected={rightOpen}
              onClick={() => {
                const next = !rightOpen;
                setRightOpen(next);
                if (next && !rightUi) {
                  void loadRightPanel();
                }
              }}
              leading={<KeyRound className="h-3.5 w-3.5" />}
            >
              <span className="hidden sm:inline">
                {panels.right?.title || (tx('extAppView.secrets'))}
              </span>
            </Chip>
          )}

          <Button
            onClick={() => void loadInitialView()}
            disabled={loading || actionBusy}
            size="xs"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || actionBusy ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{tx('extAppView.refresh')}</span>
          </Button>

          <Button
            onClick={onOpenCloudPanel}
            size="xs"
            title={tx('extAppView.open_in_web_panel')}
          >
            <ExternalLink className="h-3.5 w-3.5 text-primary" />
            <span className="hidden sm:inline">{tx('extAppView.web_panel')}</span>
          </Button>
        </div>
      </header>

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {hasSplitSidebar && leftOpen && leftUi && (
          <aside className="w-[260px] lg:w-[290px] shrink-0 border-r divide-hairline bg-panel/70 overflow-y-auto p-3">
            {panels.left?.title && (
              <div className="text-2xs font-semibold uppercase tracking-wider text-subtle px-1 pb-2 mb-2 border-b divide-hairline">
                {panels.left.title}
              </div>
            )}
            <DeclarativeRenderer
              node={leftUi}
              onAction={handleAction}
              onConfirm={handleDeclarativeConfirm}
            />
          </aside>
        )}

        <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-5xl mx-auto flex flex-col gap-4">
            {notice && (
              <UiAlert variant="info" title={tx('extAppView.done')} message={notice} />
            )}

            {error && (
              <UiAlert
                variant="warning"
                title={tx('extAppView.extension_notice')}
                message={error}
              />
            )}

            {loading ? (
              <div className="surface border p-10 flex flex-col items-center justify-center gap-3 text-xs text-muted">
                <Sparkles className="h-6 w-6 text-primary animate-pulse" />
                <span>{tx('extAppView.loading', { title })}</span>
              </div>
            ) : centerUi ? (
              <div
                className={`surface p-4 sm:p-5 transition-opacity ${
 actionBusy ? 'opacity-75' : 'opacity-100'
 }`}
              >
                <DeclarativeRenderer
                  node={centerUi}
                  onAction={handleAction}
                  onConfirm={handleDeclarativeConfirm}
                />
              </div>
            ) : (
              <div className="surface border p-5 flex flex-col gap-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-body">{title}</h2>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {description ||
                        (tx('extAppView.this_extension_operates_via_webbee'))}
                    </p>
                  </div>
                  <Button variant="primary"
                    onClick={() => shell?.setActiveNav('conversation')}
                    size="xs" className="border shrink-0"
                  >
                    {tx('extAppView.use_in_chat')}
                  </Button>
                </div>

                {tools.length > 0 && (
                  <div className="flex flex-col gap-2 pt-3 border-t divide-hairline">
                    <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-subtle">
                      <Wrench className="h-3.5 w-3.5 text-primary" />
                      <span>
                        {tx('extAppView.available_tools', { toolsCount: tools.length })}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {tools.slice(0, 24).map((tool) => (
                        <div
                          key={tool.name}
                          className="surface-raised p-2.5 flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-body truncate">
                              {tool.name}
                            </span>
                            {typeof tool.price === 'number' && (
                              <span className="text-2xs font-mono text-muted shrink-0">
                                {tool.price === 0 ? 'free' : `${tool.price} cr`}
                              </span>
                            )}
                          </div>
                          {tool.description && (
                            <p className="text-xs text-muted line-clamp-2 leading-snug">
                              {tool.description}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {hasRightDrawer && rightOpen && (
          <aside className="w-[300px] lg:w-[340px] shrink-0 border-l divide-hairline pane-panel flex flex-col overflow-hidden">
            <div className="px-3.5 py-2.5 border-b divide-hairline flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-body truncate">
                {panels.right?.title || (tx('extAppView.settings_secrets'))}
              </span>
              <IconButton label={tx('extAppView.close')} icon={<X className="h-3.5 w-3.5" />}
                onClick={() => setRightOpen(false)}
                size="xs" className="h-7 w-7" />
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {rightLoading ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>{tx('extAppView.loading_2')}</span>
                </div>
              ) : rightUi ? (
                <DeclarativeRenderer
                  node={rightUi}
                  onAction={handleAction}
                  onConfirm={handleDeclarativeConfirm}
                />
              ) : (
                <div className="text-xs text-muted">
                  {tx('extAppView.nothing_to_display')}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          data-testid="ext-confirm-dialog"
          className="fixed inset-0 z-[90] flex items-center justify-center scrim backdrop-blur-[2px] p-4"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) settleConfirm(false);
          }}
        >
          <div className="w-full max-w-md surface-overlay border p-5 flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <span className="h-9 w-9 card-shape state-selected inline-flex items-center justify-center text-primary shrink-0">
                <ShieldCheck className="h-4.5 w-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-semibold text-body">
                  {tx('extAppView.confirm_action')}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted whitespace-pre-wrap">
                  {pendingConfirm.message}
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                data-testid="ext-confirm-cancel"
                onClick={() => settleConfirm(false)}
                className="text-sm"
              >
                {tx('extAppView.cancel')}
              </Button>
              <Button variant="primary"
                data-testid="ext-confirm-accept"
                onClick={() => settleConfirm(true)}
                className="border text-sm transition-opacity"
              >
                {tx('extAppView.confirm')}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
