import { describe, expect, it } from 'vitest';
import {
  extractDeclarativeUiNode,
  filterMarketplaceCatalogApps,
  filterMarketplaceCategories,
  isHiddenMarketplaceCategory,
  isSystemOrHiddenMarketplaceApp,
  mergeMarketplaceCatalogApps,
  reconcileInstalledExtensions,
} from '../marketplaceFilters';
import type { ExtensionApp, InstalledExtensionItem, MarketplaceCategoryCount } from '../../types';

function makeApp(overrides: Partial<ExtensionApp>): ExtensionApp {
  return {
    app_id: 'notes',
    display_name: 'Notes',
    short_description: 'Quick notes',
    category: 'productivity',
    pricing_model: 'free',
    install_count: 10,
    total_actions: 100,
    avg_rating: 4.8,
    review_count: 3,
    featured: false,
    tags: [],
    developer_id: 'dev_1',
    developer_name: 'Imperal',
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('marketplaceFilters', () => {
  it('hides system, hidden, private, draft, and unlisted apps from the Marketplace catalog', () => {
    const apps: ExtensionApp[] = [
      makeApp({ app_id: 'notes', display_name: 'Notes', category: 'productivity' }),
      makeApp({ app_id: 'marketplace', display_name: 'Marketplace' }),
      makeApp({ app_id: 'admin', display_name: 'Admin' }),
      makeApp({ app_id: 'sys-helper', is_system: true }),
      makeApp({ app_id: 'secret-app', hidden: true }),
      makeApp({ app_id: 'private-app', visibility: 'private' }),
      makeApp({ app_id: 'draft-app', status: 'draft' }),
      makeApp({ app_id: 'unlisted-app', listed: false }),
      makeApp({ app_id: 'internal-cat', category: 'system' }),
      makeApp({ app_id: 'tagged-hidden', tags: ['internal'] }),
      makeApp({ app_id: 'mail', display_name: 'Mail Client', category: 'productivity' }),
    ];

    expect(isSystemOrHiddenMarketplaceApp(apps[0])).toBe(false);
    expect(isSystemOrHiddenMarketplaceApp(apps[1])).toBe(true);

    const visible = filterMarketplaceCatalogApps(apps);
    expect(visible.map((a) => a.app_id)).toEqual(['notes', 'mail']);
  });

  it('filters out system/internal marketplace categories', () => {
    const categories: MarketplaceCategoryCount[] = [
      { category: 'productivity', name: 'Productivity', count: 14 },
      { category: 'system', name: 'System', count: 5 },
      { category: 'internal', name: 'Internal', count: 2 },
      { category: 'development', name: 'Development', count: 10 },
    ];

    expect(isHiddenMarketplaceCategory(categories[1])).toBe(true);
    expect(filterMarketplaceCategories(categories).map((c) => c.category)).toEqual([
      'productivity',
      'development',
    ]);
  });

  it('reconciles installed extensions: keeps installed, owned, and system apps while excluding uninstalled marketplace entries and meta apps', () => {
    const rawExtensions: InstalledExtensionItem[] = [
      { app_id: 'marketplace', name: 'Marketplace', description: '', enabled: true },
      { app_id: 'notes', name: 'Notes', description: 'Quick notes', enabled: true, installed: true },
      { app_id: 'custom-dev-app', name: 'Custom App', description: '', enabled: true, installed: false, is_owner: true },
      { app_id: 'billing', name: 'Billing', description: '', enabled: true, installed: false, is_system: true },
      { app_id: 'blender-connector', name: 'Blender', description: '', enabled: true, installed: false },
      { app_id: 'ghost-connector', name: 'Ghost', description: '', enabled: true },
      { app_id: 'hidden-ext', name: 'Hidden', description: '', enabled: true, hidden: true },
    ];

    const catalog: ExtensionApp[] = [
      makeApp({ app_id: 'notes', display_name: 'Notes App', is_installed: true }),
      makeApp({ app_id: 'ghost-connector', display_name: 'Ghost', is_installed: false }),
      makeApp({ app_id: 'tasks', display_name: 'Vikunja Tasks', is_installed: true }),
    ];

    const reconciled = reconcileInstalledExtensions(rawExtensions, catalog);
    expect(reconciled.map((x) => x.app_id)).toEqual([
      'notes',
      'custom-dev-app',
      'billing',
      'tasks',
    ]);
  });

  it('merges paginated marketplace results without shrinking cached catalog', () => {
    const page1 = [makeApp({ app_id: 'notes' }), makeApp({ app_id: 'mail' })];
    const page2 = [makeApp({ app_id: 'tasks' }), makeApp({ app_id: 'system', is_system: true })];

    const merged = mergeMarketplaceCatalogApps(page1, page2);
    expect(merged.map((a) => a.app_id)).toEqual(['notes', 'mail', 'tasks']);
  });

  it('extracts declarative UI nodes from top-level ui, data.ui, and result.ui', () => {
    expect(extractDeclarativeUiNode({ ui: { type: 'Card' } })).toEqual({ type: 'Card' });
    expect(extractDeclarativeUiNode({ data: { ui: { type: 'Page' } } })).toEqual({ type: 'Page' });
    expect(extractDeclarativeUiNode({ result: { ui: { type: 'Stack' } } })).toEqual({ type: 'Stack' });
    expect(extractDeclarativeUiNode({ ok: true })).toBeNull();
  });
});
