import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  Play,
  RefreshCw,
  Search,
  ShoppingBag,
  Star,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  DAppIcon,
  DSlideOver,
  DeclarativeRenderer,
  type UIAction,
  type UINode,
} from '@imperal/ui-kit';
import { ApiRequestError, api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import {
  extractDeclarativeUiNode,
  filterMarketplaceCatalogApps,
  filterMarketplaceCategories,
  mergeMarketplaceCatalogApps,
} from '../../lib/marketplaceFilters';
import { UiAlert, UiBadge, UiEmpty, formatIsoShort, useI18n } from '../../lib/ui-helpers';
import type {
  ExtensionApp,
  MarketplaceCategoryCount,
  MarketplaceReview,
} from '../../types';

interface MarketplaceTabProps {
  apps: ExtensionApp[];
  setApps: React.Dispatch<React.SetStateAction<ExtensionApp[]>>;
  onOpenApp?: (app: ExtensionApp) => void;
  onInstalledChange?: () => void;
  onTotalChange?: (total: number) => void;
  userId?: string;
}

type MarketplaceSort = 'installs' | 'actions' | 'rating' | 'newest' | 'name';

const PER_PAGE = 24;

function getAppTitle(app: ExtensionApp): string {
  return app.display_name || app.title || app.name || app.app_id;
}

function getAppSummary(app: ExtensionApp): string {
  return app.short_description || app.description || '';
}

function isAppInstalled(app: ExtensionApp): boolean {
  return Boolean(app.is_installed ?? app.installed);
}

function formatInstalls(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k`;
  return String(count);
}

function formatErrorMessage(err: unknown, fallback404: string): string {
  if (err instanceof ApiRequestError && err.status === 404) {
    return fallback404;
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (msg.includes('404')) {
    return fallback404;
  }
  return msg;
}

export function MarketplaceTab({
  apps,
  setApps,
  onOpenApp,
  onInstalledChange,
  onTotalChange,
  userId,
}: MarketplaceTabProps) {
  const { t, locale } = useI18n();

  const [catalogApps, setCatalogApps] = useState<ExtensionApp[]>(() =>
    filterMarketplaceCatalogApps(apps)
  );
  const [categories, setCategories] = useState<MarketplaceCategoryCount[]>([]);
  const [activeCategory, setActiveCategory] = useState<string>('all');
  const [sort, setSort] = useState<MarketplaceSort>('installs');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(() => filterMarketplaceCatalogApps(apps).length);
  const [pages, setPages] = useState(1);
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  const [installingId, setInstallingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError?: boolean } | null>(null);

  // Slide-over detail drawer
  const [detailApp, setDetailApp] = useState<ExtensionApp | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailReviews, setDetailReviews] = useState<MarketplaceReview[]>([]);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Active Extension Running via DeclarativeRenderer
  const [activeApp, setActiveApp] = useState<ExtensionApp | null>(null);
  const [activeUINode, setActiveUINode] = useState<UINode | null>(null);
  const [appLoading, setAppLoading] = useState(false);

  const requestSeqRef = useRef(0);
  const appsRef = useRef(apps);
  appsRef.current = apps;

  // Keep local fallback synced when parent apps update before first fetch settles
  useEffect(() => {
    const visible = filterMarketplaceCatalogApps(apps);
    if (catalogApps.length === 0 && visible.length > 0 && page === 1 && activeCategory === 'all' && !debouncedSearch) {
      setCatalogApps(visible);
      setTotal(visible.length);
    }
  }, [apps, catalogApps.length, page, activeCategory, debouncedSearch]);

  // Debounce search input
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setDebouncedSearch(searchInput.trim());
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  // Load categories in active UI locale
  useEffect(() => {
    let cancelled = false;
    api
      .getMarketplaceCategories(locale, true)
      .then((list) => {
        if (!cancelled) {
          setCategories(
            filterMarketplaceCategories(list).filter(
              (c) => c.count > 0 || c.category === activeCategory
            )
          );
        }
      })
      .catch(() => {
        // Optional metadata; catalog still works with "All"
      });
    return () => {
      cancelled = true;
    };
  }, [locale, activeCategory]);

  const loadCatalogPage = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoadingCatalog(true);
    try {
      const res = await api.getMarketplaceAppsPage({
        search: debouncedSearch || undefined,
        category: activeCategory !== 'all' ? activeCategory : undefined,
        sort,
        page,
        per_page: PER_PAGE,
      });
      if (seq !== requestSeqRef.current) return;
      const visibleApps = filterMarketplaceCatalogApps(res.apps as ExtensionApp[]);
      setCatalogApps(visibleApps);
      setTotal(res.total);
      setPages(Math.max(1, res.pages));
      if (activeCategory === 'all' && !debouncedSearch) {
        onTotalChange?.(res.total);
      }
      if (visibleApps.length > 0) {
        setApps((prev) => mergeMarketplaceCatalogApps(prev, visibleApps));
      }
    } catch (err: unknown) {
      if (seq !== requestSeqRef.current) return;
      // Fallback to in-memory apps list if gateway is offline
      const q = debouncedSearch.toLowerCase();
      const visibleFallback = filterMarketplaceCatalogApps(appsRef.current);
      const filtered = visibleFallback.filter((app) => {
        const matchesCat = activeCategory === 'all' || app.category === activeCategory;
        const matchesQ =
          !q ||
          getAppTitle(app).toLowerCase().includes(q) ||
          getAppSummary(app).toLowerCase().includes(q) ||
          app.app_id.toLowerCase().includes(q);
        return matchesCat && matchesQ;
      });
      setCatalogApps(filtered);
      setTotal(filtered.length);
      setPages(1);
      if (visibleFallback.length === 0) {
        setStatusMessage({
          text: formatErrorMessage(err, t('apps.err_not_visible')),
          isError: true,
        });
      }
    } finally {
      if (seq === requestSeqRef.current) {
        setLoadingCatalog(false);
      }
    }
  }, [debouncedSearch, activeCategory, sort, page, setApps, onTotalChange, t]);

  useEffect(() => {
    void loadCatalogPage();
  }, [loadCatalogPage]);

  const installedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const a of apps) {
      if (isAppInstalled(a)) ids.add(a.app_id);
    }
    for (const a of catalogApps) {
      if (isAppInstalled(a)) ids.add(a.app_id);
    }
    return ids;
  }, [apps, catalogApps]);

  const markInstalledInState = useCallback(
    (appId: string, nextInstalled: boolean) => {
      const patch = (list: ExtensionApp[]) =>
        list.map((item) =>
          item.app_id === appId
            ? { ...item, is_installed: nextInstalled, installed: nextInstalled }
            : item
        );
      setCatalogApps(patch);
      setApps(patch);
      setDetailApp((prev) =>
        prev && prev.app_id === appId
          ? { ...prev, is_installed: nextInstalled, installed: nextInstalled }
          : prev
      );
    },
    [setApps]
  );

  const handleInstallToggle = async (app: ExtensionApp) => {
    const currentlyInstalled = installedIds.has(app.app_id) || isAppInstalled(app);
    const title = getAppTitle(app);
    setInstallingId(app.app_id);
    setStatusMessage(null);
    try {
      if (currentlyInstalled) {
        if (isTauriRuntime()) {
          await invokeCommand('uninstall_marketplace_app', { app_id: app.app_id });
        } else {
          await api.uninstallExtension(app.app_id);
        }
        markInstalledInState(app.app_id, false);
        setStatusMessage({ text: `${title} - ${t('apps.uninstalled_ok')}` });
      } else {
        if (isTauriRuntime()) {
          await invokeCommand('install_marketplace_app', { app_id: app.app_id });
        } else {
          await api.installExtension(app.app_id);
        }
        markInstalledInState(app.app_id, true);
        setStatusMessage({ text: `${title} - ${t('apps.installed_ok')}` });
      }
      onInstalledChange?.();
    } catch (err: unknown) {
      setStatusMessage({
        text: formatErrorMessage(err, t('apps.err_not_visible')),
        isError: true,
      });
    } finally {
      setInstallingId(null);
    }
  };

  const handleOpenDetails = async (app: ExtensionApp) => {
    setDetailApp(app);
    setDetailLoading(true);
    setDetailError(null);
    setDetailReviews([]);
    try {
      const [fullRes, reviewsRes] = await Promise.allSettled([
        api.getMarketplaceAppDetail(app.app_id),
        api.getMarketplaceAppReviews(app.app_id, 15),
      ]);
      if (fullRes.status === 'fulfilled') {
        setDetailApp((prev) =>
          prev && prev.app_id === app.app_id ? { ...prev, ...fullRes.value } : fullRes.value
        );
      } else {
        setDetailError(formatErrorMessage(fullRes.reason, t('apps.err_not_visible')));
      }
      if (reviewsRes.status === 'fulfilled') {
        setDetailReviews(reviewsRes.value);
      }
    } finally {
      setDetailLoading(false);
    }
  };

  const handleOpenApp = async (app: ExtensionApp) => {
    if (onOpenApp) {
      onOpenApp(app);
      return;
    }
    const title = getAppTitle(app);
    setActiveApp(app);
    setAppLoading(true);
    setStatusMessage(null);
    try {
      const candidates =
        app.app_id === 'billing'
          ? ['__panel__dashboard', 'render', 'dashboard']
          : ['render', '__panel__dashboard', '__panel__main', 'dashboard'];
      const params = app.app_id === 'billing' ? { section: 'account' } : {};
      let foundUi: UINode | null = null;
      let lastErr: unknown = null;

      for (const fnName of candidates) {
        try {
          const res = (isTauriRuntime()
            ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
                app_id: app.app_id,
                function: fnName,
                params,
              })
            : await api.callExtension(app.app_id, fnName, params, userId)) as Record<string, unknown>;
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
        setActiveUINode(foundUi);
      } else if (lastErr) {
        throw lastErr;
      } else {
        setActiveUINode(null);
        setStatusMessage({
          text: `${title}: ${locale === 'ru' ? 'нет декларативного UI-экрана.' : 'returned no declarative UI payload.'}`,
          isError: true,
        });
      }
    } catch (err: unknown) {
      setActiveApp(null);
      setActiveUINode(null);
      setStatusMessage({
        text: formatErrorMessage(err, t('apps.err_not_visible')),
        isError: true,
      });
    } finally {
      setAppLoading(false);
    }
  };

  const handleAppAction = async (action: UIAction) => {
    if (!activeApp) return;
    try {
      setAppLoading(true);
      if (action.action === 'open' || action.action === 'navigate') {
        const target = action.url || action.path;
        if (target) {
          try {
            const parsed = new URL(target, window.location.href);
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
              window.open(parsed.href, '_blank', 'noopener,noreferrer');
            } else {
              setStatusMessage({
                text: `Blocked untrusted URL protocol: ${parsed.protocol}`,
                isError: true,
              });
            }
          } catch {
            setStatusMessage({ text: `Invalid URL: ${target}`, isError: true });
          }
        }
        return;
      }
      if (action.action === 'send') {
        setStatusMessage({
          text: `Event sent: ${action.message || JSON.stringify(action.params || {})}`,
        });
        return;
      }
      const fnName = action.function || action.action || 'action';
      const res = (isTauriRuntime()
        ? await invokeCommand<Record<string, unknown>>('call_extension_action', {
            app_id: activeApp.app_id,
            function: fnName,
            params: action.params || {},
          })
        : await api.callExtension(
            activeApp.app_id,
            fnName,
            action.params || {},
            userId
          )) as Record<string, unknown>;
      const nextUi = extractDeclarativeUiNode(res);
      if (nextUi) {
        setActiveUINode(nextUi);
      }
    } catch (err: unknown) {
      setStatusMessage({
        text: formatErrorMessage(err, t('apps.err_not_visible')),
        isError: true,
      });
    } finally {
      setAppLoading(false);
    }
  };

  const detailInstalled = detailApp
    ? installedIds.has(detailApp.app_id) || isAppInstalled(detailApp)
    : false;

  const detailSlideOverNode = useMemo<UINode | null>(() => {
    if (!detailApp) return null;
    const title = getAppTitle(detailApp);
    const summary = getAppSummary(detailApp);
    const devLabel =
      detailApp.developer_name ||
      detailApp.developer_nickname ||
      detailApp.developer_id ||
      'Imperal';
    const pricingLabel =
      detailApp.pricing_model === 'free' ? t('apps.free') : detailApp.pricing_model || t('apps.paid');
    const children: UINode[] = [];

    if (detailError) {
      children.push({
        id: 'detail-error',
        type: 'alert',
        props: {
          variant: 'warn',
          message: detailError,
        },
      });
    }

    children.push({
      id: 'detail-header-card',
      type: 'card',
      props: {
        padding: true,
        border: true,
        content: [
          {
            id: 'detail-header-row',
            type: 'row',
            props: {
              gap: '3',
              align: 'center',
              children: [
                {
                  id: 'detail-icon',
                  type: 'appicon',
                  props: {
                    app_id: detailApp.app_id,
                    display_name: title,
                  },
                },
                {
                  id: 'detail-meta-col',
                  type: 'column',
                  props: {
                    gap: '1',
                    children: [
                      {
                        id: 'detail-title',
                        type: 'text',
                        props: { text: title, variant: 'subtitle' },
                      },
                      {
                        id: 'detail-sub',
                        type: 'text',
                        props: {
                          text: `${detailApp.app_id} · ${devLabel}`,
                          variant: 'caption',
                          muted: true,
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
          ...(summary
            ? [
                {
                  id: 'detail-short-desc',
                  type: 'text',
                  props: { text: summary, variant: 'body' },
                } satisfies UINode,
              ]
            : []),
          {
            id: 'detail-badges',
            type: 'row',
            props: {
              gap: '2',
              wrap: true,
              children: [
                {
                  id: 'badge-cat',
                  type: 'badge',
                  props: {
                    label: detailApp.category_name || detailApp.category || 'tool',
                    color: 'blue',
                    size: 'sm',
                  },
                },
                {
                  id: 'badge-price',
                  type: 'badge',
                  props: {
                    label: pricingLabel,
                    color: detailApp.pricing_model === 'free' ? 'green' : 'purple',
                    size: 'sm',
                  },
                },
                {
                  id: 'badge-installs',
                  type: 'badge',
                  props: {
                    label: `${formatInstalls(detailApp.install_count)} ${t('apps.installs_count')}`,
                    color: 'gray',
                    size: 'sm',
                  },
                },
                ...(detailApp.avg_rating > 0
                  ? [
                      {
                        id: 'badge-rating',
                        type: 'badge',
                        props: {
                          label: `★ ${detailApp.avg_rating.toFixed(1)} (${detailApp.review_count})`,
                          color: 'yellow',
                          size: 'sm',
                        },
                      } satisfies UINode,
                    ]
                  : []),
              ],
            },
          },
          {
            id: 'detail-actions',
            type: 'row',
            props: {
              gap: '2',
              wrap: true,
              children: [
                {
                  id: 'detail-btn-install',
                  type: 'button',
                  props: {
                    label: detailInstalled ? t('apps.uninstall') : t('apps.install'),
                    variant: detailInstalled ? 'danger' : 'primary',
                    size: 'sm',
                    loading: installingId === detailApp.app_id,
                    on_click: {
                      action: 'call',
                      function: 'toggle_install',
                      params: { app_id: detailApp.app_id },
                    },
                  },
                },
                ...(detailInstalled
                  ? [
                      {
                        id: 'detail-btn-open',
                        type: 'button',
                        props: {
                          label: t('apps.open'),
                          variant: 'secondary',
                          size: 'sm',
                          on_click: {
                            action: 'call',
                            function: 'open_app',
                            params: { app_id: detailApp.app_id },
                          },
                        },
                      } satisfies UINode,
                    ]
                  : []),
              ],
            },
          },
        ],
      },
    });

    if (detailLoading) {
      children.push({
        id: 'detail-loading',
        type: 'loading',
        props: { message: t('apps.loading_details') },
      });
    }

    if (detailApp.long_description) {
      children.push({
        id: 'detail-long-desc',
        type: 'section',
        props: {
          title: t('apps.details'),
          children: [
            {
              id: 'detail-long-md',
              type: 'markdown',
              props: { content: detailApp.long_description },
            },
          ],
        },
      });
    }

    const kvItems: Array<{ key: string; value: string }> = [
      { key: t('apps.developer'), value: devLabel },
    ];
    if (detailApp.version) {
      kvItems.push({ key: t('apps.version'), value: `v${detailApp.version}` });
    }
    if (detailApp.updated_at || detailApp.created_at) {
      kvItems.push({
        key: locale === 'ru' ? 'Обновлено' : 'Updated',
        value: formatIsoShort(detailApp.updated_at || detailApp.created_at),
      });
    }
    children.push({
      id: 'detail-kv',
      type: 'keyvalue',
      props: { items: kvItems },
    });

    if (detailApp.website_url || detailApp.support_url) {
      const linkNodes: UINode[] = [];
      if (detailApp.website_url) {
        linkNodes.push({
          id: 'detail-link-website',
          type: 'link',
          props: { label: t('apps.website'), href: detailApp.website_url },
        });
      }
      if (detailApp.support_url) {
        linkNodes.push({
          id: 'detail-link-support',
          type: 'link',
          props: { label: t('apps.support'), href: detailApp.support_url },
        });
      }
      children.push({
        id: 'detail-links',
        type: 'row',
        props: { gap: '4', wrap: true, children: linkNodes },
      });
    }

    const tools = detailApp.tools || [];
    children.push({
      id: 'detail-tools-section',
      type: 'section',
      props: {
        title: `${t('apps.tools')} (${tools.length})`,
        children:
          tools.length > 0
            ? [
                {
                  id: 'detail-tools-list',
                  type: 'list',
                  props: {
                    items: tools.map((tool, idx) => ({
                      id: `tool-${idx}-${tool.name}`,
                      title: tool.name,
                      subtitle: tool.description || '',
                      meta:
                        typeof tool.price === 'number' && tool.price > 0
                          ? `${tool.price} tok`
                          : t('apps.free'),
                    })),
                  },
                },
              ]
            : [
                {
                  id: 'detail-no-tools',
                  type: 'text',
                  props: { text: t('apps.no_tools'), variant: 'caption', muted: true },
                },
              ],
      },
    });

    if (detailApp.changelog) {
      children.push({
        id: 'detail-changelog',
        type: 'section',
        props: {
          title: t('apps.changelog'),
          collapsible: true,
          collapsed: true,
          children: [
            {
              id: 'detail-changelog-md',
              type: 'markdown',
              props: { content: detailApp.changelog },
            },
          ],
        },
      });
    }

    children.push({
      id: 'detail-reviews-section',
      type: 'section',
      props: {
        title: `${t('apps.reviews')} (${detailReviews.length || detailApp.review_count || 0})`,
        children:
          detailReviews.length > 0
            ? [
                {
                  id: 'detail-reviews-list',
                  type: 'list',
                  props: {
                    items: detailReviews.map((rev, idx) => {
                      const author =
                        rev.author_name || rev.author_nickname || rev.nickname || 'User';
                      const stars = '★'.repeat(Math.max(1, Math.min(5, Math.round(rev.rating || 5))));
                      const text = rev.body || rev.comment || rev.title || '';
                      const verified = rev.verified_install || rev.verified;
                      return {
                        id: rev.id || rev.review_id || `rev-${idx}`,
                        title: `${stars} · ${author}${verified ? ` · ${t('apps.verified_install')}` : ''}`,
                        subtitle: text,
                        meta: rev.created_at ? formatIsoShort(rev.created_at) : undefined,
                      };
                    }),
                  },
                },
              ]
            : [
                {
                  id: 'detail-no-reviews',
                  type: 'text',
                  props: { text: t('apps.no_reviews'), variant: 'caption', muted: true },
                },
              ],
      },
    });

    return {
      id: `marketplace-detail-${detailApp.app_id}`,
      type: 'slideover',
      props: {
        title,
        subtitle: detailApp.app_id,
        open: true,
        width: 'lg',
        mode: 'modal',
        on_close: { action: 'call', function: 'close_detail', params: {} },
        children,
      },
    };
  }, [
    detailApp,
    detailError,
    detailInstalled,
    detailLoading,
    detailReviews,
    installingId,
    locale,
    t,
  ]);

  const handleDetailSlideOverAction = useCallback(
    (action: UIAction) => {
      if (!detailApp) return;
      if (action.function === 'close_detail') {
        setDetailApp(null);
        return;
      }
      if (action.function === 'toggle_install') {
        void handleInstallToggle(detailApp);
        return;
      }
      if (action.function === 'open_app') {
        const target = detailApp;
        setDetailApp(null);
        void handleOpenApp(target);
        return;
      }
      if ((action.action === 'open' || action.action === 'navigate') && (action.url || action.path)) {
        const rawUrl = action.url || action.path || '';
        try {
          const parsed = new URL(rawUrl, window.location.href);
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            window.open(parsed.href, '_blank', 'noopener,noreferrer');
          }
        } catch {
          // ignore invalid url
        }
      }
    },
    [detailApp]
  );

  return (
    <div className="max-w-6xl mx-auto flex flex-col gap-5">
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-[var(--imp-color-primary)]/14 border border-[var(--imp-color-primary)]/30 flex items-center justify-center text-primary shrink-0">
            <ShoppingBag className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-base font-semibold tracking-tight text-body">
                {t('apps.tab_marketplace')}
              </h2>
              <UiBadge label={`${total} ${t('apps.catalog_count')}`} variant="default" />
            </div>
            <p className="text-xs text-muted truncate">
              {locale === 'ru'
                ? 'Официальный каталог расширений и коннекторов Imperal'
                : 'Official Imperal catalog of extensions and system connectors'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-none sm:w-64 min-w-[180px]">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted pointer-events-none" />
            <input
              type="text"
              placeholder={t('apps.search')}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="w-full rounded-lg border border-hair bg-panel py-1.5 pl-9 pr-8 text-xs text-body placeholder:text-muted focus:border-[var(--imp-color-primary)] focus:outline-none"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => setSearchInput('')}
                aria-label={t('apps.close')}
                className="absolute right-2.5 top-2 text-muted hover:text-body"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <label className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-panel px-2.5 py-1.5 text-xs text-muted">
            <span className="shrink-0">{t('apps.sort_label')}:</span>
            <select
              value={sort}
              onChange={(e) => {
                setPage(1);
                setSort(e.target.value as MarketplaceSort);
              }}
              aria-label={t('apps.sort_label')}
              className="bg-transparent text-xs font-medium text-body focus:outline-none cursor-pointer"
            >
              <option value="installs">{t('apps.sort_installs')}</option>
              <option value="actions">{t('apps.sort_actions')}</option>
              <option value="rating">{t('apps.sort_rating')}</option>
              <option value="newest">{t('apps.sort_newest')}</option>
              <option value="name">{t('apps.sort_name')}</option>
            </select>
          </label>

          <button
            type="button"
            onClick={() => void loadCatalogPage()}
            disabled={loadingCatalog}
            className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-panel px-3 py-1.5 text-xs text-muted hover:text-body transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loadingCatalog ? 'animate-spin' : ''}`} />
            <span>{t('apps.refresh')}</span>
          </button>
        </div>
      </div>

      {statusMessage && (
        <UiAlert
          variant={statusMessage.isError ? 'error' : 'info'}
          message={statusMessage.text}
          dismissible
        />
      )}

      {/* Active Declarative Extension Runner */}
      {activeApp && (
        <div className="rounded-2xl border border-hair bg-panel p-5 flex flex-col gap-4 shadow-lg">
          <div className="flex items-center justify-between gap-3 border-b border-hair pb-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <DAppIcon
                node={{
                  id: `active-runner-${activeApp.app_id}`,
                  type: 'appicon',
                  props: {
                    app_id: activeApp.app_id,
                    display_name: getAppTitle(activeApp),
                  },
                }}
              />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-body truncate">
                  {getAppTitle(activeApp)}
                </div>
                <div className="text-[11px] font-mono text-muted truncate">
                  {activeApp.app_id}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setActiveApp(null);
                setActiveUINode(null);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-hair bg-app px-2.5 py-1 text-xs text-muted hover:text-body"
            >
              <X className="h-3.5 w-3.5" />
              <span>{t('apps.close')}</span>
            </button>
          </div>

          <div className="min-h-[150px] p-4 bg-app rounded-xl border border-hair">
            {appLoading ? (
              <div className="flex items-center justify-center h-32 text-xs text-muted">
                {t('apps.loading_details')}
              </div>
            ) : activeUINode ? (
              <DeclarativeRenderer node={activeUINode} onAction={handleAppAction} />
            ) : (
              <div className="text-xs text-muted">
                {locale === 'ru' ? 'Нет декларативного экрана.' : 'No UI schema returned.'}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Category Pills */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar border-b border-hair">
        <button
          type="button"
          onClick={() => {
            setPage(1);
            setActiveCategory('all');
          }}
          className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors mb-1.5 ${
            activeCategory === 'all'
              ? 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold'
              : 'bg-panel border border-hair text-muted hover:text-body'
          }`}
        >
          <span>{t('apps.all_categories')}</span>
          <span className="text-[10px] font-mono opacity-80">{total}</span>
        </button>

        {categories.map((cat) => {
          const active = activeCategory === cat.category;
          return (
            <button
              key={cat.category}
              type="button"
              onClick={() => {
                setPage(1);
                setActiveCategory(cat.category);
              }}
              title={cat.description || cat.name || cat.category}
              className={`shrink-0 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors mb-1.5 ${
                active
                  ? 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold'
                  : 'bg-panel border border-hair text-muted hover:text-body'
              }`}
            >
              {cat.icon && <span aria-hidden="true">{cat.icon}</span>}
              <span>{cat.name || cat.category}</span>
              <span className="text-[10px] font-mono opacity-75">{cat.count}</span>
            </button>
          );
        })}
      </div>

      {/* Catalog Grid */}
      {loadingCatalog && catalogApps.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 rounded-xl border border-hair bg-panel/70 animate-pulse p-4"
            />
          ))}
        </div>
      ) : catalogApps.length === 0 ? (
        <UiEmpty
          title={t('apps.empty_marketplace')}
          description={
            locale === 'ru'
              ? 'Попробуйте изменить поисковый запрос или выбрать другую категорию.'
              : 'Try adjusting your search query or switching category filters.'
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {catalogApps.map((app) => {
            const title = getAppTitle(app);
            const summary = getAppSummary(app);
            const installed = installedIds.has(app.app_id) || isAppInstalled(app);
            const isFree = (app.pricing_model || 'free') === 'free';
            const devName = app.developer_name || app.developer_nickname || '';

            return (
              <div
                key={app.app_id}
                className="group relative flex flex-col justify-between rounded-xl border border-hair bg-panel p-4 transition-all hover:border-[var(--imp-color-primary)]/45"
              >
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => void handleOpenDetails(app)}
                      className="flex items-start gap-2.5 min-w-0 text-left focus:outline-none"
                    >
                      <DAppIcon
                        node={{
                          id: `mp-icon-${app.app_id}`,
                          type: 'appicon',
                          props: {
                            app_id: app.app_id,
                            display_name: title,
                          },
                        }}
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-body truncate group-hover:text-primary transition-colors">
                          {title}
                        </div>
                        <div className="text-[11px] font-mono text-muted truncate mt-0.5">
                          {devName ? `${devName} · ${app.app_id}` : app.app_id}
                        </div>
                      </div>
                    </button>

                    {installed ? (
                      <UiBadge label={t('apps.installed_badge')} variant="primary" />
                    ) : (
                      <UiBadge
                        label={isFree ? t('apps.free') : app.pricing_model}
                        variant={isFree ? 'success' : 'info'}
                      />
                    )}
                  </div>

                  <p className="text-xs text-muted line-clamp-2 leading-relaxed min-h-[2.25rem]">
                    {summary || (locale === 'ru' ? 'Описание отсутствует' : 'No description provided')}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-subtle">
                    <span className="inline-flex items-center gap-1 rounded bg-app px-2 py-0.5 border border-hair text-muted">
                      {app.category_icon && <span aria-hidden="true">{app.category_icon}</span>}
                      <span>{app.category_name || app.category || 'tool'}</span>
                    </span>
                    <span className="inline-flex items-center gap-1 font-mono">
                      <Download className="h-3 w-3" />
                      {formatInstalls(app.install_count)}
                    </span>
                    {app.avg_rating > 0 && (
                      <span className="inline-flex items-center gap-0.5 font-mono text-body">
                        <Star className="h-3 w-3 text-amber-400 fill-amber-400" />
                        {app.avg_rating.toFixed(1)}
                      </span>
                    )}
                    {typeof app.tool_count === 'number' && app.tool_count > 0 && (
                      <span className="inline-flex items-center gap-1 font-mono">
                        <Wrench className="h-3 w-3" />
                        {app.tool_count}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-hair pt-3">
                  <button
                    type="button"
                    onClick={() => void handleOpenDetails(app)}
                    className="inline-flex items-center gap-1 rounded-md border border-hair bg-app px-2.5 py-1 text-xs font-medium text-muted hover:text-body transition-colors"
                  >
                    <Info className="h-3 w-3 text-primary" />
                    <span>{t('apps.details')}</span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    {installed && (
                      <button
                        type="button"
                        onClick={() => void handleOpenApp(app)}
                        className="inline-flex items-center gap-1 rounded-md border border-hair bg-app px-2.5 py-1 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] transition-colors"
                      >
                        <Play className="h-3 w-3 text-primary" />
                        <span>{t('apps.open')}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleInstallToggle(app)}
                      disabled={installingId === app.app_id}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
                        installed
                          ? 'border border-hair bg-app text-[var(--imp-color-danger)] hover:bg-[var(--imp-color-danger)]/10'
                          : 'bg-primary text-[var(--imp-color-text-on-primary)] font-semibold hover:opacity-90'
                      }`}
                    >
                      {installingId === app.app_id ? (
                        <RefreshCw className="h-3 w-3 animate-spin" />
                      ) : installed ? (
                        <>
                          <Trash2 className="h-3 w-3" />
                          <span>{t('apps.uninstall')}</span>
                        </>
                      ) : (
                        <>
                          <Download className="h-3 w-3" />
                          <span>{t('apps.install')}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination */}
      {pages > 1 && (
        <div className="flex items-center justify-between gap-3 border-t border-hair pt-4">
          <div className="text-xs text-muted font-mono">
            {t('apps.page_of')} {page} / {pages} · {total} {t('apps.catalog_count')}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loadingCatalog}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-hair bg-panel px-3 py-1.5 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-40 transition-colors"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>{t('apps.prev_page')}</span>
            </button>
            <button
              type="button"
              disabled={page >= pages || loadingCatalog}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-hair bg-panel px-3 py-1.5 text-xs font-medium text-body hover:border-[var(--imp-color-primary)] disabled:opacity-40 transition-colors"
            >
              <span>{t('apps.next_page')}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Details SlideOver */}
      {detailSlideOverNode && (
        <DSlideOver node={detailSlideOverNode} onAction={handleDetailSlideOverAction} />
      )}
    </div>
  );
}
