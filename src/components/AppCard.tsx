import React, { useEffect, useRef, useState } from 'react';
import { Download, Star, Wrench } from 'lucide-react';
import { UiBadge } from '../lib/ui-helpers';
import { Button, type ButtonVariant as KitButtonVariant } from '@imperal/ui-kit/controls';
import { tx } from '../lib/i18n';

/**
 * One card for every item on the Apps screen (installed app, Marketplace app, MCP server). Same size and the same
 * places everywhere: icon, name, id line, status pill top-right, two-line description, meta row, then the action row
 * with secondary actions on the left and the primary action on the right.
 */

export type AppCardTone = 'default' | 'primary' | 'success' | 'info' | 'warning' | 'danger';

export interface AppCardMeta {
  category?: { label: string; icon?: string };
  installs?: string;
  installsTitle?: string;
  rating?: number;
  ratingTitle?: string;
  tools?: number;
  toolsTitle?: string;
}

export interface AppCardProps {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  subtitleTitle?: string;
  /** Click on the icon + name (e.g. open details). */
  onHeaderClick?: () => void;
  /** Optional 0ms SWR prewarm hook triggered on hover / touch / focus. */
  onPrefetch?: () => void;
  status?: { label: string; tone: AppCardTone };
  description?: string;
  descriptionFallback: string;
  descriptionTone?: 'muted' | 'danger';
  descriptionTitle?: string;
  meta?: AppCardMeta;
  secondary?: React.ReactNode;
  primary?: React.ReactNode;
  testId?: string;
}

export const AppCard: React.FC<AppCardProps> = ({
  icon,
  title,
  subtitle,
  subtitleTitle,
  onHeaderClick,
  onPrefetch,
  status,
  description,
  descriptionFallback,
  descriptionTone = 'muted',
  descriptionTitle,
  meta,
  secondary,
  primary,
  testId,
}) => {
  const header = (
    <>
      {icon}
      <div className="min-w-0">
        <div className="text-sm font-semibold text-body truncate group-hover:text-primary transition-colors">
          {title}
        </div>
        {subtitle && (
          <div className="text-xs text-muted truncate mt-0.5" title={subtitleTitle || subtitle}>
            {subtitle}
          </div>
        )}
      </div>
    </>
  );
  const text = description?.trim() || descriptionFallback;

  return (
    <div
      data-testid={testId}
      onPointerEnter={onPrefetch}
      onTouchStart={onPrefetch}
      onFocus={onPrefetch}
      className="group flex h-full flex-col surface surface-interactive p-4"
    >
      <div className="flex items-start justify-between gap-2">
        {onHeaderClick ? (
          <button
            type="button"
            onClick={onHeaderClick}
            className="flex items-center gap-2.5 min-w-0 text-left focus:outline-none"
          >
            {header}
          </button>
        ) : (
          <div className="flex items-center gap-2.5 min-w-0">{header}</div>
        )}
        {status && (
          <div className="shrink-0">
            <UiBadge label={status.label} variant={status.tone} />
          </div>
        )}
      </div>

      <p
        title={descriptionTitle || text}
        className={`mt-3 text-xs leading-relaxed line-clamp-2 min-h-[2.5rem] ${
 descriptionTone === 'danger'
 ? 'text-danger'
 : description?.trim()
 ? 'text-muted'
 : 'text-subtle'
 }`}
      >
        {text}
      </p>

      <div className="mt-3 flex h-6 items-center gap-2 overflow-hidden text-xs text-subtle">
        {meta?.category && (
          <span className="inline-flex min-w-0 items-center gap-1 surface border px-2 py-0.5 text-muted">
            {meta.category.icon && <span aria-hidden="true">{meta.category.icon}</span>}
            <span className="truncate">{meta.category.label}</span>
          </span>
        )}
        {meta?.installs !== undefined && (
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title={meta.installsTitle}>
            <Download className="h-3 w-3" />
            {meta.installs}
          </span>
        )}
        {typeof meta?.rating === 'number' && meta.rating > 0 && (
          <span className="inline-flex shrink-0 items-center gap-0.5 tabular-nums text-body" title={meta.ratingTitle}>
            <Star className="h-3 w-3 text-warning fill-warning" />
            {meta.rating.toFixed(1)}
          </span>
        )}
        {typeof meta?.tools === 'number' && meta.tools > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 tabular-nums" title={meta.toolsTitle}>
            <Wrench className="h-3 w-3" />
            {meta.tools}
          </span>
        )}
      </div>

      <div className="mt-auto pt-3">
        <div className="flex items-center justify-between gap-2 border-t divide-hairline pt-3">
          <div className="flex h-7 min-w-0 items-center gap-1.5">{secondary}</div>
          <div className="flex h-7 shrink-0 items-center gap-1.5">{primary}</div>
        </div>
      </div>
    </div>
  );
};

/** The icon tile for items without an app icon (MCP servers); same size as the UI kit app icon. */
export const AppCardIconBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="icon-tile icon-tile-primary">
    {children}
  </div>
);

type ButtonVariant = 'primary' | 'default' | 'danger';

const KIT_VARIANT: Record<ButtonVariant, KitButtonVariant> = {
  primary: 'primary',
  default: 'secondary',
  danger: 'ghost-danger',
};

export const AppCardButton: React.FC<{
  label: string;
  icon?: React.ReactNode;
  onClick: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  testId?: string;
}> = ({ label, icon, onClick, variant = 'default', disabled, busy, title, testId }) => (
  <Button
    variant={KIT_VARIANT[variant]}
    size="xs"
    data-testid={testId}
    onClick={onClick}
    disabled={disabled}
    loading={busy}
    title={title || label}
    className="whitespace-nowrap"
    leading={icon}
  >
    <span>{label}</span>
  </Button>
);

/**
 * Destructive action that asks twice: the first click turns the button into the question ("Confirm uninstall?"),
 * the second does it; left alone for 5 s or on Escape it goes back.
 */
export const AppCardConfirmButton: React.FC<{
  label: string;
  confirmLabel: string;
  icon?: React.ReactNode;
  onConfirm: () => void;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  testId?: string;
}> = ({ label, confirmLabel, icon, onConfirm, disabled, busy, title, testId }) => {
  const [asking, setAsking] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    []
  );
  return (
    <Button
      variant={asking ? 'danger-solid' : 'ghost-danger'}
      size="xs"
      data-testid={testId}
      disabled={disabled}
      loading={busy}
      title={asking ? confirmLabel : title || label}
      onKeyDown={(e) => {
        if (e.key === 'Escape') setAsking(false);
      }}
      onBlur={() => setAsking(false)}
      onClick={(e) => {
        e.stopPropagation();
        if (timer.current) window.clearTimeout(timer.current);
        if (!asking) {
          setAsking(true);
          timer.current = window.setTimeout(() => setAsking(false), 5000);
          return;
        }
        setAsking(false);
        onConfirm();
      }}
      className="whitespace-nowrap"
      leading={icon}
    >
      <span>{asking ? confirmLabel : label}</span>
    </Button>
  );
};

/** Plain words for a Marketplace pricing model; never the raw value. */
export function pricingLabel(model: string | undefined): string {
  const m = (model || 'free').trim().toLowerCase();
  if (m === 'free' || m === '') return tx('appCard.free');
  if (m === 'per_action' || m === 'per_call' || m === 'usage' || m === 'pay_per_use' || m === 'metered') {
    return tx('appCard.paid_per_use');
  }
  if (m === 'subscription' || m === 'monthly' || m === 'recurring') return tx('appCard.subscription');
  if (m === 'freemium') return tx('appCard.free_paid_features');
  if (m === 'one_time' || m === 'onetime' || m === 'once') return tx('appCard.one_time_payment');
  return tx('appCard.paid');
}

/** "dev_tools" -> "Dev tools": categories read as plain words, not raw ids. */
export function humanizeCategory(raw: string): string {
  const text = raw.replace(/[_-]+/g, ' ').trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/** 12400 -> "12k", 3100 -> "3.1k". */
export function formatInstalls(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0';
  if (count >= 1000) return `${(count / 1000).toFixed(count >= 10000 ? 0 : 1)}k`;
  return String(count);
}
