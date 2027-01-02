import { applyBrowserAuthHeader, gatewayFetch } from '../bridge';
import { getClientSurface } from '../../features/mobile/platform';
import { buildDeviceIdentityHeaders } from '../deviceIdentity';
import {
  filterMarketplaceCatalogApps,
  filterMarketplaceCategories,
} from '@imperal/ui-kit/shell';
import type {
  ExtensionApp,
  MarketplaceCategoryCount,
  MarketplaceListResponse,
  MarketplaceReview,
  UserAccount,
} from '../../types';
import type {
  ApiTransport,
  ExtensionViewSpecFetchResult,
  ExtensionViewSpecResponse,
} from './types';

function sanitizeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function normalizeMarketplaceApp(raw: Record<string, unknown>): ExtensionApp {
  const appId = String(raw.app_id || raw.id || '').trim();
  const displayName = String(raw.display_name || raw.title || raw.name || appId);
  const shortDesc = String(raw.short_description || raw.description || '');
  const longDesc = typeof raw.long_description === 'string' ? raw.long_description : undefined;
  const isInstalled =
    typeof raw.is_installed === 'boolean'
      ? raw.is_installed
      : typeof raw.installed === 'boolean'
        ? raw.installed
        : undefined;
  const devName = String(raw.developer_name || raw.developer_nickname || raw.author || '');
  const tools = Array.isArray(raw.tools)
    ? raw.tools
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          name: String(item.name || '').trim(),
          description: typeof item.description === 'string' ? item.description : undefined,
          price: typeof item.price === 'number' && Number.isFinite(item.price) ? item.price : undefined,
        }))
        .filter((item) => item.name.length > 0)
    : undefined;
  return {
    ...(raw as Partial<ExtensionApp>),
    id: typeof raw.id === 'string' ? raw.id : appId,
    app_id: appId,
    display_name: displayName,
    title: typeof raw.title === 'string' ? raw.title : displayName,
    name: typeof raw.name === 'string' ? raw.name : displayName,
    short_description: shortDesc,
    description: typeof raw.description === 'string' ? raw.description : shortDesc,
    long_description: longDesc,
    category: String(raw.category || ''),
    category_id: typeof raw.category_id === 'string' ? raw.category_id : undefined,
    category_name: typeof raw.category_name === 'string' ? raw.category_name : undefined,
    category_icon: typeof raw.category_icon === 'string' ? raw.category_icon : undefined,
    category_group: typeof raw.category_group === 'string' ? raw.category_group : undefined,
    website_url: sanitizeHttpUrl(raw.website_url),
    support_url: sanitizeHttpUrl(raw.support_url),
    git_url: sanitizeHttpUrl(raw.git_url),
    pricing_model: String(raw.pricing_model || 'free'),
    install_count: Number(raw.install_count ?? 0) || 0,
    total_actions: Number(raw.total_actions ?? 0) || 0,
    avg_rating: Number(raw.avg_rating ?? 0) || 0,
    review_count: Number(raw.review_count ?? 0) || 0,
    featured: Boolean(raw.featured),
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
    developer_id: String(raw.developer_id || ''),
    developer_name: devName,
    developer_nickname: typeof raw.developer_nickname === 'string' ? raw.developer_nickname : undefined,
    tools,
    tool_count: typeof raw.tool_count === 'number' ? raw.tool_count : tools?.length,
    version: typeof raw.version === 'string' ? raw.version : undefined,
    changelog: typeof raw.changelog === 'string' ? raw.changelog : undefined,
    is_installed: isInstalled,
    installed: isInstalled,
    is_system: typeof raw.is_system === 'boolean' ? raw.is_system : undefined,
    system: typeof raw.system === 'boolean' ? raw.system : undefined,
    hidden: typeof raw.hidden === 'boolean' ? raw.hidden : undefined,
    is_hidden: typeof raw.is_hidden === 'boolean' ? raw.is_hidden : undefined,
    internal: typeof raw.internal === 'boolean' ? raw.internal : undefined,
    is_internal: typeof raw.is_internal === 'boolean' ? raw.is_internal : undefined,
    is_public: typeof raw.is_public === 'boolean' ? raw.is_public : undefined,
    listed: typeof raw.listed === 'boolean' ? raw.listed : undefined,
    published: typeof raw.published === 'boolean' ? raw.published : undefined,
    visibility: typeof raw.visibility === 'string' ? raw.visibility : undefined,
    status: typeof raw.status === 'string' ? raw.status : undefined,
    created_at: String(raw.created_at || ''),
  };
}

export function createExtensionsApi(t: ApiTransport, getMe: () => Promise<UserAccount>) {
  const resolveUserId = async (userId?: string): Promise<string> => {
    let resolved = userId?.trim() || t.extractUserIdFromToken() || '';
    if (!resolved) {
      try {
        const me = await getMe();
        resolved = String(me.user_id || me.imperal_id || me.id || '').trim();
      } catch {
        // leave empty if unauthenticated
      }
    }
    return resolved;
  };

  const api = {
    getMarketplaceAppIconUrl(appId: string): string {
      const cleanId = appId.trim();
      if (!cleanId) return '';
      return `${t.getBaseUrl()}/v1/marketplace/apps/${encodeURIComponent(cleanId)}/icon`;
    },

    async getMarketplaceAppsPage(
      params: {
        search?: string;
        category?: string;
        sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
        page?: number;
        per_page?: number;
      } = {}
    ): Promise<MarketplaceListResponse> {
      const qs = new URLSearchParams();
      qs.set('sort', params.sort || 'installs');
      qs.set('page', String(Math.max(1, params.page ?? 1)));
      qs.set('per_page', String(Math.min(500, Math.max(1, params.per_page ?? 50))));
      if (params.category && params.category !== 'all') {
        qs.set('category', params.category);
      }
      if (params.search && params.search.trim()) {
        qs.set('search', params.search.trim());
      }

      const data = await t.request<
        | ExtensionApp[]
        | {
            apps?: Array<Record<string, unknown>>;
            extensions?: Array<Record<string, unknown>>;
            total?: number;
            page?: number;
            per_page?: number;
            pages?: number;
          }
      >(`/v1/marketplace/apps?${qs.toString()}`);

      const rawList = Array.isArray(data)
        ? (data as unknown as Array<Record<string, unknown>>)
        : (data.apps ?? data.extensions ?? []);
      const apps = filterMarketplaceCatalogApps(
        rawList.map((item) => normalizeMarketplaceApp(item))
      );

      const total = Array.isArray(data) ? apps.length : Number(data.total ?? apps.length) || apps.length;
      const page = Array.isArray(data) ? 1 : Number(data.page ?? (params.page ?? 1)) || 1;
      const perPage = Array.isArray(data)
        ? apps.length || 50
        : Number(data.per_page ?? (params.per_page ?? 50)) || 50;
      const pages = Array.isArray(data) ? 1 : Math.max(1, Number(data.pages ?? 1) || 1);

      return { apps, total, page, per_page: perPage, pages };
    },

    async getMarketplaceApps(options?: {
      sort?: 'installs' | 'actions' | 'rating' | 'newest' | 'name';
      onFirstPage?: (apps: ExtensionApp[], meta: { total: number; pages: number }) => void;
    }): Promise<ExtensionApp[]> {
      const sort = options?.sort || 'installs';
      const first = await api.getMarketplaceAppsPage({ sort, page: 1, per_page: 50 });
      const seen = new Map<string, ExtensionApp>();
      for (const app of first.apps as ExtensionApp[]) {
        seen.set(app.app_id, app);
      }
      const firstMerged = Array.from(seen.values());
      options?.onFirstPage?.(firstMerged, { total: first.total, pages: first.pages });

      const maxPages = Math.min(first.pages, 20);
      for (let page = 2; page <= maxPages; page++) {
        const next = await api.getMarketplaceAppsPage({ sort, page, per_page: 50 });
        for (const app of next.apps as ExtensionApp[]) {
          if (!seen.has(app.app_id)) {
            seen.set(app.app_id, app);
          }
        }
        if (next.apps.length === 0) break;
      }

      return Array.from(seen.values());
    },

    async getMarketplaceCategories(
      lang = 'en',
      includeAll = true
    ): Promise<MarketplaceCategoryCount[]> {
      const qs = new URLSearchParams();
      if (lang) qs.set('lang', lang);
      if (includeAll) qs.set('all', 'true');
      const data = await t.request<
        MarketplaceCategoryCount[] | { categories?: MarketplaceCategoryCount[] }
      >(`/v1/marketplace/categories?${qs.toString()}`);
      const list = Array.isArray(data)
        ? data
        : Array.isArray(data.categories)
          ? data.categories
          : [];
      return filterMarketplaceCategories(list);
    },

    async getMarketplaceAppDetail(appId: string): Promise<ExtensionApp> {
      const data = await t.request<Record<string, unknown>>(
        `/v1/marketplace/apps/${encodeURIComponent(appId.trim())}`
      );
      return normalizeMarketplaceApp(data);
    },

    async getMarketplaceAppReviews(appId: string, limit = 20): Promise<MarketplaceReview[]> {
      const perPage = Math.min(50, Math.max(1, Math.trunc(limit)));
      const data = await t.request<
        MarketplaceReview[] | { reviews?: MarketplaceReview[]; items?: MarketplaceReview[] }
      >(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/reviews?per_page=${perPage}`);
      if (Array.isArray(data)) return data;
      return data.reviews ?? data.items ?? [];
    },

    async installExtension(appId: string): Promise<unknown> {
      return t.request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
        method: 'POST',
      });
    },

    async uninstallExtension(appId: string): Promise<unknown> {
      return t.request(`/v1/marketplace/apps/${encodeURIComponent(appId.trim())}/install`, {
        method: 'DELETE',
      });
    },

    async getInstalledExtensions(): Promise<ExtensionApp[]> {
      const data = await t.request<
        | Array<Record<string, unknown>>
        | { apps?: Array<Record<string, unknown>>; extensions?: Array<Record<string, unknown>> }
      >('/v1/me/extensions');
      const rawList = Array.isArray(data) ? data : (data.extensions ?? data.apps ?? []);
      const hiddenMetaIds = new Set(['marketplace', 'system', 'kernel', 'gateway', 'auth']);
      return rawList
        .map((item) => normalizeMarketplaceApp(item))
        .filter((app) => {
          if (!app.app_id) return false;
          const id = app.app_id.toLowerCase();
          if (hiddenMetaIds.has(id)) return false;
          if (app.hidden === true || app.is_hidden === true) return false;
          const rawRec = app as unknown as Record<string, unknown>;
          const isOwner = rawRec.is_owner === true;
          const isSystem =
            app.is_system === true ||
            app.system === true ||
            (app.category || '').trim().toLowerCase() === 'system';
          if (app.is_installed === false && !isOwner && !isSystem) return false;
          return true;
        });
    },

    async getExtensionViewSpec(
      appId: string,
      opts?: {
        slot?: string;
        ifNoneMatch?: string;
        signal?: AbortSignal;
        silent?: boolean;
      }
    ): Promise<ExtensionViewSpecFetchResult> {
      const cleanId = appId.trim();
      const qs = new URLSearchParams();
      if (opts?.slot && opts.slot.trim()) {
        qs.set('slot', opts.slot.trim());
      }
      const querySuffix = qs.toString() ? `?${qs.toString()}` : '';
      const url = `${t.getBaseUrl()}/v1/extensions/${encodeURIComponent(cleanId)}/view-spec${querySuffix}`;
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'X-Imperal-Surface': getClientSurface(),
        ...buildDeviceIdentityHeaders(),
      };
      if (opts?.ifNoneMatch && opts.ifNoneMatch.trim()) {
        headers['If-None-Match'] = opts.ifNoneMatch.trim();
      }
      applyBrowserAuthHeader(headers, t.getToken());

      let response = await gatewayFetch(url, {
        method: 'GET',
        headers,
        signal: opts?.signal,
      });

      if (response.status === 401) {
        const fresh = await t.refreshTokenOnUnauthorized();
        if (fresh) {
          applyBrowserAuthHeader(headers, fresh, { overwrite: true });
          response = await gatewayFetch(url, {
            method: 'GET',
            headers,
            signal: opts?.signal,
          });
        }
      }

      const headerEtag = response.headers.get('etag')?.trim() || '';
      if (response.status === 304) {
        return {
          not_modified: true,
          app_id: cleanId,
          etag: headerEtag || opts?.ifNoneMatch?.trim() || '',
          response: null,
        };
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} fetching view-spec for ${cleanId}`);
      }

      const raw = (await response.json()) as Partial<ExtensionViewSpecResponse>;
      const etag = (typeof raw.etag === 'string' && raw.etag.trim()) || headerEtag;
      const normalized: ExtensionViewSpecResponse = {
        app_id: typeof raw.app_id === 'string' && raw.app_id.trim() ? raw.app_id.trim() : cleanId,
        etag,
        has_view_spec: Boolean(raw.has_view_spec),
        ui_mode:
          raw.ui_mode === 'view_spec' || raw.ui_mode === 'legacy_panel' || raw.ui_mode === 'none'
            ? raw.ui_mode
            : raw.has_view_spec
              ? 'view_spec'
              : 'none',
        slots: Array.isArray(raw.slots) ? raw.slots.map(String) : [],
        version: typeof raw.version === 'string' ? raw.version : raw.version === null ? null : undefined,
        view_spec:
          raw.view_spec && typeof raw.view_spec === 'object'
            ? (raw.view_spec as Record<string, unknown>)
            : null,
        views:
          raw.views && typeof raw.views === 'object' && !Array.isArray(raw.views)
            ? (raw.views as Record<string, Record<string, unknown>>)
            : {},
      };
      return {
        not_modified: false,
        app_id: normalized.app_id,
        etag,
        response: normalized,
      };
    },

    async callExtension(
      appId: string,
      fnOrAction: string,
      params: Record<string, unknown> = {},
      userId?: string,
      opts?: { signal?: AbortSignal; silent?: boolean }
    ): Promise<unknown> {
      const resolvedUserId = await resolveUserId(userId);
      const payload: Record<string, unknown> = {
        function: fnOrAction,
        action: fnOrAction,
        params,
      };
      if (resolvedUserId) {
        payload.user_id = resolvedUserId;
      }
      return t.request(`/v1/extensions/${encodeURIComponent(appId)}/call`, {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: opts?.signal,
        silent: opts?.silent,
      });
    },

    async callExtensionBatch(
      appId: string,
      calls: Array<{ function: string; params?: Record<string, unknown> }>,
      userId?: string,
      opts?: { signal?: AbortSignal; silent?: boolean }
    ): Promise<unknown> {
      const resolvedUserId = await resolveUserId(userId);
      const payload: Record<string, unknown> = {
        calls: calls.map((c) => ({
          function: c.function,
          params: c.params ?? {},
        })),
      };
      if (resolvedUserId) {
        payload.user_id = resolvedUserId;
      }
      return t.request(`/v1/extensions/${encodeURIComponent(appId)}/batch`, {
        method: 'POST',
        body: JSON.stringify(payload),
        signal: opts?.signal,
        silent: opts?.silent,
      });
    },

    async callExtensionBatchStream(
      appId: string,
      calls: Array<{ function: string; params?: Record<string, unknown> }>,
      onFrame: (frame: {
        index?: number;
        function?: string;
        result?: Record<string, unknown>;
      }) => void,
      userId?: string,
      opts?: { signal?: AbortSignal; silent?: boolean }
    ): Promise<number> {
      const resolvedUserId = await resolveUserId(userId);
      const payload: Record<string, unknown> = {
        calls: calls.map((c) => ({
          function: c.function,
          params: c.params ?? {},
        })),
      };
      if (resolvedUserId) {
        payload.user_id = resolvedUserId;
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/x-ndjson, application/json',
        'X-Imperal-Surface': getClientSurface(),
      };
      applyBrowserAuthHeader(headers, t.getToken());

      const url = `${t.getBaseUrl()}/v1/extensions/${encodeURIComponent(appId)}/batch/stream`;
      let response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: opts?.signal,
      });

      if (response.status === 401) {
        const fresh = await t.refreshTokenOnUnauthorized();
        if (fresh) {
          applyBrowserAuthHeader(headers, fresh, { overwrite: true });
          response = await fetch(url, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            signal: opts?.signal,
          });
        }
      }

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} streaming extension batch for ${appId}`);
      }

      const emitLine = (rawLine: string, countRef: { count: number }) => {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith(':')) return;
        const jsonText = trimmed.startsWith('data:') ? trimmed.slice(5).trim() : trimmed;
        if (!jsonText || jsonText === '[DONE]') return;
        try {
          const parsed = JSON.parse(jsonText) as {
            index?: number;
            function?: string;
            result?: Record<string, unknown>;
          };
          if (parsed && typeof parsed === 'object') {
            countRef.count += 1;
            onFrame(parsed);
          }
        } catch {
          // ignore malformed NDJSON keepalive fragments
        }
      };

      const countRef = { count: 0 };
      if (!response.body) {
        const fullText = await response.text();
        for (const line of fullText.split('\n')) {
          emitLine(line, countRef);
        }
        return countRef.count;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          if (opts?.signal?.aborted) break;
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf('\n');
          while (nl !== -1) {
            const line = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 1);
            emitLine(line, countRef);
            nl = buffer.indexOf('\n');
          }
        }
        if (buffer.trim()) {
          emitLine(buffer, countRef);
        }
      } finally {
        reader.releaseLock();
      }
      return countRef.count;
    },

    async toggleExtensionEnabled(appId: string, enabled: boolean): Promise<{ ok: boolean }> {
      if (enabled) {
        await t.request(`/v1/me/extensions/disable/${encodeURIComponent(appId)}`, {
          method: 'DELETE',
        });
      } else {
        await t.request('/v1/me/extensions/disable', {
          method: 'POST',
          body: JSON.stringify({ app_id: appId }),
        });
      }
      return { ok: true };
    },
  };

  return api;
}
