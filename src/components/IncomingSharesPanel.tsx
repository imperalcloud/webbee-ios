import React, { useState } from 'react';
import { Bot, Check, FileText, Folder, MessageSquare, Share2, User, X } from 'lucide-react';
import { Button } from '@imperal/ui-kit/controls';
import type { CloudShareRecord } from '@imperal/ui-kit/work';
import { tx, txOr } from '../lib/i18n';

export type IncomingShareEntry = Omit<CloudShareRecord, 'resource_type'> & {
  resource_type: CloudShareRecord['resource_type'] | 'file';
  owner_label?: string | null;
};

export interface IncomingSharesPanelProps {
  shares: IncomingShareEntry[];
  busyShareId?: string | null;
  compact?: boolean;
  onAccept: (shareId: string) => Promise<{ ok: boolean; error?: string | null }>;
  onDecline: (shareId: string) => Promise<{ ok: boolean; error?: string | null }>;
}

function resourceIcon(type: IncomingShareEntry['resource_type']): React.ReactNode {
  switch (type) {
    case 'project':
      return <Folder className="h-3.5 w-3.5 shrink-0" />;
    case 'agent':
      return <Bot className="h-3.5 w-3.5 shrink-0" />;
    case 'account':
      return <User className="h-3.5 w-3.5 shrink-0" />;
    case 'file':
      return <FileText className="h-3.5 w-3.5 shrink-0" />;
    default:
      return <MessageSquare className="h-3.5 w-3.5 shrink-0" />;
  }
}

function resourceKindLabel(type: IncomingShareEntry['resource_type']): string {
  switch (type) {
    case 'project':
      return tx('shareModal.project');
    case 'agent':
      return tx('shareModal.agent');
    case 'account':
      return tx('shareModal.account');
    case 'file':
      return txOr('shareModal.file', 'File');
    default:
      return tx('shareModal.chat_history');
  }
}

/**
 * Incoming pending share invitations rendered inside Security Center.
 * Backed by GET /v1/shares?direction=incoming and POST /v1/shares/{id}/accept|decline.
 */
export const IncomingSharesPanel: React.FC<IncomingSharesPanelProps> = ({
  shares,
  busyShareId = null,
  compact = false,
  onAccept,
  onDecline,
}) => {
  const [errorById, setErrorById] = useState<Record<string, string>>({});

  if (shares.length === 0) return null;

  const handleDecision = async (shareId: string, action: 'accept' | 'decline') => {
    setErrorById((prev) => {
      const next = { ...prev };
      delete next[shareId];
      return next;
    });
    const res = action === 'accept' ? await onAccept(shareId) : await onDecline(shareId);
    if (!res.ok && res.error) {
      setErrorById((prev) => ({ ...prev, [shareId]: res.error || '' }));
    }
  };

  return (
    <section
      data-testid="security-incoming-shares"
      className={`flex flex-col gap-2 ${compact ? 'mb-2.5 pb-2.5 border-b divide-hairline' : 'mb-3'}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-muted">
          <Share2 className="h-3.5 w-3.5 shrink-0" />
          <span>{tx('securityShares.heading')}</span>
        </span>
        <span className="text-2xs font-mono text-muted">{shares.length}</span>
      </div>

      <div className="flex flex-col gap-1.5">
        {shares.map((share) => {
          const busy = busyShareId === share.id;
          const from =
            share.owner_label ||
            share.granted_by_label ||
            share.granted_by ||
            tx('securityShares.someone');
          const rightLabel = txOr(`access.right.${share.right}`, share.right);
          const err = errorById[share.id];
          return (
            <div
              key={share.id}
              data-testid={`incoming-share-card-${share.id}`}
              className="incoming-share-card p-2.5 flex flex-col gap-2 text-xs"
            >
              <div className="flex items-start gap-2 min-w-0">
                <span className="h-7 w-7 surface border flex items-center justify-center shrink-0 text-body">
                  {resourceIcon(share.resource_type)}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-semibold text-body truncate">
                      {share.resource_label || share.resource_id}
                    </span>
                    <span className="text-2xs px-1.5 py-0.5 surface border text-muted shrink-0">
                      {resourceKindLabel(share.resource_type)}
                    </span>
                  </div>
                  <div className="text-2xs text-muted mt-0.5 leading-snug">
                    {tx('securityShares.invited_by', { who: from, right: rightLabel })}
                  </div>
                </div>
              </div>

              {err && <div className="text-2xs text-danger">{err}</div>}

              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  variant="primary"
                  disabled={busy}
                  data-testid={`incoming-share-accept-${share.id}`}
                  onClick={() => void handleDecision(share.id, 'accept')}
                  className="flex-1 border"
                >
                  <Check className="h-3 w-3 shrink-0" />
                  <span>{tx('securityShares.accept')}</span>
                </Button>
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={busy}
                  data-testid={`incoming-share-decline-${share.id}`}
                  onClick={() => void handleDecision(share.id, 'decline')}
                  className="flex-1"
                >
                  <X className="h-3 w-3 shrink-0" />
                  <span>{tx('securityShares.decline')}</span>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
