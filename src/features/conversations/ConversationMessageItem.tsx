import React from 'react';
import { ChevronRight, Paperclip, Share2, Wrench, Zap } from 'lucide-react';
import {
  AgentMessageCard,
  ChatAttachmentChips,
  ChatBubble,
  ChatFeedItemWrapper,
  isAgentMessage,
  splitLocalFolderNote,
  type ChatAttachmentChipItem,
  type ChatMessageSurface,
} from '@imperal/ui-kit/work';
import { formatIsoShort, UiMarkdown } from '../../lib/ui-helpers';
import { chargedLineOf } from '../../lib/turnUsage';
import {
  extractPersistedMessageActivity,
  mergeActivityEntries,
  type ActivityGroupEntry,
} from '../../lib/turnActivity';
import type { CoalescedFeedMessage } from '../../lib/remoteAgentMessages';
import type { ConversationMessage } from '../../types';
import { GuideMessageBubble, TurnActivityBlock } from './TurnActivityBlock';
import {
  getBubbleRadius,
  getChannelLabel,
  getGroupPosition,
  resolveMessageAuthorLabel,
  type NextStepChip,
  type TurnActionItem,
} from './conversationHelpers';

export interface ConversationMessageItemProps {
  coalesced: CoalescedFeedMessage;
  idx: number;
  coalescedMessages: ConversationMessage[];
  lastUserOrAsstId: string | null;
  sending: boolean;
  isRu: boolean;
  isSharedThread: boolean;
  speakingMsgId: string | null;
  turnActivityByMsgId: Record<string, ActivityGroupEntry[]>;
  lastTurnActions: TurnActionItem[];
  activityExpanded: boolean;
  onToggleActivityExpanded: () => void;
  latestChips: NextStepChip[];
  speakLabel: string;
  onSpeakMessage: (msgId: string, content: string) => void;
  onShareMessage: (msg: ConversationMessage) => void;
  onSendChip: (sendText: string) => void;
}

export const ConversationMessageItem: React.FC<ConversationMessageItemProps> = ({
  coalesced,
  idx,
  coalescedMessages,
  lastUserOrAsstId,
  sending,
  isRu,
  isSharedThread,
  speakingMsgId,
  turnActivityByMsgId,
  lastTurnActions,
  activityExpanded,
  onToggleActivityExpanded,
  latestChips,
  speakLabel,
  onSpeakMessage,
  onShareMessage,
  onSendChip,
}) => {
  const m = coalesced.message;
  const isUser = m.role === 'user';
  const isAssistant = !isUser;
  const pos = getGroupPosition(coalescedMessages, idx);
  const showAvatar = isAssistant && (pos === 'last' || pos === 'single');
  const showTimestamp = pos === 'last' || pos === 'single';
  const radius = getBubbleRadius(isUser ? 'user' : 'assistant', pos);
  const gap = pos === 'first' || pos === 'single' ? 'mt-2' : 'mt-0.5';
  const time = m.created_at ? formatIsoShort(m.created_at) : '';
  const isLastMessage = m.id === lastUserOrAsstId && isAssistant && !sending;

  if (isAgentMessage(m.content, m.surface)) {
    return (
      <ChatFeedItemWrapper key={m.id || `msg_${idx}`}>
        <AgentMessageCard content={m.content || ''} time={time} />
      </ChatFeedItemWrapper>
    );
  }

  const persistedEntries = isAssistant ? extractPersistedMessageActivity(m) : [];
  const savedEntries = isAssistant
    ? mergeActivityEntries(
        m.id ? turnActivityByMsgId[m.id] : undefined,
        persistedEntries
      )
    : [];
  const displayContent = isAssistant ? coalesced.cleanText : m.content || '';
  const guideEntries = savedEntries.filter((e) => e.kind === 'guide' && e.text?.trim());
  const baseSteps = savedEntries.filter((e) => e.kind !== 'guide');
  const stepEntries =
    isAssistant && coalesced.steps.length > 0
      ? mergeActivityEntries(baseSteps, coalesced.steps)
      : baseSteps;

  if (coalesced.technicalOnly && stepEntries.length === 0 && guideEntries.length === 0) {
    return null;
  }
  if (
    isAssistant &&
    !displayContent.trim() &&
    stepEntries.length === 0 &&
    guideEntries.length === 0 &&
    !(Array.isArray(m.attachments) && m.attachments.length > 0)
  ) {
    return null;
  }

  const attachmentItems: ChatAttachmentChipItem[] = Array.isArray(m.attachments)
    ? m.attachments.map((att, aIdx) => ({
        id: `${att.file_id || att.name}_${aIdx}`,
        name: att.name,
        icon: <Paperclip className="h-3 w-3 shrink-0" />,
      }))
    : [];

  const userSplit = isUser ? splitLocalFolderNote(m.content || '') : null;
  const userCustomContent =
    isUser && userSplit?.folder ? (
      <div className="flex flex-col gap-1.5 min-w-0">
        <div className="imp-user-folder-chip">📁 {userSplit.folder}</div>
        {userSplit.text.trim().length > 0 && (
          <div className="imp-user-markdown">
            <UiMarkdown content={userSplit.text} />
          </div>
        )}
      </div>
    ) : undefined;

  const hasMergedActivity =
    isAssistant &&
    ((m.id && (turnActivityByMsgId[m.id]?.length ?? 0) > 0) || persistedEntries.length > 0);
  const showLegacyActions =
    isAssistant && !hasMergedActivity && isLastMessage && lastTurnActions.length > 0;

  const extraNode =
    attachmentItems.length > 0 || showLegacyActions ? (
      <>
        {attachmentItems.length > 0 && (
          <ChatAttachmentChips items={attachmentItems} align={isUser ? 'end' : 'start'} />
        )}
        {showLegacyActions && (
          <div className="mt-1.5 pt-1 imp-legacy-actions-sep">
            <button
              type="button"
              onClick={onToggleActivityExpanded}
              className="inline-flex items-center gap-1 text-xs text-muted hover:text-body transition-colors"
            >
              <Zap className="h-3 w-3 text-warning" />
              <span>
                {lastTurnActions.length}{' '}
                {isRu
                  ? lastTurnActions.length === 1
                    ? 'действие'
                    : 'действия'
                  : lastTurnActions.length === 1
                    ? 'action'
                    : 'actions'}
              </span>
              <ChevronRight
                className={`h-3 w-3 transition-transform ${
                  activityExpanded ? 'rotate-90' : ''
                }`}
              />
            </button>
            {activityExpanded && (
              <div className="mt-1.5 pl-2 imp-legacy-actions-list flex flex-wrap gap-1.5">
                {lastTurnActions.map((act) => (
                  <span
                    key={act.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-2xs font-mono text-muted imp-cowork-pill"
                  >
                    <Wrench className="h-2.5 w-2.5 text-primary" />
                    <span>{act.tool}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </>
    ) : undefined;

  const usageLine = isAssistant
    ? chargedLineOf(m as unknown as Parameters<typeof chargedLineOf>[0], isRu)
    : null;
  const authorLabel = isSharedThread ? resolveMessageAuthorLabel(m) : undefined;
  const surfaceBadge = m.surface ? (m.surface as ChatMessageSurface) : undefined;

  const footerNode =
    showTimestamp || usageLine || isAssistant || (isLastMessage && latestChips.length > 0) ? (
      <div className="flex flex-col gap-1.5 min-w-0">
        {(showTimestamp || usageLine || isAssistant) && (
          <div
            className={`flex flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-subtle ${
              isUser ? 'justify-end' : 'justify-start'
            }`}
          >
            {showTimestamp && m.surface && (
              <span>{getChannelLabel({ surface: m.surface }, isRu)}</span>
            )}
            {showTimestamp && m.surface && time && <span>·</span>}
            {showTimestamp && time && <span className="tabular-nums">{time}</span>}
            {usageLine && (
              <span
                data-testid="turn-charged-usage"
                className="tabular-nums text-subtle"
                title={isRu ? 'Ход по записям списания' : 'This turn as charged'}
              >
                · {usageLine}
              </span>
            )}
            {isAssistant && (
              <button
                type="button"
                onClick={() => onShareMessage(m)}
                className="inline-flex items-center gap-1 text-muted hover:text-body transition-colors"
                title={isRu ? 'Поделиться' : 'Share'}
                aria-label={isRu ? 'Поделиться' : 'Share'}
              >
                <Share2 className="h-3 w-3" />
              </button>
            )}
          </div>
        )}
        {isLastMessage && latestChips.length > 0 && (
          <div
            data-testid="hub-suggested-chips"
            className="flex flex-wrap gap-1.5"
            role="group"
            aria-label={isRu ? 'Быстрые ответы' : 'Suggested replies'}
          >
            {latestChips.map((chip, cIdx) => (
              <button
                key={`${chip.label}-${cIdx}`}
                type="button"
                onClick={() => onSendChip(chip.send)}
                className="chip inline-flex items-center gap-1.5 px-3 py-1 text-xs text-body transition-all active:scale-95"
              >
                {chip.n !== null && (
                  <span
                    data-step-badge
                    aria-hidden="true"
                    className="badge badge-primary inline-flex items-center justify-center w-4 h-4 p-0 text-2xs font-semibold"
                  >
                    {chip.n}
                  </span>
                )}
                <span>{chip.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    ) : undefined;

  return (
    <ChatFeedItemWrapper key={m.id || `msg_${idx}`}>
      {isAssistant && guideEntries.length > 0 && (
        <div className="flex flex-col gap-1.5 mb-1.5" data-testid="hub-guide-stream">
          {guideEntries.map((g) => (
            <GuideMessageBubble
              key={g.id}
              text={g.text || ''}
              isRu={isRu}
              phase={g.phase || g.guideKind}
            />
          ))}
        </div>
      )}
      <ChatBubble
        role={isUser ? 'user' : 'assistant'}
        content={isUser ? userSplit?.text || m.content || '' : displayContent}
        userContent={userCustomContent}
        radiusClass={radius}
        showAvatar={showAvatar}
        gapClass={isAssistant && guideEntries.length > 0 ? 'mt-1' : gap}
        speaking={isAssistant && speakingMsgId === m.id}
        onSpeak={
          isAssistant ? () => onSpeakMessage(m.id, displayContent || m.content || '') : undefined
        }
        speakLabel={speakLabel}
        authorLabel={authorLabel}
        surfaceBadge={isSharedThread ? surfaceBadge : undefined}
        above={
          isAssistant && stepEntries.length > 0 ? (
            <TurnActivityBlock entries={stepEntries} isRu={isRu} live={false} />
          ) : undefined
        }
        extra={extraNode}
        footer={footerNode}
        isLast={isLastMessage}
      />
    </ChatFeedItemWrapper>
  );
};
