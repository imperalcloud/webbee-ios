import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bot,
  Check,
  ExternalLink,
  FileText,
  Folder,
  Inbox,
  Loader2,
  MessageSquare,
  RefreshCw,
  User,
  X,
} from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { MobileSheet } from '../features/mobile/MobileSheet';
import { api } from '../lib/api';
import { formatAccessRoleLabel, formatAccessViaLabel } from '../lib/access';
import { formatSurfaceBadge } from '../lib/channelGroups';
import { isPreviewRuntime } from '../lib/ui-helpers';
import { localStore } from '../lib/localStore';
import type { CentralShareResourceType, SharedWithMeItem } from '../types';

export interface MobileSharedWithMeSheetProps {
  open: boolean;
  isRu: boolean;
  onClose: () => void;
  onOpenResource?: (item: SharedWithMeItem) => void;
  onChanged?: () => void;
}

type FilterKind = 'all' | 'project' | 'conversation' | 'agent' | 'file' | 'account';

const PREVIEW_ITEMS: SharedWithMeItem[] = [
  {
    share_id: 'shr_preview_proj',
    resource_type: 'project',
    resource_id: 'proj_shared_1',
    resource_title: 'Imperal Release Ops',
    owner_id: 'imp_u_alice',
    owner_label: 'Alice',
    right: 'work',
    role: 'editor',
    status: 'active',
    surface: 'desktop',
    via: 'direct',
    access: {
      kind: 'shared_in',
      owner_id: 'imp_u_alice',
      owner_label: 'Alice',
      right: 'work',
      role: 'editor',
      share_id: 'shr_preview_proj',
      via: 'direct',
      capabilities: ['read', 'write', 'run', 'steer', 'poke'],
    },
  },
  {
    share_id: 'shr_preview_file',
    resource_type: 'file',
    resource_id: 'file_spec_v2',
    resource_title: 'coworking-contract-v2.pdf',
    owner_id: 'imp_u_bob',
    owner_label: 'Bob',
    right: 'view',
    role: 'viewer',
    status: 'pending',
    surface: 'web',
    via: 'direct',
    access: {
      kind: 'shared_in',
      owner_id: 'imp_u_bob',
      owner_label: 'Bob',
      right: 'view',
      role: 'viewer',
      share_id: 'shr_preview_file',
      via: 'direct',
      capabilities: ['read'],
    },
  },
];

function kindIcon(type: CentralShareResourceType): React.ReactNode {
  switch (type) {
    case 'project':
      return <Folder className="h-4 w-4 text-primary shrink-0" />;
    case 'agent':
      return <Bot className="h-4 w-4 text-primary shrink-0" />;
    case 'file':
      return <FileText className="h-4 w-4 text-primary shrink-0" />;
    case 'account':
      return <User className="h-4 w-4 text-primary shrink-0" />;
    default:
      return <MessageSquare className="h-4 w-4 text-primary shrink-0" />;
  }
}

function kindLabel(type: CentralShareResourceType, isRu: boolean): string {
  switch (type) {
    case 'project':
      return isRu ? 'Проект' : 'Project';
    case 'agent':
      return isRu ? 'Агент' : 'Agent';
    case 'file':
      return isRu ? 'Файл' : 'File';
    case 'account':
      return isRu ? 'Аккаунт' : 'Account';
    default:
      return isRu ? 'Чат' : 'Chat';
  }
}

export const MobileSharedWithMeSheet: React.FC<MobileSharedWithMeSheetProps> = ({
  open,
  isRu,
  onClose,
  onOpenResource,
  onChanged,
}) => {
  const [items, setItems] = useState<SharedWithMeItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKind>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (isPreviewRuntime()) {
      setItems(PREVIEW_ITEMS);
      setError(null);
      return;
    }
    const cached = await localStore.getEntityCache<SharedWithMeItem>('shared_with_me');
    if (cached.length > 0) {
      setItems((prev) => (prev.length > 0 ? prev : cached));
    }
    setLoading(cached.length === 0);
    setError(null);
    try {
      const res = await api.listSharedWithMe();
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось загрузить общие ресурсы' : 'Failed to load shared items'));
      } else {
        setItems(res.items);
        void localStore.replaceEntityCache('shared_with_me', res.items);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [isRu]);

  useEffect(() => {
    if (open) {
      void load();
    }
  }, [open, load]);

  const filtered = useMemo(() => {
    const activeOnly = items.filter((it) => it.status !== 'revoked' && it.status !== 'expired');
    if (filter === 'all') return activeOnly;
    return activeOnly.filter((it) => it.resource_type === filter);
  }, [items, filter]);

  const handleAnswer = async (shareId: string, decision: 'accept' | 'decline') => {
    setBusyId(shareId);
    setError(null);
    try {
      if (isPreviewRuntime()) {
        setItems((prev) =>
          decision === 'accept'
            ? prev.map((it) => (it.share_id === shareId ? { ...it, status: 'active' } : it))
            : prev.filter((it) => it.share_id !== shareId)
        );
        return;
      }
      const res =
        decision === 'accept'
          ? await api.acceptCentralShare(shareId)
          : await api.declineCentralShare(shareId);
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось обработать приглашение' : 'Could not update invitation'));
        return;
      }
      await load();
      onChanged?.();
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenItem = async (item: SharedWithMeItem) => {
    setBusyId(item.share_id);
    setError(null);
    try {
      if (!isPreviewRuntime() && item.share_id) {
        const opened = await api.openCentralShare(item.share_id, item.owner_id || undefined).catch(() => null);
        if (opened && opened.ok && opened.access) {
          onOpenResource?.({
            ...item,
            owner_id: opened.owner_id || item.owner_id,
            owner_label: opened.owner_label || item.owner_label,
            access: opened.access,
          });
          onClose();
          return;
        }
      }
      onOpenResource?.(item);
      onClose();
    } finally {
      setBusyId(null);
    }
  };

  const tabs: Array<{ id: FilterKind; label: string }> = [
    { id: 'all', label: isRu ? 'Все' : 'All' },
    { id: 'project', label: isRu ? 'Проекты' : 'Projects' },
    { id: 'conversation', label: isRu ? 'Чаты' : 'Chats' },
    { id: 'agent', label: isRu ? 'Агенты' : 'Agents' },
    { id: 'file', label: isRu ? 'Файлы' : 'Files' },
    { id: 'account', label: isRu ? 'Аккаунты' : 'Accounts' },
  ];

  return (
    <MobileSheet
      open={open}
      onClose={onClose}
      title={isRu ? 'Расшарено мне' : 'Shared with me'}
      subtitle={
        isRu
          ? 'Входящие проекты, чаты, агенты, файлы и аккаунты'
          : 'Incoming projects, chats, agents, files, and accounts'
      }
      testId="mobile-shared-with-me-sheet"
    >
      <div className="p-3 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                data-testid={`shared-with-me-filter-${tab.id}`}
                onClick={() => setFilter(tab.id)}
                className={`px-2.5 py-1.5 text-xs font-medium shrink-0 transition-colors imp-cowork-icon-box ${
                  filter === tab.id
                    ? 'text-primary imp-cowork-filter--active'
                    : 'surface text-muted hover:text-body imp-cowork-filter'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <Button size="xs" variant="ghost" disabled={loading} onClick={() => void load()}>
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </Button>
        </div>

        {error && (
          <div className="notice notice-danger p-2.5 text-xs text-danger" role="alert">
            {error}
          </div>
        )}

        {loading && items.length === 0 ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{isRu ? 'Загружаем…' : 'Loading…'}</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-center text-xs text-muted">
            <Inbox className="h-7 w-7 opacity-40" />
            <span>
              {isRu ? 'Пока нет входящих ресурсов' : 'No shared resources yet'}
            </span>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {filtered.map((item) => {
              const isPending = item.status === 'pending';
              const busy = busyId === item.share_id;
              const surfLabel = item.surface ? formatSurfaceBadge(item.surface, isRu) : '';
              const viaLabel = formatAccessViaLabel(item.via || item.access?.via, isRu);
              const roleLabel = formatAccessRoleLabel(item.access?.right || item.right, isRu);
              return (
                <div
                  key={item.share_id || `${item.resource_type}:${item.resource_id}`}
                  data-testid={`shared-with-me-item-${item.share_id}`}
                  className="surface p-3 flex flex-col gap-2 imp-cowork-card"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span className="h-8 w-8 surface flex items-center justify-center shrink-0 imp-cowork-icon-box">
                      {kindIcon(item.resource_type)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-xs font-semibold text-body truncate">
                          {item.resource_title || item.resource_id}
                        </span>
                        <span className="px-1.5 py-0.5 text-muted shrink-0 imp-cowork-chip">
                          {kindLabel(item.resource_type, isRu)}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-muted imp-cowork-submeta">
                        <span>{item.owner_label || item.owner_id}</span>
                        <span>·</span>
                        <span className="text-body font-medium">{roleLabel}</span>
                        {viaLabel && (
                          <>
                            <span>·</span>
                            <span>{viaLabel}</span>
                          </>
                        )}
                        {surfLabel && (
                          <span className="px-1.5 py-0.5 imp-cowork-chip">
                            {surfLabel}
                          </span>
                        )}
                        {isPending && (
                          <span className="px-1.5 py-0.5 font-medium imp-cowork-chip--warn">
                            {isRu ? 'Ожидает' : 'Pending'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {isPending ? (
                    <div className="flex items-center gap-2">
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={busy}
                        data-testid={`shared-with-me-accept-${item.share_id}`}
                        onClick={() => void handleAnswer(item.share_id, 'accept')}
                        className="flex-1"
                      >
                        <Check className="h-3.5 w-3.5 shrink-0" />
                        <span>{isRu ? 'Принять' : 'Accept'}</span>
                      </Button>
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={busy}
                        data-testid={`shared-with-me-decline-${item.share_id}`}
                        onClick={() => void handleAnswer(item.share_id, 'decline')}
                        className="flex-1"
                      >
                        <X className="h-3.5 w-3.5 shrink-0" />
                        <span>{isRu ? 'Отклонить' : 'Decline'}</span>
                      </Button>
                    </div>
                  ) : (
                    onOpenResource && (
                      <div className="flex justify-end">
                        <Button
                          size="xs"
                          variant="secondary"
                          disabled={busy}
                          data-testid={`shared-with-me-open-${item.share_id}`}
                          onClick={() => void handleOpenItem(item)}
                        >
                          <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                          <span>{isRu ? 'Открыть' : 'Open'}</span>
                        </Button>
                      </div>
                    )
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </MobileSheet>
  );
};
