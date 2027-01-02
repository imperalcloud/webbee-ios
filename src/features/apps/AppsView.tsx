import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Package, Play, Power, ShoppingBag, X } from 'lucide-react';
import { DAppIcon, DeclarativeRenderer, type UINode } from '@imperal/ui-kit';
import { AppCard, AppCardButton, formatInstalls, humanizeCategory } from '../../components/AppCard';
import {
  CATALOG_CONTAINER,
  CatalogChips,
  CatalogGrid,
  CatalogPage,
  CatalogSelect,
  CatalogToolbar,
} from '../../components/CatalogPage';
import { api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import { extractDeclarativeUiNode, reconcileInstalledExtensions } from '@imperal/ui-kit/shell';
import { normalizeExtensionUiManifest, prefetchExtensionApp } from '../../lib/extensionPanels';
import { UiAlert, UiBadge, UiEmpty, isPreviewRuntime, useI18n } from '../../lib/ui-helpers';
import { MarketplaceTab } from '../marketplace/MarketplaceTab';
import type { ExtensionApp, InstalledExtensionItem } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button, CountBadge, SegmentedControl } from '@imperal/ui-kit/controls';

interface AppsViewProps {
  apps: ExtensionApp[];
  setApps: React.Dispatch<React.SetStateAction<ExtensionApp[]>>;
  userId?: string;
  onOpenApp?: (appId: string) => void;
  onOpenCloudPanel: () => void;
}

type AppsSubTab = 'installed' | 'marketplace';
type InstalledStatusFilter = 'all' | 'enabled' | 'disabled';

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
        ui: normalizeExtensionUiManifest(item.ui, item),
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
  const { t } = useI18n();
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
  const [statusFilter, setStatusFilter] = useState<InstalledStatusFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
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

  const installedCategories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const ext of reconciledInstalled) {
      const key = ext.category || '';
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([id, count]) => ({ id, label: humanizeCategory(id), count }));
  }, [reconciledInstalled]);

  const filteredInstalled = useMemo(() => {
    const q = search.trim().toLowerCase();
    return reconciledInstalled.filter((ext) => {
      if (statusFilter === 'enabled' && !ext.enabled) return false;
      if (statusFilter === 'disabled' && ext.enabled) return false;
      if (categoryFilter !== 'all' && (ext.category || '') !== categoryFilter) return false;
      if (!q) return true;
      return (
        ext.name.toLowerCase().includes(q) ||
        ext.app_id.toLowerCase().includes(q) ||
        ext.description.toLowerCase().includes(q)
      );
    });
  }, [reconciledInstalled, search, statusFilter, categoryFilter]);

  // Catalog facts for installed apps (author, installs, rating, category name), so their cards show the same meta
  const catalogById = useMemo(() => new Map(apps.map((a) => [a.app_id, a])), [apps]);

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
          tx('appsView.extension_did_not_return_a', { name: ext.name })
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
    <div className="flex flex-col h-full w-full pane-app overflow-hidden">
      {/* One header for the whole Apps screen: title, one description line, the three tabs */}
      <div className="border-b divide-hairline pane-panel shrink-0">
        <div
          className={`${CATALOG_CONTAINER} py-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3`}
        >
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-body flex items-center gap-2">
              <Package className="h-4 w-4 text-primary shrink-0" />
              <span className="truncate">{t('apps.title')}</span>
            </h1>
            <p className="text-xs text-muted mt-0.5">{t('apps.subtitle')}</p>
          </div>

          <SegmentedControl
            size="sm"
            className="max-w-full self-start lg:self-auto"
            aria-label={t('apps.title')}
            value={subTab}
            onValueChange={(v) => setSubTab(v)}
            options={(
              [
                ['installed', t('apps.tab_installed'), Package, reconciledInstalled.length],
                ['marketplace', t('apps.tab_marketplace'), ShoppingBag, marketplaceTotal || apps.length],
              ] as const
            ).map(([id, label, Icon, count]) => ({
              value: id,
              icon: <Icon className="h-3.5 w-3.5 shrink-0" />,
              label: (
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                  {label}
                  <CountBadge count={count} quiet={subTab !== id} showZero />
                </span>
              ),
            }))}
          />
        </div>
      </div>

      {/* Tab content: the same width and padding for all three tabs */}
      <div className="flex-1 overflow-y-auto">
        <div className={`${CATALOG_CONTAINER} py-4 sm:py-6`}>
          {subTab === 'installed' && (
            <CatalogPage
              testId="apps-installed"
              toolbar={
                <CatalogToolbar
                  search={search}
                  onSearch={setSearch}
                  placeholder={t('apps.search')}
                  clearLabel={t('apps.close')}
                  filters={
                    <CatalogSelect<InstalledStatusFilter>
                      label={tx('appsView.status')}
                      value={statusFilter}
                      onChange={setStatusFilter}
                      options={[
                        { value: 'all', label: tx('appsView.all') },
                        { value: 'enabled', label: t('apps.enabled') },
                        { value: 'disabled', label: t('apps.disabled') },
                      ]}
                    />
                  }
                  onRefresh={() => void loadInstalled()}
                  refreshing={loadingInstalled}
                  refreshLabel={t('apps.refresh')}
                />
              }
              chips={
                installedCategories.length > 1 ? (
                  <CatalogChips
                    active={categoryFilter}
                    onChange={setCategoryFilter}
                    items={[
                      { id: 'all', label: t('apps.all_categories'), count: reconciledInstalled.length },
                      ...installedCategories,
                    ]}
                  />
                ) : undefined
              }
            >
              {statusError && (
                <UiAlert
                  variant="warning"
                  title={tx('appsView.service_notice')}
                  message={statusError}
                />
              )}

              {activeExt && (
                <div className="surface border p-5 flex flex-col gap-4">
                  <div className="flex items-center justify-between border-b divide-hairline pb-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-semibold text-body truncate">{activeExt.name}</span>
                      <UiBadge label={activeExt.app_id} variant="default" />
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setActiveExt(null);
                        setActiveUi(null);
                      }}
                      className="text-muted"
                      leading={<X className="h-4 w-4" />}
                    >
                      <span>{tx('appsView.close')}</span>
                    </Button>
                  </div>

                  <div className="min-h-[140px] surface border p-4">
                    {extLoading ? (
                      <div className="flex items-center justify-center h-28 text-xs text-muted">
                        {tx('appsView.loading_extension_view')}
                      </div>
                    ) : activeUi ? (
                      <DeclarativeRenderer node={activeUi} onAction={handleExtensionAction} />
                    ) : (
                      <div className="text-xs text-muted">
                        {tx('appsView.no_declarative_ui_returned')}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {filteredInstalled.length === 0 && !loadingInstalled ? (
                <UiEmpty
                  title={t('apps.empty_installed')}
                  description={
                    tx('appsView.install_apps_from_marketplace_or')
                  }
                />
              ) : (
                <CatalogGrid>
                  {filteredInstalled.map((ext) => {
                    const isBusy = busyAppId === ext.app_id;
                    const catalog = catalogById.get(ext.app_id);
                    const toolCount = ext.tools?.length ?? catalog?.tool_count;
                    const author = catalog?.developer_name || catalog?.developer_nickname || '';
                    return (
                      <AppCard
                        key={ext.app_id}
                        onPrefetch={
                          ext.enabled && !isPreviewRuntime()
                            ? () => void prefetchExtensionApp(ext.app_id, apps, { userId })
                            : undefined
                        }
                        icon={
                          <DAppIcon
                            node={{
                              id: `installed-icon-${ext.app_id}`,
                              type: 'appicon',
                              props: { app_id: ext.app_id, display_name: ext.name },
                            }}
                          />
                        }
                        title={ext.name}
                        subtitle={author ? `${author} · ${ext.app_id}` : ext.app_id}
                        status={{
                          label: ext.enabled ? t('apps.enabled') : t('apps.disabled'),
                          tone: ext.enabled ? 'success' : 'default',
                        }}
                        description={ext.description}
                        descriptionFallback={tx('appsView.no_description_provided')}
                        meta={{
                          category: {
                            label:
                              catalog?.category_name ||
                              (ext.category
                                ? humanizeCategory(ext.category)
                                : tx('appsView.extension')),
                            icon: catalog?.category_icon,
                          },
                          installs: catalog ? formatInstalls(catalog.install_count) : undefined,
                          installsTitle: t('apps.installs_count'),
                          rating: catalog?.avg_rating,
                          tools: toolCount,
                          toolsTitle: ext.tools?.map((tool) => tool.name).join(', '),
                        }}
                        secondary={
                          ext.enabled ? (
                            <AppCardButton
                              label={t('apps.disable')}
                              icon={<Power className="h-3 w-3" />}
                              onClick={() => void handleToggleEnabled(ext)}
                              busy={isBusy}
                            />
                          ) : undefined
                        }
                        primary={
                          ext.enabled ? (
                            <AppCardButton
                              variant="primary"
                              label={t('apps.open')}
                              icon={<Play className="h-3 w-3" />}
                              onClick={() => void handleOpenExtension(ext)}
                            />
                          ) : (
                            <AppCardButton
                              variant="primary"
                              label={t('apps.enable')}
                              icon={<CheckCircle2 className="h-3 w-3" />}
                              onClick={() => void handleToggleEnabled(ext)}
                              busy={isBusy}
                            />
                          )
                        }
                      />
                    );
                  })}
                </CatalogGrid>
              )}
            </CatalogPage>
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
    </div>
  );
};
