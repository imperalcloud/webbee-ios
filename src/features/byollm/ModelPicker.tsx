import React, { useMemo, useState, useRef, useEffect } from 'react';
import { Search, ChevronDown, Check, Sparkles, Lock, X } from 'lucide-react';
import type { CloudByollmModel } from '../../types';
import { UiBadge, useI18n } from '../../lib/ui-helpers';
import {
  formatContextTokens,
  formatModelPrice,
  getProviderMeta,
} from '@imperal/ui-kit/work';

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
  const isRu = locale === 'ru';
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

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
    return placeholder || (isRu ? 'Выберите совместимую модель...' : 'Select a compatible model...');
  }, [selectedModel, provider, model, allowEmpty, emptyLabel, placeholder, isRu]);

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        type="button"
        disabled={disabled || loading}
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 rounded-lg border border-hair bg-app px-3 py-2 text-left text-xs text-body hover:border-[var(--imp-color-primary)] focus:outline-none focus:border-[var(--imp-color-primary)] transition-colors disabled:opacity-50"
      >
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span className={`truncate ${provider && model ? 'text-body font-medium' : 'text-muted'}`}>
            {loading ? (isRu ? 'Загрузка моделей...' : 'Loading models...') : selectedLabel}
          </span>
          {selectedModel?.context_length ? (
            <span className="shrink-0 text-[10px] font-mono text-muted">
              {formatContextTokens(selectedModel.context_length)}
            </span>
          ) : null}
          {selectedModel?.capabilities.reasoning ? (
            <Sparkles className="h-3 w-3 shrink-0 text-primary" />
          ) : null}
        </div>
        <ChevronDown className={`h-3.5 w-3.5 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute z-40 mt-1.5 w-full rounded-xl border border-hair bg-panel shadow-xl overflow-hidden">
          <div className="p-2 border-b border-hair flex items-center gap-2 bg-app">
            <Search className="h-3.5 w-3.5 text-muted shrink-0" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                isRu
                  ? `Поиск среди ${models.length} моделей...`
                  : `Search ${models.length} compatible models...`
              }
              className="w-full bg-transparent text-xs text-body placeholder:text-muted focus:outline-none"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="text-muted hover:text-body"
                aria-label={isRu ? 'Очистить поиск' : 'Clear search'}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto p-1.5 flex flex-col gap-1">
            {allowEmpty && (
              <button
                type="button"
                onClick={() => {
                  onChange('', '');
                  setOpen(false);
                }}
                className={`w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                  !provider && !model
                    ? 'bg-[var(--imp-color-primary)]/12 text-body font-medium'
                    : 'text-muted hover:bg-app hover:text-body'
                }`}
              >
                <span>{emptyLabel || (isRu ? 'Наследовать от основной модели' : 'Inherit from Main model')}</span>
                {!provider && !model && <Check className="h-3.5 w-3.5 text-primary shrink-0" />}
              </button>
            )}

            {grouped.length === 0 ? (
              <div className="px-3 py-6 text-center text-xs text-muted">
                {models.length === 0
                  ? isRu
                    ? 'Нет загруженных моделей. Подключите провайдера и нажмите «Обновить модели».'
                    : 'No models loaded yet. Connect a provider and click Refresh models.'
                  : isRu
                    ? 'По этому запросу моделей не найдено.'
                    : 'No models match your search.'}
              </div>
            ) : (
              grouped.map(([provId, list]) => {
                const meta = getProviderMeta(provId);
                return (
                  <div key={provId} className="flex flex-col gap-0.5 mt-1 first:mt-0">
                    <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted flex items-center justify-between">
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
                              ? isRu
                                ? 'Требуется поддержка строгого структурированного вывода'
                                : 'Requires structured output support'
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
                                ? 'bg-[var(--imp-color-primary)]/12 text-body'
                                : 'hover:bg-app text-body'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-medium truncate">{item.name || item.id}</div>
                              <div className="text-[10px] font-mono text-muted truncate">{item.id}</div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              {price && (
                                <span className="text-[10px] font-mono text-muted">{price}</span>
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
                              <UiBadge label={isRu ? 'Инструменты' : 'Tools'} variant="primary" size="sm" />
                            )}
                            {item.capabilities?.reasoning && (
                              <UiBadge label={isRu ? 'Рассуждения' : 'Reasoning'} variant="info" size="sm" />
                            )}
                            {item.capabilities?.structured_output && (
                              <UiBadge label={isRu ? 'Структура' : 'Structured'} variant="success" size="sm" />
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
