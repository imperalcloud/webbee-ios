import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Package,
  Play,
  RefreshCw,
  Search,
  ShoppingBag,
  X,
} from 'lucide-react';
import { DeclarativeRenderer, type UINode } from '@imperal/ui-kit';
import { api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import {
  extractDeclarativeUiNode,
  reconcileInstalledExtensions,
} from '../../lib/marketplaceFilters';
import { normalizeExtensionUiManifest } from '../../lib/extensionPanels';
import { UiAlert, UiBadge, UiEmpty, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { MarketplaceTab } from '../marketplace/MarketplaceTab';
import type { ExtensionApp, InstalledExtensionItem } from '../../types';

interface AppsViewProps {
  apps: ExtensionApp[];
  setApps: React.Dispatch<React.SetStateAction<ExtensionApp[]>>;
  userId?: string;
  onOpenApp?: (appId: string) => void;
  onOpenCloudPanel: () => void;
}

type AppsSubTab = 'installed' | 'marketplace';

function parseInstalledList(raw: unknown): InstalledExtensionItem[] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
      ? ((raw as Record<string, unknown>).extensions as unknown[]) ||
        ((raw as Record<string, unknown>).apps as unknown[]) ||
        ((raw as Record<string, unknown>).items as unknown[]) ||
        []
      : [];

  return arr
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const appId = String(item.app_id || item.id || '').trim();
      const name = String(item.name || item.title || item.display_name || appId);
      const description = String(item.description || item.short_description || '');
      const enabled = item.enabled !== false && item.disabled !== true;
      const isInstalled =
        typeof item.is_installed === 'boolean'
          ? item.is_installed
          : typeof item.installed === 'boolean'
            ? item.installed
            : undefined;
      return {
        app_id: appId,
        name,
        description,
        icon: typeof item.icon === 'string' ? item.icon : undefined,
        category: typeof item.category === 'string' ? item.category : undefined,
        enabled,
        owner_id: typeof item.owner_id === 'string' ? item.owner_id : undefined,
        is_owner: typeof item.is_owner === 'boolean' ? item.is_owner : undefined,
        is_installed: isInstalled,
        installed: isInstalled,
        is_system:
          typeof item.is_system === 'boolean'
            ? item.is_system
            : typeof item.system === 'boolean'
              ? item.system
              : undefined,
        hidden: typeof item.hidden === 'boolean' ? item.hidden : undefined,
        is_hidden: typeof item.is_hidden === 'boolean' ? item.is_hidden : undefined,
        visibility: typeof item.visibility === 'string' ? item.visibility : undefined,
        ui: normalizeExtensionUiManifest(item.ui),
        tools: Array.isArray(item.tools)
          ? (item.tools as Array<Record<string, unknown>>)
              .filter((t) => t && typeof t === 'object' && typeof t.name === 'string')
              .map((t) => ({
                name: String(t.name).trim(),
                description: typeof t.description === 'string' ? t.description : undefined,
                price: typeof t.price === 'number' ? t.price : undefined,
              }))
              .filter((t) => t.name.length > 0 && !t.name.startsWith('__'))
          : undefined,
      };
    })
    .filter((x) => x.app_id.length > 0);
}

export const AppsView: React.FC<AppsViewProps> = ({
  apps,
  setApps,
  userId,
  onOpenApp,
  onOpenCloudPanel: _onOpenCloudPanel,
}) => {
  const { t, locale } = useI18n();
  const [subTab, setSubTab] = useState<AppsSubTab>(() => {
    if (typeof window !== 'undefined') {
      const tab = new URLSearchParams(window.location.search).get('tab')?.toLowerCase();
      if (tab === 'marketplace') return 'marketplace';
    }
    return 'installed';
  });
  const [installed, setInstalled] = useState<InstalledExtensionItem[]>([]);
  const [marketplaceTotal, setMarketplaceTotal] = useState<number>(apps.length);
  const [loadingInstalled, setLoadingInstalled] = useState(false);
  const [busyAppId, setBusyAppId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);

  const [activeExt, setActiveExt] = useState<InstalledExtensionItem | null>(null);
  const [activeUi, setActiveUi] = useState<UINode | null>(null);
  const [extLoading, setExtLoading] = useState(false);

  useEffect(() => {
    if (apps.length > marketplaceTotal) {
      setMarketplaceTotal(apps.length);
    }
  }, [apps.length, marketplaceTotal]);

  const loadInstalled = useCallback(async () => {
    if (isPreviewRuntime()) {
      setInstalled([]);
      setStatusError(null);
      setLoadingInstalled(false);
      return;
    }
    setLoadingInstalled(true);
    setStatusError(null);
    try {
      const raw = isTauriRuntime()
        ? await invokeCommand<unknown>('list_installed_extensions')
        : await api.getInstalledExtensions();
      const list = parseInstalledList(raw);
      setInstalled(list);
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingInstalled(false);
    }
  }, []);

  useEffect(() => {
    loadInstalled();
  }, [loadInstalled]);

  const reconciledInstalled = useMemo(
    () => reconcileInstalledExtensions(installed, apps),
    [installed, apps]
  );

  const filteredInstalled = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return reconciledInstalled;
    return reconciledInstalled.filter(
      (ext) =>
        ext.name.toLowerCase().includes(q) ||
        ext.app_id.toLowerCase().includes(q) ||
        ext.description.toLowerCase().includes(q)
    );
  }, [reconciledInstalled, search]);

  const handleToggleEnabled = async (ext: InstalledExtensionItem) => {
    const nextEnabled = !ext.enabled;
    setBusyAppId(ext.app_id);
    setStatusError(null);
    try {
      if (isTauriRuntime()) {
        await invokeCommand('toggle_extension_enabled', {
          app_id: ext.app_id,
          enabled: nextEnabled,
        });
      } else {
        await api.toggleExtensionEnabled(ext.app_id, nextEnabled);
      }
      setInstalled((prev) =>
        prev.map((item) =>
          item.app_id === ext.app_id ? { ...item, enabled: nextEnabled } : item
        )
      );
      setApps((prev) =>
        prev.map((item) =>
          item.app_id === ext.app_id ? { ...item, enabled: nextEnabled } : item
        )
      );
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAppId(null);
    }
  };

  const handleOpenExtension = async (ext: InstalledExtensionItem) => {
    if (onOpenApp) {
      onOpenApp(ext.app_id);
      return;
    }
    setActiveExt(ext);
    setActiveUi(null);
    setExtLoading(true);
    setStatusError(null);
    try {
      const candidates =
        ext.app_id === 'billing'
          ? ['__panel__dashboard', 'render', 'dashboard']
          : ['render', '__panel__dashboard', '__panel__main', 'dashboard'];

      let foundUi: UINode | null = null;
      let lastErr: unknown = null;

      for (const fnName of candidates) {
        try {
          const res = (isTauriRuntime()
            ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
                app_id: ext.app_id,
                function: fnName,
                params: ext.app_id === 'billing' ? { section: 'account' } : {},
              })
            : await api.callExtension(
                ext.app_id,
                fnName,
                ext.app_id === 'billing' ? { section: 'account' } : {},
                userId
              )) as Record<string, unknown>;
          const uiNode = extractDeclarativeUiNode(res);
          if (uiNode) {
            foundUi = uiNode;
            break;
          }
        } catch (err) {
          lastErr = err;
        }
      }

      if (foundUi) {
        setActiveUi(foundUi);
      } else if (lastErr) {
        setStatusError(lastErr instanceof Error ? lastErr.message : String(lastErr));
      } else {
        setStatusError(
          locale === 'ru'
            ? `Расширение "${ext.name}" не вернуло декларативный UI-экран.`
            : `Extension "${ext.name}" did not return a declarative UI schema.`
        );
      }
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtLoading(false);
    }
  };

  const handleExtensionAction = async (action: {
    action: string;
    function?: string;
    params?: Record<string, unknown>;
    url?: string;
    path?: string;
  }) => {
    if (!activeExt) return;
    if (action.action === 'open' || action.action === 'navigate') {
      const target = action.url || action.path;
      if (target) {
        try {
          const parsed = new URL(target, window.location.href);
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            window.open(parsed.href, '_blank', 'noopener,noreferrer');
          }
        } catch {
          // ignore malformed url
        }
      }
      return;
    }
    setExtLoading(true);
    setStatusError(null);
    try {
      const fnName = action.function || action.action || 'action';
      const res = (isTauriRuntime()
        ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
            app_id: activeExt.app_id,
            function: fnName,
            params: action.params || {},
          })
        : await api.callExtension(
            activeExt.app_id,
            fnName,
            action.params || {},
            userId
          )) as Record<string, unknown>;
      const nextUi = extractDeclarativeUiNode(res);
      if (nextUi) {
        setActiveUi(nextUi);
      }
    } catch (err: unknown) {
      setStatusError(err instanceof Error ? err.message : String(err));
    } finally {
      setExtLoading(false);
    }
  };

  return (
    <div className="flex flex-col h-full w-full bg-app overflow-hidden">
      {/* Header & Tabs */}
      <div className="px-4 sm:px-6 py-3.5 border-b border-hair bg-panel flex flex-col lg:flex-row lg:items-center justify-between gap-3 shrink-0">
        <div className="min-w-0">
          <h1 className="text-sm font-semibold text-body flex items-center gap-2">
            <Package className="h-4 w-4 text-primary shrink-0" />
            <span className="truncate">{t('apps.title')}</span>
          </h1>
          <p className="text-xs text-muted mt-0.5">{t('apps.subtitle')}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-app p-1 border border-hair max-w-full">
            {(
              [
                ['installed', t('apps.tab_installed'), Package, reconciledInstalled.length],
                ['marketplace', t('apps.tab_marketplace'), ShoppingBag, marketplaceTotal || apps.length],
              ] as const
            ).map(([id, label, Icon, count]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`shrink-0 whitespace-nowrap inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-3 py-1 sm:py-1.5 rounded-md text-[11px] sm:text-xs transition-colors ${
                  subTab === id
                    ? 'bg-card text-body font-semibold'
                    : 'text-muted hover:text-body'
                }`}
              >
                <Icon className="h-3.5 w-3.5 text-primary shrink-0" />
                <span>{label}</span>
                <span className="text-[10px] font-mono px-1 sm:px-1.5 rounded bg-panel text-muted">
                  {count}
                </span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        {subTab === 'installed' && (
          <div className="max-w-5xl mx-auto flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full sm:w-72">
                <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('apps.search')}
                  className="w-full rounded-lg border border-hair bg-panel py-1.5 pl-9 pr-3 text-xs text-body placeholder:text-muted focus:border-[var(--imp-color-primary)] focus:outline-none"
                />
              </div>

              <button
                type="button"
                onClick={loadInstalled}
                disabled={loadingInstalled}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-hair bg-panel text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingInstalled ? 'animate-spin' : ''}`} />
                <span>{t('chat.refresh')}</span>
              </button>
            </div>

            {statusError && (
              <UiAlert
                variant="warning"
                title={locale === 'ru' ? 'Ответ сервиса' : 'Service notice'}
                message={statusError}
              />
            )}

            {activeExt && (
              <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4">
                <div className="flex items-center justify-between border-b border-hair pb-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-sm font-semibold text-body truncate">
                      {activeExt.name}
                    </span>
                    <UiBadge label={activeExt.app_id} variant="default" />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveExt(null);
                      setActiveUi(null);
                    }}
                    className="inline-flex items-center gap-1 text-xs text-muted hover:text-body"
                  >
                    <X className="h-4 w-4" />
                    <span>{locale === 'ru' ? 'Закрыть' : 'Close'}</span>
                  </button>
                </div>

                <div className="min-h-[140px] rounded-xl border border-hair bg-app p-4">
                  {extLoading ? (
                    <div className="flex items-center justify-center h-28 text-xs text-muted">
                      {locale === 'ru' ? 'Загрузка экрана расширения...' : 'Loading extension view...'}
                    </div>
                  ) : activeUi ? (
                    <DeclarativeRenderer node={activeUi} onAction={handleExtensionAction} />
                  ) : (
                    <div className="text-xs text-muted">
                      {locale === 'ru' ? 'Нет декларативного экрана' : 'No declarative UI returned.'}
                    </div>
                  )}
                </div>
              </div>
            )}

            {filteredInstalled.length === 0 && !loadingInstalled ? (
              <UiEmpty
                title={t('apps.empty_installed')}
                description={
                  locale === 'ru'
                    ? 'Установите приложения на вкладке «Маркетплейс» или подключите к аккаунту в веб-панели.'
                    : 'Install apps from Marketplace or manage them in your Imperal account.'
                }
              />
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredInstalled.map((ext) => {
                  const isBusy = busyAppId === ext.app_id;
                  return (
                    <div
                      key={ext.app_id}
                      className="rounded-xl border border-hair bg-panel p-4 flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <DeclarativeRenderer
                              node={{
                                id: `installed-icon-${ext.app_id}`,
                                type: 'appicon',
                                props: {
                                  app_id: ext.app_id,
                                  display_name: ext.name,
                                },
                              }}
                            />
                            <div className="min-w-0">
                              <div className="text-sm font-semibold text-body truncate">
                                {ext.name}
                              </div>
                              <div className="text-[11px] font-mono text-muted truncate mt-0.5">
                                {ext.app_id}
                              </div>
                            </div>
                          </div>
                          <UiBadge
                            label={ext.enabled ? t('apps.enabled') : t('apps.disabled')}
                            variant={ext.enabled ? 'success' : 'default'}
                          />
                        </div>
                        {ext.description && (
                          <p className="mt-2 text-xs text-muted line-clamp-2 leading-relaxed">
                            {ext.description}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between gap-2 border-t border-hair pt-3">
                        <span className="text-[10px] text-muted uppercase font-mono">
                          {ext.category || 'extension'}
                        </span>

                        <div className="flex items-center gap-2">
                          {ext.enabled && (
                            <button
                              type="button"
                              onClick={() => handleOpenExtension(ext)}
                              className="inline-flex items-center gap-1 rounded-md border border-hair bg-app px-2.5 py-1 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] transition-colors"
                            >
                              <Play className="h-3 w-3 text-primary" />
                              <span>{t('apps.open')}</span>
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleEnabled(ext)}
                            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                              ext.enabled
                                ? 'border-hair bg-app text-muted hover:text-body'
                                : 'border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/12 text-primary'
                            }`}
                          >
                            {!ext.enabled && <CheckCircle2 className="h-3 w-3" />}
                            <span>{ext.enabled ? t('apps.disable') : t('apps.enable')}</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {subTab === 'marketplace' && (
          <MarketplaceTab
            apps={apps}
            setApps={setApps}
            userId={userId}
            onOpenApp={onOpenApp ? (app) => onOpenApp(app.app_id) : undefined}
            onInstalledChange={loadInstalled}
            onTotalChange={setMarketplaceTotal}
          />
        )}
      </div>
    </div>
  );
};
