import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  Check,
  Coins,
  Loader2,
  RefreshCw,
  Share2,
  Trash2,
  User,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import { api } from '../lib/api';
import { isPreviewRuntime } from '../lib/ui-helpers';
import type {
  CentralShareGrant,
  CentralShareGranteeKind,
  CentralShareRight,
} from '../types';

export interface AccountSharingCardProps {
  userId: string;
  userLabel?: string;
  isRu: boolean;
}

type AccountShareScope = 'conversation' | 'project' | 'agent' | 'file';

const ALL_SCOPES: Array<{ id: AccountShareScope; labelEn: string; labelRu: string }> = [
  { id: 'conversation', labelEn: 'Chats', labelRu: 'Чаты' },
  { id: 'project', labelEn: 'Projects', labelRu: 'Проекты' },
  { id: 'agent', labelEn: 'Agents', labelRu: 'Агенты' },
  { id: 'file', labelEn: 'Files', labelRu: 'Файлы' },
];

const RIGHT_OPTIONS: Array<{ value: CentralShareRight; labelEn: string; labelRu: string }> = [
  { value: 'view', labelEn: 'View', labelRu: 'Просмотр' },
  { value: 'work', labelEn: 'Work', labelRu: 'Работа' },
  { value: 'decide', labelEn: 'Decide', labelRu: 'Решения' },
  { value: 'manage', labelEn: 'Manage', labelRu: 'Управление' },
];

const PREVIEW_ACCOUNT_SHARES: CentralShareGrant[] = [
  {
    id: 'shr_acc_preview_1',
    resource_type: 'account',
    resource_id: 'imp_u_preview',
    right: 'work',
    role: 'editor',
    grantee_kind: 'user',
    grantee_id: 'teammate@imperal.io',
    grantee_label: 'Alex',
    status: 'active',
    direction: 'outgoing',
    constraints: {
      scopes: ['project', 'conversation', 'file'],
      monthly_token_budget: 250000,
    },
  },
];

export const AccountSharingCard: React.FC<AccountSharingCardProps> = ({
  userId,
  userLabel,
  isRu,
}) => {
  const [shares, setShares] = useState<CentralShareGrant[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [granteeKind, setGranteeKind] = useState<CentralShareGranteeKind>('user');
  const [granteeId, setGranteeId] = useState('');
  const [right, setRight] = useState<CentralShareRight>('work');
  const [scopes, setScopes] = useState<AccountShareScope[]>([
    'conversation',
    'project',
    'agent',
    'file',
  ]);
  const [monthlyBudgetInput, setMonthlyBudgetInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAccountShares = useCallback(async () => {
    if (!userId) return;
    if (isPreviewRuntime()) {
      setShares(PREVIEW_ACCOUNT_SHARES);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.listCentralShares({
        direction: 'outgoing',
        resource_type: 'account',
        resource_id: userId,
      });
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось загрузить доступы аккаунта' : 'Failed to load account shares'));
        return;
      }
      setShares(res.shares.filter((s) => !s.revoked && s.status !== 'revoked'));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [userId, isRu]);

  useEffect(() => {
    void loadAccountShares();
  }, [loadAccountShares]);

  const toggleScope = (scope: AccountShareScope) => {
    setScopes((prev) => {
      if (prev.includes(scope)) {
        if (prev.length === 1) return prev; // Keep at least one scope selected
        return prev.filter((s) => s !== scope);
      }
      return [...prev, scope];
    });
  };

  const handleGrant = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetId = granteeId.trim();
    if (!targetId || submitting || !userId) return;
    setSubmitting(true);
    setError(null);
    setFeedback(null);

    const parsedBudget = monthlyBudgetInput.trim() ? Number(monthlyBudgetInput.trim()) : undefined;
    const constraints: Record<string, unknown> = {
      scopes: [...scopes],
    };
    if (typeof parsedBudget === 'number' && Number.isFinite(parsedBudget) && parsedBudget > 0) {
      constraints.monthly_token_budget = Math.floor(parsedBudget);
    }

    try {
      if (isPreviewRuntime()) {
        setShares((prev) => [
          {
            id: `shr_acc_${Date.now()}`,
            resource_type: 'account',
            resource_id: userId,
            right,
            role: right,
            grantee_kind: granteeKind,
            grantee_id: targetId,
            grantee_label: targetId,
            status: 'pending',
            direction: 'outgoing',
            constraints,
          },
          ...prev,
        ]);
        setGranteeId('');
        setMonthlyBudgetInput('');
        setFeedback(isRu ? 'Доступ к аккаунту выдан' : 'Account access granted');
        return;
      }

      const res = await api.createCentralShare({
        resource_type: 'account',
        resource_id: userId,
        resource_label: userLabel || userId,
        grantee_kind: granteeKind,
        grantee_id: targetId,
        right,
        constraints,
      });
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось выдать доступ' : 'Failed to grant account access'));
        return;
      }
      setGranteeId('');
      setMonthlyBudgetInput('');
      setFeedback(isRu ? 'Приглашение отправлено' : 'Invitation sent');
      await loadAccountShares();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleUpdateRight = async (shareId: string, nextRight: CentralShareRight) => {
    setBusyId(shareId);
    setError(null);
    try {
      if (isPreviewRuntime()) {
        setShares((prev) => prev.map((s) => (s.id === shareId ? { ...s, right: nextRight } : s)));
        return;
      }
      const res = await api.updateCentralShare(shareId, { right: nextRight });
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось обновить право' : 'Failed to update right'));
        return;
      }
      setShares((prev) => prev.map((s) => (s.id === shareId ? { ...s, right: nextRight } : s)));
    } finally {
      setBusyId(null);
    }
  };

  const handleResend = async (shareId: string) => {
    setBusyId(shareId);
    setError(null);
    setFeedback(null);
    try {
      const res = await api.resendCentralShare(shareId);
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось отправить повторно' : 'Failed to resend invite'));
        return;
      }
      setFeedback(isRu ? 'Приглашение отправлено повторно' : 'Invitation resent');
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (shareId: string) => {
    setBusyId(shareId);
    setError(null);
    try {
      if (isPreviewRuntime()) {
        setShares((prev) => prev.filter((s) => s.id !== shareId));
        return;
      }
      const res = await api.revokeCentralShare(shareId);
      if (!res.ok) {
        setError(res.error || (isRu ? 'Не удалось отозвать доступ' : 'Failed to revoke access'));
        return;
      }
      setShares((prev) => prev.filter((s) => s.id !== shareId));
      setFeedback(isRu ? 'Доступ отозван' : 'Access revoked');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="surface border p-5 flex flex-col gap-4" data-testid="account-sharing-card">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary shrink-0" />
            <h3 className="text-sm font-semibold text-body">
              {isRu ? 'Совместный доступ к аккаунту' : 'Account Sharing'}
            </h3>
          </div>
          <p className="text-xs text-muted mt-1 leading-relaxed">
            {isRu
              ? 'Делитесь выбранными областями аккаунта с коллегами или агентами с едиными правами (Просмотр / Работа / Решения / Управление) и месячным лимитом токенов.'
              : 'Share selected account scopes with teammates or agents using canonical rights (View / Work / Decide / Manage) and an optional monthly token budget.'}
          </p>
        </div>
        <Button size="xs" variant="ghost" onClick={() => void loadAccountShares()} disabled={loading}>
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
        </Button>
      </div>

      <form onSubmit={handleGrant} className="p-3 flex flex-col gap-3 imp-accshare-panel">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setGranteeKind('user')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors ${
              granteeKind === 'user'
                ? 'text-primary imp-accshare-seg--active'
                : 'text-muted imp-accshare-seg'
            }`}
          >
            <User className="h-3.5 w-3.5" />
            <span>{isRu ? 'Человек' : 'Person'}</span>
          </button>
          <button
            type="button"
            onClick={() => setGranteeKind('agent')}
            className={`flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium transition-colors ${
              granteeKind === 'agent'
                ? 'text-primary imp-accshare-seg--active'
                : 'text-muted imp-accshare-seg'
            }`}
          >
            <Bot className="h-3.5 w-3.5" />
            <span>{isRu ? 'Агент' : 'Agent'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            value={granteeId}
            onChange={(e) => setGranteeId(e.target.value)}
            data-testid="account-share-grantee-input"
            placeholder={
              granteeKind === 'user'
                ? isRu
                  ? 'Email или imp_u_...'
                  : 'Email or imp_u_...'
                : isRu
                  ? 'ID сессии агента'
                  : 'Agent session ID'
            }
            className="w-full px-2.5 py-1.5 text-xs text-body outline-none imp-accshare-input"
          />
          <select
            value={right}
            onChange={(e) => setRight(e.target.value as CentralShareRight)}
            data-testid="account-share-right-select"
            className="w-full px-2.5 py-1.5 text-xs text-body outline-none imp-accshare-input"
          >
            {RIGHT_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {isRu ? opt.labelRu : opt.labelEn}
              </option>
            ))}
          </select>
        </div>

        <div>
          <div className="font-semibold uppercase tracking-wider text-muted mb-1.5 imp-cowork-meta">
            {isRu ? 'Области доступа (scopes)' : 'Allowed scopes'}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {ALL_SCOPES.map((sc) => {
              const active = scopes.includes(sc.id);
              return (
                <button
                  key={sc.id}
                  type="button"
                  data-testid={`account-share-scope-${sc.id}`}
                  onClick={() => toggleScope(sc.id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 font-medium transition-colors ${
                    active
                      ? 'text-primary imp-accshare-pill--active'
                      : 'text-muted imp-accshare-pill'
                  }`}
                >
                  {active && <Check className="h-3 w-3" />}
                  <span>{isRu ? sc.labelRu : sc.labelEn}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Coins className="h-3.5 w-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="number"
              min={0}
              step={1000}
              value={monthlyBudgetInput}
              onChange={(e) => setMonthlyBudgetInput(e.target.value)}
              data-testid="account-share-budget-input"
              placeholder={isRu ? 'Месячный бюджет токенов (опц.)' : 'Monthly token budget (optional)'}
              className="w-full pl-8 pr-2.5 py-1.5 text-xs text-body outline-none imp-accshare-input"
            />
          </div>
          <Button
            type="submit"
            size="xs"
            variant="primary"
            disabled={submitting || !granteeId.trim()}
            data-testid="account-share-submit"
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <UserPlus className="h-3.5 w-3.5" />}
            <span>{isRu ? 'Выдать' : 'Grant'}</span>
          </Button>
        </div>
      </form>

      {error && (
        <div className="px-3 py-2 text-xs text-danger imp-accshare-alert--danger">
          {error}
        </div>
      )}
      {feedback && (
        <div className="px-3 py-2 text-xs text-primary imp-accshare-alert--info">
          {feedback}
        </div>
      )}

      {loading && shares.length === 0 ? (
        <div className="flex items-center justify-center py-4 text-xs text-muted gap-2">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          <span>{isRu ? 'Загрузка…' : 'Loading…'}</span>
        </div>
      ) : shares.length === 0 ? (
        <div className="p-3 text-xs text-muted flex items-center gap-2 imp-accshare-empty">
          <Share2 className="h-3.5 w-3.5 shrink-0 opacity-60" />
          <span>{isRu ? 'Доступ к аккаунту никому не выдан.' : 'Account is not shared with anyone yet.'}</span>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {shares.map((grant) => {
            const busy = busyId === grant.id;
            const c = (grant.constraints || {}) as {
              scopes?: string[];
              monthly_token_budget?: number;
            };
            const grantScopes = Array.isArray(c.scopes) ? c.scopes : [];
            const budget = typeof c.monthly_token_budget === 'number' ? c.monthly_token_budget : null;
            return (
              <div
                key={grant.id}
                data-testid={`account-share-row-${grant.id}`}
                className="px-3 py-2.5 flex flex-col gap-1.5 imp-accshare-panel"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {grant.grantee_kind === 'agent' ? (
                      <Bot className="h-3.5 w-3.5 text-primary shrink-0" />
                    ) : (
                      <User className="h-3.5 w-3.5 text-muted shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-body truncate">
                        {grant.grantee_label || grant.grantee_id || grant.invite_email || grant.id}
                      </div>
                      <div className="text-muted flex flex-wrap items-center gap-1.5 imp-cowork-meta">
                        {grant.status === 'pending' && (
                          <span className="text-warning font-medium">
                            {isRu ? 'Ожидает подтверждения' : 'Pending invite'}
                          </span>
                        )}
                        {grantScopes.length > 0 && <span>{grantScopes.join(', ')}</span>}
                        {budget !== null && (
                          <span>
                            · {budget.toLocaleString()} {isRu ? 'ток./мес' : 'tok/mo'}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <select
                      value={grant.right}
                      disabled={busy}
                      onChange={(e) => void handleUpdateRight(grant.id, e.target.value as CentralShareRight)}
                      className="px-1.5 py-1 text-body outline-none imp-accshare-select-sm"
                    >
                      {RIGHT_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {isRu ? opt.labelRu : opt.labelEn}
                        </option>
                      ))}
                    </select>
                    {grant.status === 'pending' && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        title={isRu ? 'Отправить приглашение повторно' : 'Resend invite'}
                        onClick={() => void handleResend(grant.id)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      title={isRu ? 'Отозвать доступ' : 'Revoke access'}
                      onClick={() => void handleRevoke(grant.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-danger" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
