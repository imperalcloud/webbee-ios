import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Coins,
  ExternalLink,
  KeyRound,
  PanelLeft,
  RefreshCw,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import { DeclarativeRenderer, type UIAction, type UINode } from '@imperal/ui-kit';
import { api } from '../../lib/api';
import { invokeCommand, isTauriRuntime, openExternalUrl } from '../../lib/bridge';
import {
  extractActionRedirectUrl,
  resolveExtensionPanels,
  resolveExtensionRuntimeMeta,
  type ExtensionRuntimeMeta,
  type ResolvedExtensionPanels,
} from '../../lib/extensionPanels';
import { extractDeclarativeUiNode } from '../../lib/marketplaceFilters';
import { UiAlert, UiBadge, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import type { ExtensionApp } from '../../types';

export interface ExtAppViewProps {
  appId: string;
  apps: ExtensionApp[];
  userId?: string;
  userBalance?: number;
  userPlan?: string;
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
  userBalance,
  userPlan,
  onBack,
  onOpenCloudPanel,
}) => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';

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
    (appId === 'billing' ? (isRu ? 'Биллинг и баланс' : 'Billing') : appId);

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

  const panelsRef = useRef<ResolvedExtensionPanels>(panels);
  panelsRef.current = panels;

  const lastCenterCallRef = useRef<LastPanelCall>({
    fn: appId === 'billing' ? '__panel__dashboard' : '__panel__center',
    params: appId === 'billing' ? { section: 'account' } : {},
  });
  const lastLeftCallRef = useRef<LastPanelCall | null>(null);

  const callExtensionRaw = useCallback(
    async (fnName: string, params: Record<string, unknown> = {}) => {
      return (isTauriRuntime()
        ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
            app_id: appId,
            function: fnName,
            params,
          })
        : await api.callExtension(appId, fnName, params, userId)) as Record<string, unknown>;
    },
    [appId, userId]
  );

  const refreshBillingWallet = useCallback(async () => {
    if (appId !== 'billing' || isPreviewRuntime()) return;
    try {
      const w = await api.getWallet();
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
          title,
          subtitle: appId,
          content: {
            id: 'preview-text',
            type: 'Text',
            props: {
              text: isRu
                ? `Нативный десктопный экран расширения «${title}» (Declarative UI).`
                : `Native desktop screen for "${title}" rendered via Declarative UI.`,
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
      const resolved = resolveExtensionPanels(appId, meta?.ui || appMeta?.ui);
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
  }, [appId, appMeta, callExtensionRaw, isRu, refreshBillingWallet, title]);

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
            isRu
              ? 'Открыта защищённая страница оплаты/авторизации в браузере.'
              : 'Opened secure checkout / authorization page in your browser.'
          );
        }

        const errMsg = extractResponseError(res);
        if (errMsg) {
          setError(errMsg);
          return;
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
        } else if (!redirectUrl) {
          setNotice(isRu ? 'Действие выполнено' : 'Action completed');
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
    [appId, callExtensionRaw, isRu, loadRightPanel, refreshBillingWallet, rightOpen]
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
      void invokeAction(fnName, (action.params || {}) as Record<string, unknown>);
    },
    [invokeAction]
  );

  const walletBalance = liveWallet?.balance ?? userBalance;
  const walletPlan = liveWallet?.plan ?? userPlan;
  const hasSplitSidebar = Boolean(leftUi && (panels.center || panels.overlay));
  const hasRightDrawer = Boolean(panels.right && (panels.left || panels.center || panels.overlay));
  const tools = runtimeMeta?.tools || appMeta?.tools || [];

  return (
    <div data-testid="ext-app-view" className="flex flex-col h-full w-full bg-app overflow-hidden">
      <header className="px-4 sm:px-6 py-3 border-b border-hair bg-panel flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair bg-app text-xs font-medium text-muted hover:text-body hover:border-[var(--imp-color-primary)] transition-colors shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{isRu ? 'Приложения' : 'Apps'}</span>
          </button>

          {hasSplitSidebar && (
            <button
              type="button"
              onClick={() => setLeftOpen((v) => !v)}
              className={`h-8 w-8 inline-flex items-center justify-center rounded-lg border transition-colors shrink-0 ${
                leftOpen
                  ? 'border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/12 text-primary'
                  : 'border-hair bg-app text-muted hover:text-body'
              }`}
              title={panels.left?.title || (isRu ? 'Боковая панель' : 'Sidebar')}
              aria-label={isRu ? 'Переключить боковую панель' : 'Toggle sidebar'}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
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
              <h1 className="text-sm font-semibold text-body truncate">{title}</h1>
              <UiBadge label={appId} variant="default" />
              {appId === 'billing' && typeof walletBalance === 'number' && (
                <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--imp-color-primary)]/12 border border-[var(--imp-color-primary)]/30 text-[11px] font-mono text-body">
                  <Coins className="h-3 w-3 text-primary" />
                  <span>{walletBalance.toLocaleString()}</span>
                  {walletPlan && <span className="text-muted uppercase">· {walletPlan}</span>}
                </span>
              )}
            </div>
            {description && (
              <p className="text-[11px] text-muted truncate">{description}</p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {appId === 'billing' && (
            <div className="hidden md:flex items-center gap-1 rounded-lg bg-app p-1 border border-hair">
              {(
                [
                  ['account', isRu ? 'Обзор и тариф' : 'Overview & Plan'],
                  ['invoices', isRu ? 'Счета' : 'Invoices'],
                  ['analytics', isRu ? 'Аналитика' : 'Analytics'],
                ] as const
              ).map(([sec, label]) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => {
                    setBillingSection(sec);
                    void invokeAction('__panel__dashboard', { section: sec });
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    billingSection === sec
                      ? 'bg-card text-body font-semibold'
                      : 'text-muted hover:text-body'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {hasRightDrawer && (
            <button
              type="button"
              onClick={() => {
                const next = !rightOpen;
                setRightOpen(next);
                if (next && !rightUi) {
                  void loadRightPanel();
                }
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs transition-colors ${
                rightOpen
                  ? 'border-[var(--imp-color-primary)]/45 bg-[var(--imp-color-primary)]/12 text-primary font-medium'
                  : 'border-hair bg-app text-muted hover:text-body'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">
                {panels.right?.title || (isRu ? 'Секреты' : 'Secrets')}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadInitialView()}
            disabled={loading || actionBusy}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair bg-app text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading || actionBusy ? 'animate-spin' : ''}`} />
            <span className="hidden sm:inline">{isRu ? 'Обновить' : 'Refresh'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenCloudPanel}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-hair bg-app text-xs text-muted hover:text-body transition-colors"
            title={isRu ? 'Открыть в веб-панели' : 'Open in Web Panel'}
          >
            <ExternalLink className="h-3.5 w-3.5 text-primary" />
            <span className="hidden sm:inline">{isRu ? 'Веб-панель' : 'Web Panel'}</span>
          </button>
        </div>
      </header>

      <div className="flex-1 min-h-0 flex overflow-hidden">
        {hasSplitSidebar && leftOpen && leftUi && (
          <aside className="w-[260px] lg:w-[290px] shrink-0 border-r border-hair bg-panel/70 overflow-y-auto p-3">
            {panels.left?.title && (
              <div className="text-[10px] font-semibold uppercase tracking-wider text-subtle px-1 pb-2 mb-2 border-b border-hair">
                {panels.left.title}
              </div>
            )}
            <DeclarativeRenderer node={leftUi} onAction={handleAction} />
          </aside>
        )}

        <div className="flex-1 min-w-0 overflow-y-auto p-4 sm:p-6">
          <div className="max-w-5xl mx-auto flex flex-col gap-4">
            {notice && (
              <UiAlert variant="info" title={isRu ? 'Готово' : 'Done'} message={notice} />
            )}

            {error && (
              <UiAlert
                variant="warning"
                title={isRu ? 'Ответ расширения' : 'Extension notice'}
                message={error}
              />
            )}

            {loading ? (
              <div className="rounded-2xl border border-hair bg-panel p-10 flex flex-col items-center justify-center gap-3 text-xs text-muted">
                <Sparkles className="h-6 w-6 text-primary animate-pulse" />
                <span>{isRu ? `Загрузка «${title}»...` : `Loading ${title}...`}</span>
              </div>
            ) : centerUi ? (
              <div
                className={`rounded-2xl border border-hair bg-panel p-4 sm:p-5 transition-opacity ${
                  actionBusy ? 'opacity-75' : 'opacity-100'
                }`}
              >
                <DeclarativeRenderer node={centerUi} onAction={handleAction} />
              </div>
            ) : (
              <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-body">{title}</h2>
                    <p className="text-xs text-muted mt-1 leading-relaxed">
                      {description ||
                        (isRu
                          ? 'Это расширение работает через инструменты Webbee в чате и фоновых задачах.'
                          : 'This extension operates via Webbee tools in chat and background tasks.')}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onBack}
                    className="px-3 py-1.5 rounded-lg bg-primary text-[var(--imp-color-text-on-primary)] text-xs font-semibold hover:opacity-90 shrink-0"
                  >
                    {isRu ? 'Открыть чат с Webbee' : 'Use in Chat'}
                  </button>
                </div>

                {tools.length > 0 && (
                  <div className="flex flex-col gap-2 pt-3 border-t border-hair">
                    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">
                      <Wrench className="h-3.5 w-3.5 text-primary" />
                      <span>
                        {isRu ? `Доступные инструменты (${tools.length})` : `Available tools (${tools.length})`}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {tools.slice(0, 24).map((tool) => (
                        <div
                          key={tool.name}
                          className="rounded-xl border border-hair bg-app/75 p-2.5 flex flex-col gap-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-mono font-semibold text-body truncate">
                              {tool.name}
                            </span>
                            {typeof tool.price === 'number' && (
                              <span className="text-[10px] font-mono text-muted shrink-0">
                                {tool.price === 0 ? 'free' : `${tool.price} cr`}
                              </span>
                            )}
                          </div>
                          {tool.description && (
                            <p className="text-[11px] text-muted line-clamp-2 leading-snug">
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
          <aside className="w-[300px] lg:w-[340px] shrink-0 border-l border-hair bg-panel flex flex-col overflow-hidden">
            <div className="px-3.5 py-2.5 border-b border-hair flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-body truncate">
                {panels.right?.title || (isRu ? 'Настройки и секреты' : 'Settings & Secrets')}
              </span>
              <button
                type="button"
                onClick={() => setRightOpen(false)}
                className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-muted hover:text-body hover:bg-card"
                aria-label={isRu ? 'Закрыть' : 'Close'}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              {rightLoading ? (
                <div className="py-8 flex items-center justify-center gap-2 text-xs text-muted">
                  <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
                  <span>{isRu ? 'Загрузка...' : 'Loading...'}</span>
                </div>
              ) : rightUi ? (
                <DeclarativeRenderer node={rightUi} onAction={handleAction} />
              ) : (
                <div className="text-xs text-muted">
                  {isRu ? 'Нет данных для отображения.' : 'Nothing to display.'}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
