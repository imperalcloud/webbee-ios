import React from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { Button, Chip, IconButton, Input, Select } from '@imperal/ui-kit/controls';

/**
 * One catalog page for every tab of the Apps screen (Installed, Marketplace, MCP Servers): the same width, the same
 * toolbar row (search left, filters in the middle, actions and refresh right), the same chip row and the same grid.
 */

/** Width and side padding shared by the Apps header and every tab body, so they line up. */
export const CATALOG_CONTAINER = 'w-full max-w-6xl mx-auto px-4 sm:px-6';

export const CatalogPage: React.FC<{
  toolbar: React.ReactNode;
  chips?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}> = ({ toolbar, chips, children, testId }) => (
  <div data-testid={testId} className="flex flex-col gap-4">
    {toolbar}
    {chips}
    {children}
  </div>
);

export const CatalogToolbar: React.FC<{
  search: string;
  onSearch: (next: string) => void;
  placeholder: string;
  clearLabel: string;
  filters?: React.ReactNode;
  actions?: React.ReactNode;
  onRefresh: () => void;
  refreshing?: boolean;
  refreshLabel: string;
}> = ({
  search,
  onSearch,
  placeholder,
  clearLabel,
  filters,
  actions,
  onRefresh,
  refreshing,
  refreshLabel,
}) => (
  <div className="flex flex-wrap items-center gap-2">
    <div className="relative w-full sm:w-72 shrink-0">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted pointer-events-none" />
      <Input
        type="text"
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        placeholder={placeholder}
        size="sm" className="w-full pl-9 pr-8" />
      {search && (
        <IconButton
          onClick={() => onSearch('')}
          label={clearLabel}
          title={clearLabel}
          size="xs"
          className="absolute right-1.5 top-1/2 -translate-y-1/2"
          icon={<X className="h-3.5 w-3.5" />}
        />
      )}
    </div>

    <div className="flex flex-1 flex-wrap items-center gap-2 min-w-0">{filters}</div>

    <div className="flex flex-wrap items-center gap-2 ml-auto">
      {actions}
      <Button
        onClick={onRefresh}
        disabled={refreshing}
        title={refreshLabel}
        size="xs"
      >
        <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
        <span>{refreshLabel}</span>
      </Button>
    </div>
  </div>
);

/** A labelled select in the toolbar's middle slot (sort or status filter). */
export function CatalogSelect<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (next: T) => void;
  options: Array<{ value: T; label: string }>;
}) {
  return (
    <label className="inline-flex h-8 items-center gap-1.5 surface border px-2.5 text-xs text-muted">
      <span className="shrink-0">{label}:</span>
      <Select
        bare
        size="sm"
        value={value}
        onValueChange={(v) => onChange(v as T)}
        aria-label={label}
        className="w-auto text-xs font-medium"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </label>
  );
}

/** A button in the toolbar's right slot, before Refresh. */
export const CatalogToolbarButton: React.FC<{
  icon?: React.ReactNode;
  label: string;
  onClick: () => void;
  primary?: boolean;
  title?: string;
  disabled?: boolean;
}> = ({ icon, label, onClick, primary, title, disabled }) => (
  <Button
    variant={primary ? 'primary' : 'secondary'}
    size="sm"
    onClick={onClick}
    title={title || label}
    disabled={disabled}
    className="whitespace-nowrap"
    leading={icon}
  >
    <span>{label}</span>
  </Button>
);

export interface CatalogChip {
  id: string;
  label: string;
  count?: number;
  icon?: string;
  title?: string;
}

/** The category chip row under the toolbar. Renders nothing when there is nothing to choose between. */
export const CatalogChips: React.FC<{
  items: CatalogChip[];
  active: string;
  onChange: (id: string) => void;
}> = ({ items, active, onChange }) => {
  if (items.length <= 1) return null;
  return (
    <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      {items.map((chip) => {
        const on = chip.id === active;
        return (
          <Chip
            key={chip.id}
            selected={on}
            onClick={() => onChange(chip.id)}
            title={chip.title || chip.label}
            className="shrink-0"
            leading={chip.icon ? <span aria-hidden="true">{chip.icon}</span> : undefined}
          >
            <span>{chip.label}</span>
            {typeof chip.count === 'number' && (
              <span className="text-2xs tabular-nums opacity-75">{chip.count}</span>
            )}
          </Chip>
        );
      })}
    </div>
  );
};

export const CatalogGrid: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">{children}</div>
);

/** Placeholder cards of the same height as AppCard while the first page loads. */
export const CatalogSkeleton: React.FC<{ count?: number }> = ({ count = 6 }) => (
  <CatalogGrid>
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="h-48 surface animate-pulse" />
    ))}
  </CatalogGrid>
);
