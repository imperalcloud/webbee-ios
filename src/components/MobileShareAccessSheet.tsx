import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Clock,
  Copy,
  Link2,
  Loader2,
  RefreshCw,
  Share2,
  Trash2,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button, IconButton } from '@imperal/ui-kit/controls';
import { MobileSheet } from '../features/mobile/MobileSheet';
import { api } from '../lib/api';
import { invokeCommand, isTauriEnvironment } from '../lib/bridge';
import { isPreviewRuntime } from '../lib/ui-helpers';
import {
  resolveDesktopAgentName,
  type LiveAgentSession,
} from '../features/verification/verificationApi';
import {
  formatAccessRoleLabel,
  hasCapability,
  isSharedInResource,
  resolveResourceAccess,
} from '../lib/access';
import { formatSurfaceBadge } from '../lib/channelGroups';
import type {
  CentralShareGrant,
  CentralShareGranteeKind,
  CentralShareResourceType,
  CentralShareRight,
  ProjectMember,
  ResourceAccess,
} from '../types';

export interface MobileShareAccessTarget {
  resourceType: CentralShareResourceType;
  resourceId: string;
  title: string;
  access?: ResourceAccess | null;
  ownerId?: string | null;
  ownerLabel?: string | null;
  myRole?: string | null;
  myRight?: string | null;
  shared?: boolean;
}

export interface MobileShareAccessSheetProps {
  open: boolean;
  target: MobileShareAccessTarget | null;
  isRu: boolean;
  liveAgents?: LiveAgentSession[];
  onClose: () => void;
  onChanged?: () => void;
  onExportTranscript?: () => void;
}

const RIGHT_OPTIONS: Array<{ value: CentralShareRight; labelEn: string; labelRu: string }> = [
  { value: 'view', labelEn: 'View', labelRu: 'Просмотр' },
  { value: 'work', labelEn: 'Work', labelRu: 'Работа' },
  { value: 'decide', labelEn: 'Decide', labelRu: 'Решения' },
  { value: 'manage', labelEn: 'Manage', labelRu: 'Управление' },
];

export const MobileShareAccessSheet: React.FC<MobileShareAccessSheetProps> = ({
  open,
  target,
  isRu,
  liveAgents = [],
  onClose,
  onChanged,
  onExportTranscript,
}) => {
  const [shares, setShares] = useState<CentralShareGrant[]>([]);
  const [projectMembers, setProjectMembers] = useState<ProjectMember[]>([]);
  const [projectAccess, setProjectAccess] = useState<ResourceAccess | null>(null);
  const [myProjectRole, setMyProjectRole] = useState<string | null>(null);
  const [ownerLabelFromServer, setOwnerLabelFromServer] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [resendingId, setResendingId] = useState<string | null>(null);
  const [resentId, setResentId] = useState<string | null>(null);
  const [linkingId, setLinkingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [granteeKind, setGranteeKind] = useState<CentralShareGranteeKind>('user');
  const [granteeInput, setGranteeInput] = useState('');
  const [right, setRight] = useState<CentralShareRight>('view');
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const availableRights =
    target?.resourceType === 'account'
      ? RIGHT_OPTIONS.filter((o) => o.value !== 'manage')
      : RIGHT_OPTIONS;

  const loadShares = useCallback(async () => {
    if (!target?.resourceId) return;
    if (isPreviewRuntime()) {
      setShares([
        {
          id: 'shr_preview_1',
          resource_type: target.resourceType,
          resource_id: target.resourceId,
          resource_label: target.title,
          right: 'work',
          role: 'work',
          grantee_kind: 'user',
          grantee_id: 'alex@imperal.io',
          grantee_email: 'alex@imperal.io',
          grantee_label: 'Alex (Lead)',
          direction: 'outgoing',
          status: 'active',
        },
        {
          id: 'shr_preview_2',
          resource_type: target.resourceType,
          resource_id: target.resourceId,
          resource_label: target.title,
          right: 'view',
          role: 'view',
          grantee_kind: 'user',
          grantee_id: 'guest@imperal.io',
          invite_email: 'guest@imperal.io',
          grantee_label: 'guest@imperal.io',
          direction: 'outgoing',
          status: 'pending',
        },
      ]);
      if (target.resourceType === 'project') {
        setMyProjectRole('owner');
        setProjectMembers([
          {
            share_id: null,
            kind: 'user',
            label: isRu ? 'Вы (Владелец)' : 'You (Owner)',
            role: 'owner',
            status: 'active',
            is_you: true,
          },
          {
            share_id: 'shr_preview_1',
            kind: 'user',
            label: 'Alex (Lead)',
            role: 'work',
            status: 'active',
            is_you: false,
          },
          {
            share_id: 'shr_preview_2',
            kind: 'user',
            label: 'guest@imperal.io',
            role: 'view',
            status: 'pending',
            is_you: false,
          },
        ]);
      } else {
        setProjectMembers([]);
        setMyProjectRole(null);
      }
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [res, membersRes] = await Promise.all([
        api.listCentralShares({
          resource_type: target.resourceType,
          resource_id: target.resourceId,
          direction: 'all',
        }),
        target.resourceType === 'project'
          ? api.getProjectMembers(target.resourceId)
          : Promise.resolve(null),
      ]);
      if (membersRes && membersRes.ok) {
        setProjectMembers(
          membersRes.members.filter((m) => m.status !== 'revoked' && m.status !== 'expired')
        );
        setMyProjectRole(membersRes.my_role ?? null);
        setProjectAccess(membersRes.access ?? null);
        setOwnerLabelFromServer(membersRes.owner_label ?? null);
      } else {
        setProjectMembers([]);
        setMyProjectRole(null);
        setProjectAccess(null);
        setOwnerLabelFromServer(null);
      }
      if (res.ok) {
        setShares(
          res.shares.filter(
            (s) =>
              !s.revoked &&
              s.status !== 'revoked' &&
              s.status !== 'expired' &&
              s.resource_id === target.resourceId
          )
        );
      } else if (!membersRes?.ok) {
        setShares([]);
        setError(res.error || (isRu ? 'Не удалось загрузить доступы' : 'Failed to load shares'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [target?.resourceType, target?.resourceId, target?.title, isRu]);

  useEffect(() => {
    if (open && target?.resourceType === 'account') {
      setRight((cur) => (cur === 'manage' ? 'view' : cur));
    }
  }, [open, target?.resourceType]);

  useEffect(() => {
    if (open && target?.resourceId) {
      void loadShares();
    } else if (!open) {
      setError(null);
      setGranteeInput('');
      setGranteeKind('user');
      setProjectMembers([]);
      setMyProjectRole(null);
      setProjectAccess(null);
      setOwnerLabelFromServer(null);
      setResentId(null);
    }
  }, [open, target?.resourceId, loadShares]);

  const handleShareOrCopyUrl = async (id: string, url: string) => {
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('share_content', {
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

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!target?.resourceId) return;
    const cleanId = granteeInput.trim();
    if (!cleanId || creating) return;
    if (isPreviewRuntime()) {
      setShares((prev) => [
        ...prev,
        {
          id: `shr_local_${Date.now()}`,
          resource_type: target.resourceType,
          resource_id: target.resourceId,
          resource_label: target.title,
          right,
          role: right,
          grantee_kind: granteeKind,
          grantee_id: cleanId,
          grantee_label: cleanId,
          direction: 'outgoing',
          status: granteeKind === 'user' && cleanId.includes('@') ? 'pending' : 'active',
        },
      ]);
      setGranteeInput('');
      onChanged?.();
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const matchedAgent =
        granteeKind === 'agent' ? liveAgents.find((a) => a.id === cleanId) : undefined;
      const res = await api.createCentralShare({
        resource_type: target.resourceType,
        resource_id: target.resourceId,
        resource_label: target.title,
        grantee_kind: granteeKind,
        grantee_id: cleanId,
        grantee_label: matchedAgent ? resolveDesktopAgentName(matchedAgent) : cleanId,
        right,
      });
      if (res.ok) {
        setGranteeInput('');
        await loadShares();
        onChanged?.();
      } else {
        setError(res.error || (isRu ? 'Не удалось выдать доступ' : 'Failed to share'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setCreating(false);
    }
  };

  const handleRightChange = async (shareId: string, nextRight: CentralShareRight) => {
    if (isPreviewRuntime()) {
      setShares((prev) =>
        prev.map((item) =>
          item.id === shareId ? { ...item, right: nextRight, role: nextRight } : item
        )
      );
      onChanged?.();
      return;
    }
    setBusyId(shareId);
    setError(null);
    try {
      const res = await api.updateCentralShare(shareId, { right: nextRight });
      if (res.ok) {
        setShares((prev) =>
          prev.map((item) =>
            item.id === shareId ? { ...item, right: nextRight, role: nextRight } : item
          )
        );
        setProjectMembers((prev) =>
          prev.map((m) => (m.share_id === shareId ? { ...m, role: nextRight } : m))
        );
        onChanged?.();
      } else {
        setError(res.error || (isRu ? 'Не удалось изменить права' : 'Failed to update access'));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyShareLink = async (grant: CentralShareGrant) => {
    if (grant.share_url) {
      await handleShareOrCopyUrl(grant.id, grant.share_url);
      return;
    }
    if (isPreviewRuntime()) {
      await handleShareOrCopyUrl(grant.id, `https://panel.imperal.io/share/${grant.id}`);
      return;
    }
    setLinkingId(grant.id);
    setError(null);
    try {
      const res = await api.createCentralShareLink(grant.id);
      if (res.ok && res.url) {
        setShares((prev) =>
          prev.map((item) => (item.id === grant.id ? { ...item, share_url: res.url } : item))
        );
        await handleShareOrCopyUrl(grant.id, res.url);
      } else {
        setError(res.error || (isRu ? 'Не удалось получить ссылку' : 'Failed to get share link'));
      }
    } finally {
      setLinkingId(null);
    }
  };

  const handleRevoke = async (shareId: string) => {
    if (isPreviewRuntime()) {
      setShares((prev) => prev.filter((item) => item.id !== shareId));
      onChanged?.();
      return;
    }
    setBusyId(shareId);
    setError(null);
    try {
      const res = await api.revokeCentralShare(shareId);
      if (res.ok) {
        setShares((prev) => prev.filter((item) => item.id !== shareId));
        setProjectMembers((prev) => prev.filter((m) => m.share_id !== shareId));
        onChanged?.();
      } else {
        setError(res.error || (isRu ? 'Не удалось отозвать доступ' : 'Failed to revoke access'));
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleResend = async (shareId: string) => {
    if (isPreviewRuntime()) {
      setResentId(shareId);
      window.setTimeout(() => setResentId((cur) => (cur === shareId ? null : cur)), 1800);
      return;
    }
    setResendingId(shareId);
    setError(null);
    try {
      const res = await api.resendCentralShare(shareId);
      if (res.ok) {
        setResentId(shareId);
        window.setTimeout(() => setResentId((cur) => (cur === shareId ? null : cur)), 1800);
      } else {
        setError(res.error || (isRu ? 'Не удалось отправить повторно' : 'Failed to resend invite'));
      }
    } finally {
      setResendingId(null);
    }
  };

  const selectableAgents = liveAgents.filter((ag) => ag.id !== target?.resourceId);
  const useCanonicalProjectMembers =
    target?.resourceType === 'project' && projectMembers.length > 0;
  const incomingGrantForTarget = shares.find((s) => s.direction === 'incoming');
  const effectiveAccess: ResourceAccess = resolveResourceAccess({
    access:
      projectAccess ??
      target?.access ??
      incomingGrantForTarget?.access ??
      null,
    owner_id: target?.ownerId ?? incomingGrantForTarget?.owner_id ?? null,
    owner_label:
      ownerLabelFromServer ??
      target?.ownerLabel ??
      incomingGrantForTarget?.owner_label ??
      incomingGrantForTarget?.granted_by_label ??
      null,
    my_role: myProjectRole ?? target?.myRole ?? incomingGrantForTarget?.role ?? null,
    my_right: target?.myRight ?? incomingGrantForTarget?.right ?? null,
    shared: target?.shared ?? Boolean(incomingGrantForTarget),
    direction: incomingGrantForTarget ? 'incoming' : undefined,
    share_id: incomingGrantForTarget?.id ?? null,
  });
  const canManageAccess = hasCapability(effectiveAccess, 'manage_shares');
  const isSharedTarget = isSharedInResource(effectiveAccess);
  const effectiveOwnerLabel =
    effectiveAccess.owner_label || ownerLabelFromServer || target?.ownerLabel || '';
  const effectiveRoleLabel = formatAccessRoleLabel(effectiveAccess.role, isRu);
  const shareById = new Map(shares.map((s) => [s.id, s]));
  const totalVisibleMembers = useCanonicalProjectMembers ? projectMembers.length : shares.length;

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
        {!canManageAccess && (
          <div
            data-testid="mobile-share-readonly-banner"
            className="imp-share-empty px-3 py-2.5 text-xs text-muted flex flex-wrap items-center justify-between gap-2"
          >
            <span>
              {isSharedTarget && effectiveOwnerLabel
                ? isRu
                  ? `Общий доступ · Владелец: ${effectiveOwnerLabel}`
                  : `Shared resource · Owner: ${effectiveOwnerLabel}`
                : isRu
                  ? 'Управление доступом недоступно для вашей роли'
                  : 'Access management is disabled for your role'}
            </span>
            <span className="imp-mobile-status-pill imp-mobile-status-pill--muted">
              {effectiveRoleLabel}
            </span>
          </div>
        )}

        {canManageAccess && (
        <form onSubmit={(e) => void handleInvite(e)} className="imp-share-card p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-body">
              <UserPlus className="h-3.5 w-3.5 text-primary" />
              <span>{isRu ? 'Выдать доступ' : 'Grant access'}</span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant={granteeKind === 'user' ? 'primary' : 'ghost'}
                onClick={() => {
                  setGranteeKind('user');
                  setGranteeInput('');
                }}
                leading={<User className="h-3 w-3" />}
              >
                {isRu ? 'Человек' : 'Person'}
              </Button>
              <Button
                type="button"
                size="xs"
                variant={granteeKind === 'agent' ? 'primary' : 'ghost'}
                onClick={() => {
                  setGranteeKind('agent');
                  setGranteeInput('');
                }}
                leading={<Bot className="h-3 w-3" />}
              >
                {isRu ? 'Агент' : 'Agent'}
              </Button>
            </div>
          </div>

          {granteeKind === 'agent' && selectableAgents.length > 0 ? (
            <div className="space-y-1.5">
              <select
                value={granteeInput}
                onChange={(e) => setGranteeInput(e.target.value)}
                data-testid="mobile-share-agent-select"
                className="imp-share-input h-10 w-full px-3 text-sm text-body"
              >
                <option value="">
                  {isRu ? 'Выберите агента…' : 'Select an agent…'}
                </option>
                {selectableAgents.map((ag) => (
                  <option key={ag.id} value={ag.id}>
                    {resolveDesktopAgentName(ag)}
                    {ag.device ? ` · ${ag.device}` : ''}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <input
              type="text"
              value={granteeInput}
              onChange={(e) => setGranteeInput(e.target.value)}
              placeholder={
                granteeKind === 'agent'
                  ? isRu
                    ? 'ID сессии агента…'
                    : 'Agent session ID…'
                  : isRu
                    ? 'Email или user ID (imp_u_…)'
                    : 'Email or user ID (imp_u_…)'
              }
              data-testid="mobile-share-email-input"
              className="imp-share-input h-10 w-full px-3 text-sm text-body placeholder:text-muted"
            />
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {availableRights.map((opt) => (
              <Button
                key={opt.value}
                type="button"
                size="xs"
                variant={right === opt.value ? 'primary' : 'ghost'}
                onClick={() => setRight(opt.value)}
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
              disabled={!granteeInput.trim() || creating}
              data-testid="mobile-share-invite-btn"
              leading={
                creating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <UserPlus className="h-3.5 w-3.5" />
                )
              }
            >
              {isRu ? 'Выдать доступ' : 'Grant access'}
            </Button>
          </div>
        </form>
        )}

        {error && (
          <div className="imp-share-error px-3 py-2 text-xs text-danger">{error}</div>
        )}

        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted">
              <Users className="h-3.5 w-3.5" />
              <span>{isRu ? 'Кто имеет доступ' : 'Who has access'}</span>
            </span>
            <span className="text-2xs text-muted">{totalVisibleMembers}</span>
          </div>

          {loading && totalVisibleMembers === 0 ? (
            <div className="flex items-center justify-center py-6 text-xs text-muted gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{isRu ? 'Загружаю доступы…' : 'Loading access…'}</span>
            </div>
          ) : totalVisibleMembers === 0 ? (
            <div className="imp-share-empty px-3 py-4 text-center text-xs text-muted">
              {isRu ? 'Пока ни с кем не расшарено' : 'Not shared with anyone yet'}
            </div>
          ) : useCanonicalProjectMembers ? (
            <div className="space-y-2">
              {projectMembers.map((member, idx) => {
                const grant = member.share_id ? shareById.get(member.share_id) : undefined;
                const canEditMember =
                  canManageAccess &&
                  Boolean(member.share_id) &&
                  member.role !== 'owner' &&
                  !member.is_you &&
                  (!grant || grant.direction !== 'incoming');
                const shareId = member.share_id || '';
                const isBusy = Boolean(shareId) && busyId === shareId;
                const isResending = Boolean(shareId) && resendingId === shareId;
                const isLinking = Boolean(shareId) && linkingId === shareId;
                const isPending = member.status === 'pending';
                const currentRole = member.role || 'view';
                const memberSurfaces = Array.isArray(member.surfaces)
                  ? member.surfaces
                      .map((s) => formatSurfaceBadge(s, isRu))
                      .filter((s, i, arr) => Boolean(s) && arr.indexOf(s) === i)
                  : [];
                const roleLabel = formatAccessRoleLabel(currentRole, isRu);
                return (
                  <div
                    key={member.share_id || member.user_id || `${member.kind}_${member.label}_${idx}`}
                    data-testid={`mobile-project-member-row-${member.share_id || idx}`}
                    className="imp-share-row px-3 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {typeof member.online === 'boolean' && (
                          <span
                            aria-label={member.online ? (isRu ? 'В сети' : 'Online') : (isRu ? 'Не в сети' : 'Offline')}
                            className={`h-2 w-2 shrink-0 ${
                              member.online ? 'imp-presence-dot--online' : 'imp-presence-dot--offline'
                            }`}
                          />
                        )}
                        {member.kind === 'agent' ? (
                          <Bot className="h-3.5 w-3.5 shrink-0 text-primary" />
                        ) : (
                          <User className="h-3.5 w-3.5 shrink-0 text-muted" />
                        )}
                        <span className="truncate text-sm font-medium text-body">{member.label}</span>
                        {member.is_you && (
                          <span className="shrink-0 text-2xs text-muted">
                            {isRu ? '(вы)' : '(you)'}
                          </span>
                        )}
                        {isPending && (
                          <span className="inline-flex items-center gap-0.5 shrink-0 text-2xs font-medium text-warning">
                            <Clock className="h-3 w-3" />
                            <span>{isRu ? 'Ожидает' : 'Pending'}</span>
                          </span>
                        )}
                      </div>
                      {memberSurfaces.length > 0 && (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {memberSurfaces.map((surfLabel) => (
                            <span
                              key={surfLabel}
                              className="imp-mobile-status-pill imp-mobile-status-pill--muted imp-cowork-meta"
                            >
                              {surfLabel}
                            </span>
                          ))}
                        </div>
                      )}
                      {canEditMember ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {availableRights.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRightChange(shareId, opt.value)}
                              className={`imp-share-role-pill px-1.5 py-0.5 text-2xs font-medium transition-colors ${
                                currentRole === opt.value
                                  ? 'imp-share-role-pill--active text-primary'
                                  : 'text-muted hover:text-body'
                              }`}
                            >
                              {isRu ? opt.labelRu : opt.labelEn}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="mt-1 text-2xs text-muted">{roleLabel}</div>
                      )}
                    </div>

                    {canEditMember && (
                      <div className="flex items-center gap-1 shrink-0">
                        {isPending && (
                          <IconButton
                            size="sm"
                            disabled={isResending}
                            label={isRu ? 'Отправить приглашение повторно' : 'Resend invite'}
                            onClick={() => void handleResend(shareId)}
                            icon={
                              isResending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : resentId === shareId ? (
                                <Check className="h-3.5 w-3.5 text-success" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )
                            }
                          />
                        )}
                        {member.kind === 'user' && grant && (
                          <IconButton
                            size="sm"
                            disabled={isLinking}
                            label={isRu ? 'Ссылка на приглашение' : 'Share link'}
                            onClick={() => void handleCopyShareLink(grant)}
                            icon={
                              isLinking ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : copiedId === grant.id ? (
                                <Check className="h-3.5 w-3.5 text-success" />
                              ) : grant.share_url ? (
                                <Copy className="h-3.5 w-3.5" />
                              ) : (
                                <Link2 className="h-3.5 w-3.5" />
                              )
                            }
                          />
                        )}
                        <IconButton
                          size="sm"
                          disabled={isBusy}
                          label={
                            isPending
                              ? isRu
                                ? 'Отменить приглашение'
                                : 'Cancel invitation'
                              : isRu
                                ? 'Отозвать доступ'
                                : 'Revoke access'
                          }
                          onClick={() => void handleRevoke(shareId)}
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
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {shares.map((grant) => {
                const isIncoming = grant.direction === 'incoming';
                const canEditGrant = canManageAccess && !isIncoming;
                const label = isIncoming
                  ? grant.owner_label ||
                    grant.granted_by_label ||
                    grant.granted_by ||
                    grant.grantee_label ||
                    grant.id
                  : grant.grantee_label ||
                    grant.invite_email ||
                    grant.grantee_email ||
                    grant.grantee_id ||
                    grant.id;
                const isBusy = busyId === grant.id;
                const isResending = resendingId === grant.id;
                const isLinking = linkingId === grant.id;
                const isPending = grant.status === 'pending';
                const currentRight = grant.right || 'view';
                const grantRoleLabel = formatAccessRoleLabel(grant.role || currentRight, isRu);
                return (
                  <div
                    key={grant.id}
                    data-testid={`mobile-share-row-${grant.id}`}
                    className="imp-share-row px-3 py-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        {grant.grantee_kind === 'agent' ? (
                          <Bot className="h-3.5 w-3.5 shrink-0 text-primary" />
                        ) : (
                          <User className="h-3.5 w-3.5 shrink-0 text-muted" />
                        )}
                        <span className="truncate text-sm font-medium text-body">{label}</span>
                        {isPending && (
                          <span className="inline-flex items-center gap-0.5 shrink-0 text-2xs font-medium text-warning">
                            <Clock className="h-3 w-3" />
                            <span>{isRu ? 'Ожидает' : 'Pending'}</span>
                          </span>
                        )}
                        {isIncoming && (
                          <span className="shrink-0 text-2xs text-muted">
                            {isRu ? '(входящий)' : '(shared with you)'}
                          </span>
                        )}
                      </div>
                      {canEditGrant ? (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {availableRights.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRightChange(grant.id, opt.value)}
                              className={`imp-share-role-pill px-1.5 py-0.5 text-2xs font-medium transition-colors ${
                                currentRight === opt.value
                                  ? 'imp-share-role-pill--active text-primary'
                                  : 'text-muted hover:text-body'
                              }`}
                            >
                              {isRu ? opt.labelRu : opt.labelEn}
                            </button>
                          ))}
                        </div>
                      ) : (
                        <div className="mt-1 text-2xs text-muted">{grantRoleLabel}</div>
                      )}
                    </div>

                    {canEditGrant && (
                      <div className="flex items-center gap-1 shrink-0">
                        {isPending && (
                          <IconButton
                            size="sm"
                            disabled={isResending}
                            label={isRu ? 'Отправить приглашение повторно' : 'Resend invite'}
                            onClick={() => void handleResend(grant.id)}
                            icon={
                              isResending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : resentId === grant.id ? (
                                <Check className="h-3.5 w-3.5 text-success" />
                              ) : (
                                <RefreshCw className="h-3.5 w-3.5" />
                              )
                            }
                          />
                        )}
                        {grant.grantee_kind === 'user' && (
                          <IconButton
                            size="sm"
                            disabled={isLinking}
                            label={isRu ? 'Ссылка на приглашение' : 'Share link'}
                            onClick={() => void handleCopyShareLink(grant)}
                            icon={
                              isLinking ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : copiedId === grant.id ? (
                                <Check className="h-3.5 w-3.5 text-success" />
                              ) : grant.share_url ? (
                                <Copy className="h-3.5 w-3.5" />
                              ) : (
                                <Link2 className="h-3.5 w-3.5" />
                              )
                            }
                          />
                        )}
                        <IconButton
                          size="sm"
                          disabled={isBusy}
                          label={
                            isPending
                              ? isRu
                                ? 'Отменить приглашение'
                                : 'Cancel invitation'
                              : isRu
                                ? 'Отозвать доступ'
                                : 'Revoke access'
                          }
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
                    )}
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
