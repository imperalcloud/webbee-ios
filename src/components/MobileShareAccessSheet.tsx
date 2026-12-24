import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  Share2,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { MobileSheet } from '../features/mobile/MobileSheet';
import { api } from '../lib/api';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import type { CentralShareGrant, CentralShareResourceType, CentralShareRole } from '../types';

export interface MobileShareAccessTarget {
  resourceType: CentralShareResourceType;
  resourceId: string;
  title: string;
}

export interface MobileShareAccessSheetProps {
  open: boolean;
  target: MobileShareAccessTarget | null;
  isRu: boolean;
  onClose: () => void;
  onExportTranscript?: () => void;
}

const ROLE_OPTIONS: Array<{ value: CentralShareRole; labelEn: string; labelRu: string }> = [
  { value: 'viewer', labelEn: 'Viewer', labelRu: 'Просмотр' },
  { value: 'commenter', labelEn: 'Commenter', labelRu: 'Комментарии' },
  { value: 'editor', labelEn: 'Editor', labelRu: 'Редактор' },
  { value: 'admin', labelEn: 'Admin', labelRu: 'Админ' },
];

export const MobileShareAccessSheet: React.FC<MobileShareAccessSheetProps> = ({
  open,
  target,
  isRu,
  onClose,
  onExportTranscript,
}) => {
  const [shares, setShares] = useState<CentralShareGrant[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [role, setRole] = useState<CentralShareRole>('viewer');
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadShares = useCallback(async () => {
    if (!target?.resourceId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.listCentralShares({
        resource_type: target.resourceType,
        resource_id: target.resourceId,
        scope: 'all',
      });
      if (res.ok) {
        setShares(res.shares.filter((s) => !s.revoked));
      } else {
        setShares([]);
        setError(res.error || (isRu ? 'Не удалось загрузить доступы' : 'Failed to load shares'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [target?.resourceType, target?.resourceId, isRu]);

  useEffect(() => {
    if (open && target?.resourceId) {
      void loadShares();
    } else if (!open) {
      setError(null);
      setEmailInput('');
    }
  }, [open, target?.resourceId, loadShares]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target?.resourceId) return;
    const cleanEmail = emailInput.trim();
    if (!cleanEmail || creating) return;
    setCreating(true);
    setError(null);
    try {
      const isUserId = cleanEmail.startsWith('imp_u_');
      const res = await api.createCentralShare({
        resource_type: target.resourceType,
        resource_id: target.resourceId,
        role,
        grantee_type: isUserId ? 'user' : 'email',
        ...(isUserId ? { grantee_id: cleanEmail } : { grantee_email: cleanEmail }),
        label: target.title,
      });
      if (res.ok) {
        setEmailInput('');
        await loadShares();
      } else {
        setError(res.error || (isRu ? 'Не удалось выдать доступ' : 'Failed to share'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleCreateLink = async () => {
    if (!target?.resourceId || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.createCentralShare({
        resource_type: target.resourceType,
        resource_id: target.resourceId,
        role,
        grantee_type: 'link',
        label: target.title,
      });
      if (res.ok) {
        await loadShares();
        if (res.share?.share_url) {
          await handleShareOrCopyUrl(res.share.id, res.share.share_url);
        }
      } else {
        setError(res.error || (isRu ? 'Не удалось создать ссылку' : 'Failed to create share link'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRoleChange = async (shareId: string, nextRole: CentralShareRole) => {
    setBusyId(shareId);
    setError(null);
    try {
      const res = await api.updateCentralShare(shareId, { role: nextRole });
      if (res.ok) {
        setShares((prev) =>
          prev.map((item) => (item.id === shareId ? { ...item, role: nextRole } : item))
        );
      } else {
        setError(res.error || (isRu ? 'Не удалось изменить роль' : 'Failed to update role'));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (shareId: string) => {
    setBusyId(shareId);
    setError(null);
    try {
      const res = await api.revokeCentralShare(shareId);
      if (res.ok) {
        setShares((prev) => prev.filter((item) => item.id !== shareId));
      } else {
        setError(res.error || (isRu ? 'Не удалось отозвать доступ' : 'Failed to revoke access'));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleShareOrCopyUrl = async (id: string, url: string) => {
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('ios_share_content', {
          title: target?.title || 'Webbee Share',
          text: url,
        }).catch(() => {});
      }
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      }
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <MobileSheet
      open={open}
      title={isRu ? 'Доступ и шаринг' : 'Sharing & Access'}
      subtitle={target?.title || ''}
      onClose={onClose}
      testId="mobile-sheet-share-access"
      headerAction={
        <IconButton
          size="lg"
          onClick={() => void loadShares()}
          disabled={loading}
          label={isRu ? 'Обновить' : 'Refresh'}
          icon={<RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />}
        />
      }
    >
      <div className="space-y-4 p-3">
        <form onSubmit={(e) => void handleInvite(e)} className="imp-share-card p-3 space-y-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
            <UserPlus className="h-3.5 w-3.5 text-primary" />
            <span>{isRu ? 'Поделиться доступом' : 'Share access'}</span>
          </div>

          <input
            type="text"
            value={emailInput}
            onChange={(e) => setEmailInput(e.target.value)}
            placeholder={isRu ? 'Email или user ID (imp_u_…)' : 'Email or user ID (imp_u_…)'}
            data-testid="mobile-share-email-input"
            className="imp-share-input h-10 w-full px-3 text-sm text-body placeholder:text-muted"
          />

          <div className="flex flex-wrap items-center gap-1.5">
            {ROLE_OPTIONS.map((opt) => (
              <Button
                key={opt.value}
                type="button"
                size="xs"
                variant={role === opt.value ? 'primary' : 'ghost'}
                onClick={() => setRole(opt.value)}
              >
                {isRu ? opt.labelRu : opt.labelEn}
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              fullWidth
              disabled={!emailInput.trim() || creating}
              data-testid="mobile-share-invite-btn"
              leading={creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
            >
              {isRu ? 'Выдать доступ' : 'Grant access'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={creating}
              data-testid="mobile-share-link-btn"
              onClick={() => void handleCreateLink()}
              leading={<Link2 className="h-3.5 w-3.5" />}
            >
              {isRu ? 'Ссылка' : 'Link'}
            </Button>
          </div>
        </form>

        {error && (
          <div className="imp-share-error px-3 py-2 text-xs text-danger">
            {error}
          </div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              <Users className="h-3.5 w-3.5" />
              <span>{isRu ? 'Кто имеет доступ' : 'Shared with'}</span>
            </span>
            <span className="text-2xs text-muted">{shares.length}</span>
          </div>

          {loading && shares.length === 0 ? (
            <div className="flex items-center justify-center py-6 text-xs text-muted gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{isRu ? 'Загружаю доступы…' : 'Loading access…'}</span>
            </div>
          ) : shares.length === 0 ? (
            <div className="imp-share-empty px-3 py-4 text-center text-xs text-muted">
              {isRu ? 'Пока ни с кем не расшарено' : 'Not shared with anyone yet'}
            </div>
          ) : (
            <div className="space-y-2">
              {shares.map((grant) => {
                const label =
                  grant.grantee_label ||
                  grant.grantee_email ||
                  grant.grantee_id ||
                  (grant.grantee_type === 'link'
                    ? isRu
                      ? 'Публичная ссылка'
                      : 'Share link'
                    : grant.id);
                const isBusy = busyId === grant.id;
                return (
                  <div
                    key={grant.id}
                    data-testid={`mobile-share-row-${grant.id}`}
                    className="imp-share-row px-3 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-body">{label}</div>
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {ROLE_OPTIONS.map((opt) => (
                          <button
                            key={opt.value}
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleRoleChange(grant.id, opt.value)}
                            className={`imp-share-role-pill px-1.5 py-0.5 text-2xs font-medium transition-colors ${
                              grant.role === opt.value
                                ? 'imp-share-role-pill--active text-primary'
                                : 'text-muted hover:text-body'
                            }`}
                          >
                            {isRu ? opt.labelRu : opt.labelEn}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {grant.share_url && (
                        <IconButton
                          size="sm"
                          label={isRu ? 'Поделиться ссылкой' : 'Share link'}
                          onClick={() => void handleShareOrCopyUrl(grant.id, grant.share_url!)}
                          icon={
                            copiedId === grant.id ? (
                              <Check className="h-3.5 w-3.5 text-success" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )
                          }
                        />
                      )}
                      <IconButton
                        size="sm"
                        disabled={isBusy}
                        label={isRu ? 'Отозвать доступ' : 'Revoke access'}
                        onClick={() => void handleRevoke(grant.id)}
                        className="text-danger"
                        icon={
                          isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )
                        }
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {onExportTranscript && target?.resourceType === 'conversation' && (
          <div className="imp-share-export-footer pt-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              fullWidth
              onClick={() => {
                onClose();
                onExportTranscript();
              }}
              leading={<Share2 className="h-3.5 w-3.5" />}
            >
              {isRu ? 'Поделиться копией переписки (iOS Share)…' : 'Export / iOS Share transcript…'}
            </Button>
          </div>
        )}
      </div>
    </MobileSheet>
  );
};
