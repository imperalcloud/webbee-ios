import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, FileText, MessageSquareText, Share2, Sparkles } from 'lucide-react';
import { MobileSheet } from '../mobile/MobileSheet';
import {
  formatConversationWithMode,
  shareTextContent,
  type ShareFormat,
  type ShareResult,
} from '../../lib/shareChat';
import type { ConversationMessage } from '../../types';

export interface ShareChatSheetProps {
  open: boolean;
  title: string;
  messages: ConversationMessage[];
  loading?: boolean;
  isRu: boolean;
  onClose: () => void;
  onShared?: (result: ShareResult) => void;
}

export const ShareChatSheet: React.FC<ShareChatSheetProps> = ({
  open,
  title,
  messages,
  loading = false,
  isRu,
  onClose,
  onShared,
}) => {
  const [format, setFormat] = useState<ShareFormat>('plain');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const hasAssistantReply = useMemo(
    () => messages.some((m) => m.role !== 'user' && (m.content || '').trim().length > 0),
    [messages]
  );

  useEffect(() => {
    if (!open) return;
    setCopied(false);
    setBusy(false);
    setFormat((prev) => (prev === 'last_reply' && !hasAssistantReply ? 'plain' : prev));
  }, [open, hasAssistantReply]);

  const formattedText = useMemo(() => {
    if (messages.length === 0) {
      return title.trim() || (isRu ? 'Чат с Webbee' : 'Webbee Chat');
    }
    return formatConversationWithMode({
      title,
      messages,
      format,
      isRu,
    });
  }, [title, messages, format, isRu]);

  const nonEmptyCount = useMemo(
    () =>
      messages.filter(
        (m) => (m.content || '').trim().length > 0 || (Array.isArray(m.guide) && m.guide.length > 0)
      ).length,
    [messages]
  );

  const handleNativeShare = async () => {
    if (!formattedText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await shareTextContent({ title, text: formattedText });
      if (res.ok) {
        onShared?.(res);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!formattedText.trim()) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(formattedText);
        setCopied(true);
        onShared?.({ method: 'clipboard', ok: true });
        window.setTimeout(() => setCopied(false), 1800);
        return;
      }
      const res = await shareTextContent({ title, text: formattedText });
      if (res.ok) {
        setCopied(true);
        onShared?.(res);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  const formatOptions: Array<{
    id: ShareFormat;
    label: string;
    icon: React.ReactNode;
    disabled?: boolean;
  }> = [
    {
      id: 'plain',
      label: isRu ? 'Текст' : 'Plain text',
      icon: <MessageSquareText className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: 'markdown',
      label: 'Markdown',
      icon: <FileText className="h-3.5 w-3.5 shrink-0" />,
    },
    {
      id: 'last_reply',
      label: isRu ? 'Ответ Webbee' : 'Last reply',
      icon: <Sparkles className="h-3.5 w-3.5 shrink-0" />,
      disabled: !hasAssistantReply,
    },
  ];

  return (
    <MobileSheet
      open={open}
      title={isRu ? 'Поделиться чатом' : 'Share chat'}
      subtitle={
        loading
          ? isRu
            ? 'Загружаем сообщения…'
            : 'Loading messages…'
          : isRu
            ? `${nonEmptyCount} сообщ. · готово к отправке`
            : `${nonEmptyCount} message${nonEmptyCount === 1 ? '' : 's'} · ready to share`
      }
      height="auto"
      onClose={onClose}
      testId="mobile-sheet-share-chat"
    >
      <div className="w-full p-4 space-y-4">
        {/* Clean full-width chat identity card */}
        <div className="w-full rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] px-3.5 py-3">
          <div className="text-[11px] font-medium uppercase tracking-wide text-[var(--imp-color-text-muted)]">
            {isRu ? 'Диалог' : 'Conversation'}
          </div>
          <div
            data-testid="share-chat-title"
            className="mt-0.5 text-[14px] font-semibold text-[var(--imp-color-text)] break-words"
          >
            {title.trim() || (isRu ? 'Чат с Webbee' : 'Webbee Chat')}
          </div>
        </div>

        {/* Even 3-column format segmented switcher */}
        <div className="w-full space-y-1.5">
          <div className="text-[11px] font-medium text-[var(--imp-color-text-muted)]">
            {isRu ? 'Формат' : 'Format'}
          </div>
          <div
            role="tablist"
            aria-label={isRu ? 'Формат экспорта' : 'Share format'}
            className="grid w-full grid-cols-3 gap-1.5 rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-1"
          >
            {formatOptions.map((opt) => {
              const active = format === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={opt.disabled}
                  data-testid={`share-format-${opt.id}`}
                  onClick={() => setFormat(opt.id)}
                  className={`min-h-[40px] w-full inline-flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-[12px] font-medium transition-colors ${
                    active
                      ? 'bg-[var(--imp-color-primary)] text-[var(--imp-color-text-on-primary)] shadow-xs'
                      : 'text-[var(--imp-color-text-muted)] hover:text-[var(--imp-color-text)]'
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  {opt.icon}
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Full-width scrollable preview card */}
        <div className="w-full space-y-1.5">
          <div className="flex items-center justify-between text-[11px] text-[var(--imp-color-text-muted)]">
            <span>{isRu ? 'Предпросмотр' : 'Preview'}</span>
            <span className="font-mono tabular-nums">
              {formattedText.length} {isRu ? 'симв.' : 'chars'}
            </span>
          </div>
          <pre
            data-testid="share-chat-preview"
            className="w-full max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] p-3.5 font-sans text-[12.5px] leading-relaxed text-[var(--imp-color-text)] select-text"
          >
            {loading
              ? isRu
                ? 'Подготавливаем текст чата…'
                : 'Preparing chat text…'
              : formattedText}
          </pre>
        </div>

        {/* Even full-width action buttons (>= 48px touch targets) */}
        <div className="grid w-full grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <button
            type="button"
            disabled={loading || busy || !formattedText.trim()}
            data-testid="share-chat-native-btn"
            onClick={() => void handleNativeShare()}
            className="min-h-[48px] w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-[var(--imp-color-primary)] px-4 py-3 text-[14px] font-semibold text-[var(--imp-color-text-on-primary)] shadow-sm active:scale-[0.99] transition-transform disabled:opacity-50"
          >
            <Share2 className="h-4 w-4 shrink-0" />
            <span>{isRu ? 'Поделиться…' : 'Share…'}</span>
          </button>

          <button
            type="button"
            disabled={loading || !formattedText.trim()}
            data-testid="share-chat-copy-btn"
            onClick={() => void handleCopy()}
            className="min-h-[48px] w-full inline-flex items-center justify-center gap-2 rounded-2xl border border-[var(--imp-color-border-subtle)] bg-[var(--imp-color-surface-card)] px-4 py-3 text-[14px] font-semibold text-[var(--imp-color-text)] active:scale-[0.99] transition-transform disabled:opacity-50"
          >
            {copied ? (
              <>
                <Check className="h-4 w-4 shrink-0 text-[var(--imp-color-success)]" />
                <span>{isRu ? 'Скопировано' : 'Copied'}</span>
              </>
            ) : (
              <>
                <Copy className="h-4 w-4 shrink-0 text-[var(--imp-color-text-muted)]" />
                <span>{isRu ? 'Скопировать' : 'Copy text'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </MobileSheet>
  );
};
