import type { UINode } from '@imperal/ui-kit';
import type {
  ExtensionApp,
  InstalledExtensionItem,
  MarketplaceCategoryCount,
} from '../types';

/**
 * System / internal meta-app IDs that must never be displayed as installable
 * entries in the public Marketplace catalog.
 */
const SYSTEM_ONLY_MARKETPLACE_IDS = new Set([
  'marketplace',
  'system',
  'admin',
  'kernel',
  'gateway',
  'auth',
  'imperal-system',
  'imperal-core',
]);

/**
 * Meta-app IDs that are part of the platform shell itself and should not
 * clutter the user's Installed Extensions list.
 */
const HIDDEN_INSTALLED_META_IDS = new Set([
  'marketplace',
  'system',
  'kernel',
  'gateway',
  'auth',
]);

const HIDDEN_VISIBILITY_VALUES = new Set([
  'hidden',
  'private',
  'internal',
  'system',
  'unlisted',
  'admin',
  'staff',
]);

const HIDDEN_STATUS_VALUES = new Set([
  'hidden',
  'draft',
  'archived',
  'disabled',
  'deleted',
  'rejected',
  'unpublished',
  'removed',
]);

const HIDDEN_CATEGORY_VALUES = new Set([
  'system',
  'internal',
  'hidden',
  'private',
  'admin-internal',
]);

const HIDDEN_TAG_VALUES = new Set([
  'system',
  'system-only',
  'hidden',
  'internal',
  'unlisted',
  'private',
]);

type AppLike = {
  app_id?: string | null;
  id?: string | null;
};

function normStr(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function readBool(obj: Record<string, unknown>, key: string): boolean | undefined {
  const v = obj[key];
  return typeof v === 'boolean' ? v : undefined;
}

/**
 * Returns true if an app record represents a system, internal, hidden, private,
 * unlisted or non-published app that must NOT appear in the Marketplace catalog.
 */
export function isSystemOrHiddenMarketplaceApp(app: AppLike | null | undefined): boolean {
  if (!app || typeof app !== 'object') return true;
  const raw = app as Record<string, unknown>;
  const appId = normStr(app.app_id || raw.id);
  if (!appId) return true;

  if (SYSTEM_ONLY_MARKETPLACE_IDS.has(appId)) return true;

  if (
    readBool(raw, 'is_system') === true ||
    readBool(raw, 'system') === true ||
    readBool(raw, 'is_hidden') === true ||
    readBool(raw, 'hidden') === true ||
    readBool(raw, 'is_internal') === true ||
    readBool(raw, 'internal') === true ||
    readBool(raw, 'is_private') === true ||
    readBool(raw, 'private') === true ||
    readBool(raw, 'is_public') === false ||
    readBool(raw, 'listed') === false ||
    readBool(raw, 'is_listed') === false ||
    readBool(raw, 'published') === false ||
    readBool(raw, 'is_published') === false ||
    readBool(raw, 'marketplace_visible') === false
  ) {
    return true;
  }

  const visibility = normStr(raw.visibility);
  if (visibility && HIDDEN_VISIBILITY_VALUES.has(visibility)) return true;

  const status = normStr(raw.status);
  if (status && HIDDEN_STATUS_VALUES.has(status)) return true;

  const category = normStr(raw.category);
  const categoryGroup = normStr(raw.category_group);
  if (
    (category && HIDDEN_CATEGORY_VALUES.has(category)) ||
    (categoryGroup && HIDDEN_CATEGORY_VALUES.has(categoryGroup))
  ) {
    return true;
  }

  if (Array.isArray(raw.tags)) {
    for (const tag of raw.tags) {
      if (HIDDEN_TAG_VALUES.has(normStr(tag))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Filters a Marketplace catalog page/list to exclude system and hidden apps,
 * preserving order and deduplicating by `app_id`.
 */
export function filterMarketplaceCatalogApps<T extends AppLike>(apps: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const app of apps) {
    if (isSystemOrHiddenMarketplaceApp(app)) continue;
    const id = normStr(app.app_id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(app);
  }
  return out;
}

export function isHiddenMarketplaceCategory(cat: MarketplaceCategoryCount | null | undefined): boolean {
  if (!cat || typeof cat !== 'object') return true;
  const slug = normStr(cat.category);
  const group = normStr(cat.group);
  if (!slug) return true;
  return HIDDEN_CATEGORY_VALUES.has(slug) || (Boolean(group) && HIDDEN_CATEGORY_VALUES.has(group));
}

export function filterMarketplaceCategories(
  categories: MarketplaceCategoryCount[]
): MarketplaceCategoryCount[] {
  return categories.filter((cat) => !isHiddenMarketplaceCategory(cat));
}

/**
 * Reconciles raw `/v1/me/extensions` items with the Marketplace catalog so the
 * Installed tab displays only actually installed / user-owned extensions
 * (typically ~30+ apps) rather than the full 300+ platform registry.
 *
 * Works cleanly both BEFORE and AFTER gateway-side `/v1/me/extensions` filtering:
 * - Drops platform meta-apps (`marketplace`, etc.) and explicitly hidden items.
 * - Drops any item explicitly marked `is_installed: false` / `installed: false`.
 * - When an item also exists in `marketplaceCatalog` with `is_installed === false`
 *   and the user is not its owner (`is_owner !== true`) and `/v1/me/extensions`
 *   did not explicitly mark it `installed: true`, it is excluded as an
 *   uninstalled catalog entry.
 * - Enriches matched installed items with richer catalog metadata (category,
 *   icon, display_name, description) when missing from `/v1/me/extensions`.
 */
export function reconcileInstalledExtensions(
  rawExtensions: InstalledExtensionItem[],
  marketplaceCatalog: ExtensionApp[] = []
): InstalledExtensionItem[] {
  const marketplaceById = new Map<string, ExtensionApp>();
  for (const app of marketplaceCatalog) {
    const id = normStr(app.app_id);
    if (id) marketplaceById.set(id, app);
  }

  const seen = new Set<string>();
  const result: InstalledExtensionItem[] = [];

  for (const ext of rawExtensions) {
    const raw = ext as unknown as Record<string, unknown>;
    const appId = (ext.app_id || '').trim();
    const key = appId.toLowerCase();
    if (!key || seen.has(key)) continue;
    if (HIDDEN_INSTALLED_META_IDS.has(key)) continue;

    if (readBool(raw, 'hidden') === true || readBool(raw, 'is_hidden') === true) {
      continue;
    }

    const isSystem =
      readBool(raw, 'is_system') === true ||
      readBool(raw, 'system') === true ||
      normStr(ext.category) === 'system';

    const explicitInstalled =
      readBool(raw, 'is_installed') ?? readBool(raw, 'installed');
    if (explicitInstalled === false && ext.is_owner !== true && !isSystem) {
      continue;
    }

    const mp = marketplaceById.get(key);
    if (mp) {
      const mpInstalled = mp.is_installed ?? mp.installed;
      if (mpInstalled === false && ext.is_owner !== true && explicitInstalled !== true && !isSystem) {
        continue;
      }
    }

    seen.add(key);
    result.push({
      ...ext,
      app_id: appId,
      name:
        (ext.name && ext.name !== appId ? ext.name : '') ||
        mp?.display_name ||
        mp?.title ||
        mp?.name ||
        appId,
      description: ext.description || mp?.short_description || mp?.description || '',
      icon: ext.icon || mp?.icon,
      category: ext.category || mp?.category_name || mp?.category,
      is_marketplace: Boolean(mp),
      ui: ext.ui || mp?.ui,
      tools: ext.tools || mp?.tools,
    });
  }

  // Ensure apps explicitly marked `is_installed: true` in Marketplace are also
  // reflected if `/v1/me/extensions` omitted them (e.g. fresh install race).
  for (const mp of marketplaceCatalog) {
    const mpInstalled = mp.is_installed ?? mp.installed;
    if (mpInstalled !== true) continue;
    const appId = (mp.app_id || '').trim();
    const key = appId.toLowerCase();
    if (!key || seen.has(key) || HIDDEN_INSTALLED_META_IDS.has(key)) continue;
    seen.add(key);
    result.push({
      app_id: appId,
      name: mp.display_name || mp.title || mp.name || appId,
      description: mp.short_description || mp.description || '',
      icon: mp.icon,
      category: mp.category_name || mp.category,
      enabled: mp.enabled !== false,
      is_installed: true,
      is_marketplace: true,
      ui: mp.ui,
      tools: mp.tools,
    });
  }

  return result;
}

/**
 * Merges a newly fetched page of Marketplace apps into an existing cached
 * catalog array without shrinking the cache to a single page.
 */
export function mergeMarketplaceCatalogApps(
  existing: ExtensionApp[],
  incoming: ExtensionApp[]
): ExtensionApp[] {
  const byId = new Map<string, ExtensionApp>();
  for (const app of filterMarketplaceCatalogApps(existing)) {
    byId.set(app.app_id.toLowerCase(), app);
  }
  for (const app of filterMarketplaceCatalogApps(incoming)) {
    const key = app.app_id.toLowerCase();
    const prev = byId.get(key);
    byId.set(key, prev ? { ...prev, ...app } : app);
  }
  return Array.from(byId.values());
}

/**
 * Extracts a declarative UI root node from an extension call response
 * supporting top-level `ui`, nested `data.ui`, and `result.ui`.
 */
export function extractDeclarativeUiNode(
  res: Record<string, unknown> | null | undefined
): UINode | null {
  if (!res || typeof res !== 'object') return null;
  if (res.ui && typeof res.ui === 'object') return res.ui as UINode;
  if (res.data && typeof res.data === 'object') {
    const dataObj = res.data as Record<string, unknown>;
    if (dataObj.ui && typeof dataObj.ui === 'object') return dataObj.ui as UINode;
  }
  if (res.result && typeof res.result === 'object') {
    const resultObj = res.result as Record<string, unknown>;
    if (resultObj.ui && typeof resultObj.ui === 'object') return resultObj.ui as UINode;
  }
  return null;
}
