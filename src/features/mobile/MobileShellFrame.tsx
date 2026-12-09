import React from 'react';
import type { ResolvedLocale } from '../../lib/ui-helpers';
import { MobileBottomNav, type MobilePrimaryTab } from './MobileBottomNav';
import './mobile.css';

export interface MobileShellFrameProps {
  activeTab: MobilePrimaryTab;
  onSelectTab: (tab: MobilePrimaryTab) => void;
  locale?: ResolvedLocale;
  title?: string;
  headerRight?: React.ReactNode;
  verifyBadgeCount?: number;
  children: React.ReactNode;
}

/**
 * Mobile shell frame for Tauri v2 iOS & Android (and narrow responsive viewports).
 * Provides safe-area top header, momentum-scrolling content viewport, and
 * 44px+ touch-safe bottom tab bar using canonical Imperal design tokens.
 */
export const MobileShellFrame: React.FC<MobileShellFrameProps> = ({
  activeTab,
  onSelectTab,
  locale = 'en',
  title = 'Webbee',
  headerRight,
  verifyBadgeCount = 0,
  children,
}) => {
  return (
    <div className="imp-mobile-shell" data-testid="mobile-shell-frame">
      <header className="imp-mobile-header">
        <div className="imp-mobile-header-inner">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src="/icons/webbee.png"
              alt="Webbee"
              className="h-7 w-7 rounded-full border border-[var(--imp-color-border-subtle)] object-cover"
            />
            <span className="truncate text-sm font-semibold text-[var(--imp-color-text)]">
              {title}
            </span>
          </div>
          {headerRight && (
            <div className="flex shrink-0 items-center gap-2">{headerRight}</div>
          )}
        </div>
      </header>

      <main className="imp-mobile-main">{children}</main>

      <MobileBottomNav
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        locale={locale}
        verifyBadgeCount={verifyBadgeCount}
      />
    </div>
  );
};
