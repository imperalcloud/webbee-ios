import React from 'react';
import {
  Grid2x2,
  MessageSquare,
  Settings,
  ShieldCheck,
} from 'lucide-react';
import type { ResolvedLocale } from '../../lib/ui-helpers';

export type MobilePrimaryTab = 'hub' | 'verify' | 'apps' | 'settings';

export interface MobileTabItem {
  id: MobilePrimaryTab;
  label: string;
  badgeCount?: number;
}

export interface MobileBottomNavProps {
  activeTab: MobilePrimaryTab;
  onSelectTab: (tab: MobilePrimaryTab) => void;
  locale?: ResolvedLocale;
  /** Live badge count shown on the Verification Center tab (pending approvals + waiting agents). */
  verifyBadgeCount?: number;
  /** Optional override for tab definitions. */
  tabs?: MobileTabItem[];
}

const DEFAULT_LABELS: Record<ResolvedLocale, Record<MobilePrimaryTab, string>> = {
  en: {
    hub: 'Hub',
    verify: 'Verify',
    apps: 'Apps',
    settings: 'Settings',
  },
  ru: {
    hub: 'Хаб',
    verify: 'Центр',
    apps: 'Приложения',
    settings: 'Настройки',
  },
};

function TabIcon({ id, active }: { id: MobilePrimaryTab; active: boolean }) {
  const cls = active ? 'h-5 w-5 stroke-[2.25]' : 'h-5 w-5 stroke-[1.75]';
  switch (id) {
    case 'hub':
      return <MessageSquare className={cls} aria-hidden="true" />;
    case 'verify':
      return <ShieldCheck className={cls} aria-hidden="true" />;
    case 'apps':
      return <Grid2x2 className={cls} aria-hidden="true" />;
    case 'settings':
      return <Settings className={cls} aria-hidden="true" />;
  }
}

export const MobileBottomNav: React.FC<MobileBottomNavProps> = ({
  activeTab,
  onSelectTab,
  locale = 'en',
  verifyBadgeCount = 0,
  tabs,
}) => {
  const labels = DEFAULT_LABELS[locale] ?? DEFAULT_LABELS.en;
  const resolvedTabs: MobileTabItem[] = tabs ?? [
    { id: 'hub', label: labels.hub },
    { id: 'verify', label: labels.verify, badgeCount: verifyBadgeCount },
    { id: 'apps', label: labels.apps },
    { id: 'settings', label: labels.settings },
  ];

  return (
    <nav
      aria-label={locale === 'ru' ? 'Основная навигация' : 'Primary navigation'}
      data-testid="mobile-bottom-nav"
      className="imp-mobile-tabbar"
      style={{ '--imp-tab-count': resolvedTabs.length } as React.CSSProperties}
    >
      <div className="imp-mobile-tabbar-grid">
        {resolvedTabs.map((tab) => {
          const isActive = tab.id === activeTab;
          const badge = tab.badgeCount && tab.badgeCount > 0 ? tab.badgeCount : 0;

          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`mobile-tab-${tab.id}`}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => onSelectTab(tab.id)}
              className="imp-mobile-tab-btn"
            >
              <TabIcon id={tab.id} active={isActive} />
              <span className="truncate max-w-full">{tab.label}</span>
              {badge > 0 && (
                <span
                  data-testid={`mobile-tab-badge-${tab.id}`}
                  aria-label={`${badge}`}
                  className="imp-mobile-tab-badge"
                >
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
};
