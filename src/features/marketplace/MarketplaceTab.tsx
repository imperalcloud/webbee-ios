import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, Info, Play, Trash2, X } from 'lucide-react';
import {
  DAppIcon,
  DSlideOver,
  DeclarativeRenderer,
  type UIAction,
  type UINode,
} from '@imperal/ui-kit';
import { ApiRequestError, api } from '../../lib/api';
import { invokeCommand, isTauriRuntime } from '../../lib/bridge';
import { extractDeclarativeUiNode, filterMarketplaceCatalogApps, filterMarketplaceCategories, mergeMarketplaceCatalogApps } from '@imperal/ui-kit/shell';
import { UiAlert, UiEmpty, formatIsoShort, useI18n } from '../../lib/ui-helpers';
import {
  AppCard,
  AppCardButton,
  AppCardConfirmButton,
  formatInstalls,
  humanizeCategory,
  pricingLabel,
} from '../../components/AppCard';
import {
  CatalogChips,
  CatalogGrid,
  CatalogPage,
  CatalogSelect,
  CatalogSkeleton,
  CatalogToolbar,
} from '../../components/CatalogPage';
import type { ExtensionApp, MarketplaceCategoryCount, MarketplaceReview } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button } from '@imperal/ui-kit/controls';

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
  // Uninstall in the drawer asks twice: first click arms it for 5 s, second click uninstalls
  const [detailConfirmUninstall, setDetailConfirmUninstall] = useState(false);
  const detailConfirmRef = useRef(false);
  const detailConfirmTimer = useRef<number | null>(null);
  const armDetailConfirm = useCallback((armed: boolean) => {
    detailConfirmRef.current = armed;
    setDetailConfirmUninstall(armed);
    if (detailConfirmTimer.current) window.clearTimeout(detailConfirmTimer.current);
    detailConfirmTimer.current = armed
      ? window.setTimeout(() => {
          detailConfirmRef.current = false;
          setDetailConfirmUninstall(false);
        }, 5000)
      : null;
  }, []);
  useEffect(
    () => () => {
      if (detailConfirmTimer.current) window.clearTimeout(detailConfirmTimer.current);
    },
    []
  );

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
    armDetailConfirm(false);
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
          text: `${title}: ${tx('marketplaceTab.returned_no_declarative_ui_payload')}`,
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
    const priceText = pricingLabel(detailApp.pricing_model);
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
                    label: priceText,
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
                    label: detailInstalled
                      ? detailConfirmUninstall
                        ? tx('marketplaceTab.confirm_uninstall')
                        : t('apps.uninstall')
                      : t('apps.install'),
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
        key: tx('marketplaceTab.updated'),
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
    detailConfirmUninstall,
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
        armDetailConfirm(false);
        setDetailApp(null);
        return;
      }
      if (action.function === 'toggle_install') {
        const installedNow = installedIds.has(detailApp.app_id) || isAppInstalled(detailApp);
        if (installedNow && !detailConfirmRef.current) {
          armDetailConfirm(true);
          return;
        }
        armDetailConfirm(false);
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
    [detailApp, installedIds, armDetailConfirm]
  );

  return (
    <CatalogPage
      testId="apps-marketplace"
      toolbar={
        <CatalogToolbar
          search={searchInput}
          onSearch={setSearchInput}
          placeholder={t('apps.search')}
          clearLabel={t('apps.close')}
          filters={
            <CatalogSelect<MarketplaceSort>
              label={t('apps.sort_label')}
              value={sort}
              onChange={(next) => {
                setPage(1);
                setSort(next);
              }}
              options={[
                { value: 'installs', label: t('apps.sort_installs') },
                { value: 'actions', label: t('apps.sort_actions') },
                { value: 'rating', label: t('apps.sort_rating') },
                { value: 'newest', label: t('apps.sort_newest') },
                { value: 'name', label: t('apps.sort_name') },
              ]}
            />
          }
          onRefresh={() => void loadCatalogPage()}
          refreshing={loadingCatalog}
          refreshLabel={t('apps.refresh')}
        />
      }
      chips={
        <CatalogChips
          active={activeCategory}
          onChange={(id) => {
            setPage(1);
            setActiveCategory(id);
          }}
          items={[
            { id: 'all', label: t('apps.all_categories'), count: activeCategory === 'all' ? total : undefined },
            ...categories.map((cat) => ({
              id: cat.category,
              label: cat.name || humanizeCategory(cat.category),
              count: cat.count,
              icon: cat.icon,
              title: cat.description || cat.name || cat.category,
            })),
          ]}
        />
      }
    >
      {statusMessage && (
        <UiAlert
          variant={statusMessage.isError ? 'error' : 'info'}
          message={statusMessage.text}
          dismissible
        />
      )}

      {/* Active Declarative Extension Runner */}
      {activeApp && (
        <div className="surface-overlay border p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-3 border-b divide-hairline pb-3">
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
                <div className="text-xs text-muted truncate">{activeApp.app_id}</div>
              </div>
            </div>
            <Button
              onClick={() => {
                setActiveApp(null);
                setActiveUINode(null);
              }}
              size="xs"
            >
              <X className="h-3.5 w-3.5" />
              <span>{t('apps.close')}</span>
            </Button>
          </div>

          <div className="min-h-[150px] p-4 surface border">
            {appLoading ? (
              <div className="flex items-center justify-center h-32 text-xs text-muted">
                {t('apps.loading_details')}
              </div>
            ) : activeUINode ? (
              <DeclarativeRenderer node={activeUINode} onAction={handleAppAction} />
            ) : (
              <div className="text-xs text-muted">
                {tx('marketplaceTab.no_ui_schema_returned')}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Catalog Grid */}
      {loadingCatalog && catalogApps.length === 0 ? (
        <CatalogSkeleton />
      ) : catalogApps.length === 0 ? (
        <UiEmpty
          title={t('apps.empty_marketplace')}
          description={
            tx('marketplaceTab.try_adjusting_your_search_query')
          }
        />
      ) : (
        <CatalogGrid>
          {catalogApps.map((app) => {
            const title = getAppTitle(app);
            const installed = installedIds.has(app.app_id) || isAppInstalled(app);
            const isFree = (app.pricing_model || 'free') === 'free';
            const devName = app.developer_name || app.developer_nickname || '';
            const busy = installingId === app.app_id;

            return (
              <AppCard
                key={app.app_id}
                icon={
                  <DAppIcon
                    node={{
                      id: `mp-icon-${app.app_id}`,
                      type: 'appicon',
                      props: { app_id: app.app_id, display_name: title },
                    }}
                  />
                }
                title={title}
                subtitle={devName ? `${devName} · ${app.app_id}` : app.app_id}
                onHeaderClick={() => void handleOpenDetails(app)}
                status={
                  installed
                    ? { label: t('apps.installed_badge'), tone: 'primary' }
                    : { label: pricingLabel(app.pricing_model), tone: isFree ? 'success' : 'info' }
                }
                description={getAppSummary(app)}
                descriptionFallback={tx('marketplaceTab.no_description_provided')}
                meta={{
                  category: {
                    label: app.category_name || humanizeCategory(app.category || 'tool'),
                    icon: app.category_icon,
                  },
                  installs: formatInstalls(app.install_count),
                  installsTitle: t('apps.installs_count'),
                  rating: app.avg_rating,
                  ratingTitle: app.review_count ? `${app.review_count} ${t('apps.reviews')}` : undefined,
                  tools: typeof app.tool_count === 'number' ? app.tool_count : undefined,
                  toolsTitle: t('apps.tools'),
                }}
                secondary={
                  <AppCardButton
                    label={t('apps.details')}
                    icon={<Info className="h-3 w-3 text-primary" />}
                    onClick={() => void handleOpenDetails(app)}
                  />
                }
                primary={
                  installed ? (
                    <>
                      <AppCardConfirmButton
                        label={t('apps.uninstall')}
                        confirmLabel={tx('marketplaceTab.confirm_uninstall')}
                        icon={<Trash2 className="h-3 w-3" />}
                        onConfirm={() => void handleInstallToggle(app)}
                        busy={busy}
                      />
                      <AppCardButton
                        variant="primary"
                        label={t('apps.open')}
                        icon={<Play className="h-3 w-3" />}
                        onClick={() => void handleOpenApp(app)}
                      />
                    </>
                  ) : (
                    <AppCardButton
                      variant="primary"
                      label={t('apps.install')}
                      icon={<Download className="h-3 w-3" />}
                      onClick={() => void handleInstallToggle(app)}
                      busy={busy}
                    />
                  )
                }
              />
            );
          })}
        </CatalogGrid>
      )}

      {/* Pagination */}
      {pages > 1 && (
        <div className="flex items-center justify-between gap-3 border-t divide-hairline pt-4">
          <div className="text-xs text-muted tabular-nums">
            {t('apps.page_of')} {page} / {pages} · {total} {t('apps.catalog_count')}
          </div>
          <div className="flex items-center gap-2">
            <Button
              disabled={page <= 1 || loadingCatalog}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              size="xs"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>{t('apps.prev_page')}</span>
            </Button>
            <Button
              disabled={page >= pages || loadingCatalog}
              onClick={() => setPage((p) => Math.min(pages, p + 1))}
              size="xs"
            >
              <span>{t('apps.next_page')}</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      {/* Details SlideOver */}
      {detailSlideOverNode && (
        <DSlideOver node={detailSlideOverNode} onAction={handleDetailSlideOverAction} />
      )}
    </CatalogPage>
  );
}
