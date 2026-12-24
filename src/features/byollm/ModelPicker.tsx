import React, { useMemo, useState, useRef, useEffect } from 'react';
import { useExclusivePopover } from '@imperal/ui-kit/work';
import { Search, ChevronDown, Check, Sparkles, Lock, X } from 'lucide-react';
import type { CloudByollmModel } from '@imperal/ui-kit/work';
import { UiBadge, useI18n } from '../../lib/ui-helpers';
import { formatContextTokens, formatModelPrice, getProviderMeta } from '@imperal/ui-kit/work';
import { tx } from '../../lib/i18n';
import { Button, IconButton, Input, ListRow } from '@imperal/ui-kit/controls';

export interface ModelPickerProps {
  models: CloudByollmModel[];
  provider: string;
  model: string;
  onChange: (provider: string, model: string) => void;
  placeholder?: string;
  allowEmpty?: boolean;
  emptyLabel?: string;
  requireStructuredOutput?: boolean;
  disabled?: boolean;
  loading?: boolean;
}

export const ModelPicker: React.FC<ModelPickerProps> = ({
  models,
  provider,
  model,
  onChange,
  placeholder,
  allowEmpty = false,
  emptyLabel,
  requireStructuredOutput = false,
  disabled = false,
  loading = false,
}) => {
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useExclusivePopover('model-picker', open, () => setOpen(false), containerRef);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      setQuery('');
    }
  }, [open]);

  const selectedModel = useMemo(
    () => models.find((m) => m.provider === provider && m.id === model) || null,
    [models, provider, model]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => {
      const hay = `${m.name} ${m.id} ${m.provider}`.toLowerCase();
      return hay.includes(q);
    });
  }, [models, query]);

  const grouped = useMemo(() => {
    const map = new Map<string, CloudByollmModel[]>();
    for (const m of filtered) {
      const list = map.get(m.provider) || [];
      list.push(m);
      map.set(m.provider, list);
    }
    return Array.from(map.entries());
  }, [filtered]);

  const selectedLabel = useMemo(() => {
    if (selectedModel) return selectedModel.name || selectedModel.id;
    if (provider && model) return `${model} (${getProviderMeta(provider)?.label || provider})`;
    if (allowEmpty && emptyLabel) return emptyLabel;
    return placeholder || (tx('modelPicker.select_a_compatible_model'));
  }, [selectedModel, provider, model, allowEmpty, emptyLabel, placeholder, locale]);

  return (
    <div ref={containerRef} className="relative w-full">
      <Button
        size="sm"
        fullWidth
        disabled={disabled || loading}
        onClick={() => setOpen((v) => !v)}
        className="justify-between text-left"
        trailing={<ChevronDown className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />}
      >
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span className={`truncate ${provider && model ? 'text-body font-medium' : 'text-muted'}`}>
            {loading ? (tx('modelPicker.loading_models')) : selectedLabel}
          </span>
          {selectedModel?.context_length ? (
            <span className="shrink-0 text-2xs font-mono text-muted">
              {formatContextTokens(selectedModel.context_length)}
            </span>
          ) : null}
          {selectedModel?.capabilities.reasoning ? (
            <Sparkles className="h-3 w-3 shrink-0 text-primary" />
          ) : null}
        </div>
      </Button>

      {open && (
        <div className="absolute z-40 mt-1.5 w-full surface-overlay border overflow-hidden">
          <div className="p-2 border-b divide-hairline flex items-center gap-2 pane-app">
            <Search className="h-3.5 w-3.5 text-muted shrink-0" />
            <Input
              bare
              size="sm"
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                tx('modelPicker.search_compatible_models', { modelsCount: models.length })
              }
              className="text-xs"
            />
            {query && (
              <IconButton
                size="xs"
                onClick={() => setQuery('')}
                label={tx('modelPicker.clear_search')}
                icon={<X className="h-3.5 w-3.5" />}
              />
            )}
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5 flex flex-col gap-1">
            {allowEmpty && (
              <ListRow
                size="sm"
                selected={!provider && !model}
                onClick={() => {
                  onChange('', '');
                  setOpen(false);
                }}
                title={emptyLabel || (tx('modelPicker.inherit_from_main_model'))}
                meta={!provider && !model ? <Check className="h-3.5 w-3.5 text-primary shrink-0" /> : undefined}
              />
            )}

            {grouped.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-muted">
                {models.length === 0
                  ? tx('modelPicker.no_models_loaded_yet_connect')
                  : tx('modelPicker.no_models_match_your_search')}
              </div>
            ) : (
              grouped.map(([provId, list]) => {
                const meta = getProviderMeta(provId);
                return (
                  <div key={provId} className="flex flex-col gap-0.5 mt-1 first:mt-0">
                    <div className="px-2.5 py-1 text-2xs font-semibold uppercase tracking-wider text-muted flex items-center justify-between">
                      <span>{meta?.label || provId}</span>
                      <span className="font-mono">{list.length}</span>
                    </div>
                    {list.map((item) => {
                      const isSelected = item.provider === provider && item.id === model;
                      const blocked =
                        requireStructuredOutput && !item.capabilities?.structured_output;
                      const ctx = formatContextTokens(item.context_length);
                      const price = formatModelPrice(item);

                      return (
                        <button
                          key={`${item.provider}:${item.id}`}
                          type="button"
                          disabled={blocked}
                          title={
                            blocked
                              ? tx('modelPicker.requires_structured_output_support')
                              : item.id
                          }
                          onClick={() => {
                            if (blocked) return;
                            onChange(item.provider, item.id);
                            setOpen(false);
                          }}
                          className={`w-full flex flex-col gap-1 rounded-lg px-2.5 py-2 text-left transition-colors ${
 blocked
 ? 'opacity-45 cursor-not-allowed'
 : isSelected
 ? 'state-selected text-body'
 : 'item-interactive text-body'
 }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium truncate">{item.name || item.id}</div>
                              <div className="text-2xs font-mono text-muted truncate">{item.id}</div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {price && (
                                <span className="text-2xs font-mono text-muted">{price}</span>
                              )}
                              {blocked ? (
                                <Lock className="h-3.5 w-3.5 text-muted" />
                              ) : isSelected ? (
                                <Check className="h-3.5 w-3.5 text-primary" />
                              ) : null}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1">
                            {ctx && <UiBadge label={ctx} variant="default" size="sm" />}
                            {item.capabilities?.tools && (
                              <UiBadge label={tx('modelPicker.tools')} variant="primary" size="sm" />
                            )}
                            {item.capabilities?.reasoning && (
                              <UiBadge label={tx('modelPicker.reasoning')} variant="info" size="sm" />
                            )}
                            {item.capabilities?.structured_output && (
                              <UiBadge label={tx('modelPicker.structured')} variant="success" size="sm" />
                            )}
                            {item.capabilities?.vision && (
                              <UiBadge label="Vision" variant="default" size="sm" />
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
