import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Mic,
  MicOff,
  Paperclip,
  Square,
  X,
} from 'lucide-react';
import { VoiceEqualizer } from '../features/mobile/VoiceEqualizer';

export interface UnifiedComposerAttachment {
  id: string;
  name: string;
  size?: number;
}

export interface UnifiedComposerQueueItem {
  id: string;
  text: string;
}

export interface UnifiedComposerVoiceState {
  recording: boolean;
  transcribing?: boolean;
  bands?: number[];
  autoSend?: boolean;
  onToggleRecord: () => void;
  onCancelRecord?: () => void;
  onToggleAutoSend?: () => void;
  recordTitle?: string;
  stopTitle?: string;
  transcribingTitle?: string;
}

export interface UnifiedPromptComposerProps {
  /** Controlled prompt text */
  value: string;
  onChange: (next: string) => void;
  onSubmit: () => void;
  placeholder: string;
  disabled?: boolean;
  /** Whether an assistant/agent turn is currently running (shows Stop button + turns Send into Queue) */
  running?: boolean;
  onStop?: () => void;
  /** Optional external ref to the textarea */
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>;
  /** Custom keydown handler; return true (or call e.preventDefault()) to override default Enter submit */
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;

  /** Attachments strip & file pick/drop/paste support */
  attachments?: UnifiedComposerAttachment[];
  onRemoveAttachment?: (id: string) => void;
  onAttachFiles?: (files: FileList) => void;
  onAttachClick?: () => void;
  attachActive?: boolean;
  attachDisabled?: boolean;
  attachTitle?: string;
  removeAttachmentTitle?: string;

  /** Queued follow-up messages shown above the pill */
  queue?: UnifiedComposerQueueItem[];
  onRemoveQueued?: (id: string) => void;
  onClearQueue?: () => void;

  /** Voice recording & inline equalizer controls */
  voice?: UnifiedComposerVoiceState;

  /** Optional slot rendered floating above the pill (e.g. slash suggestions or DFileUpload dropzone) */
  aboveSlot?: React.ReactNode;
  /** Optional inline actions before Mic/Send (e.g. overflow menu ⋮) */
  inlineActionsSlot?: React.ReactNode;
  /** Optional slot rendered to the right outside the pill (e.g. Live Voice button on mobile) */
  rightOutsideSlot?: React.ReactNode;
  /** Optional Webbee Code / Agents bottom control strip (modes, model tier, tandem/share, etc.) */
  bottomBarLeft?: React.ReactNode;
  bottomBarRight?: React.ReactNode;

  /** Hide send button when rightOutsideSlot replaces it (e.g. empty mobile voice mode) */
  hideSendWhenEmpty?: boolean;

  /** Localization & labels */
  isRu?: boolean;
  sendLabel?: string;
  queueLabel?: string;
  stopLabel?: string;
  /** Test ID prefix ('composer' for Chats, 'agent-composer' for Agents) */
  testIdPrefix?: string;
  fieldTestId?: string;
  queueTestId?: string;
}

function formatFileSizeShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * UnifiedPromptComposer — Single canonical prompt field shared across Chats, Agents (Webbee Code),
 * and aligned with Imperal Panel & Mobile (`webbee-ios`).
 *
 * Uses Imperal design tokens (`--imp-*`) and `.composer-field` styling so Chats and Agents
 * render the exact same input experience, with Agents simply mounting its Webbee Code
 * control bar into `bottomBarLeft` / `bottomBarRight` and slash suggestions into `aboveSlot`.
 */
export const UnifiedPromptComposer: React.FC<UnifiedPromptComposerProps> = ({
  value,
  onChange,
  onSubmit,
  placeholder,
  disabled = false,
  running = false,
  onStop,
  textareaRef: externalRef,
  onKeyDown,
  attachments = [],
  onRemoveAttachment,
  onAttachFiles,
  onAttachClick,
  attachActive = false,
  attachDisabled = false,
  attachTitle,
  removeAttachmentTitle,
  queue = [],
  onRemoveQueued,
  onClearQueue,
  voice,
  aboveSlot,
  inlineActionsSlot,
  rightOutsideSlot,
  bottomBarLeft,
  bottomBarRight,
  hideSendWhenEmpty = false,
  isRu = false,
  sendLabel,
  queueLabel,
  stopLabel,
  testIdPrefix = 'composer',
  fieldTestId = 'unified-composer-field',
  queueTestId = 'composer-message-queue',
}) => {
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = externalRef ?? internalRef;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [textareaRef]);

  useEffect(() => {
    resizeTextarea();
  }, [value, resizeTextarea]);

  const hasContent = value.trim().length > 0 || attachments.length > 0;
  const showSendButton = !hideSendWhenEmpty || hasContent || running;
  const hasBottomBar = Boolean(bottomBarLeft || bottomBarRight);

  const resolvedSendTitle = running
    ? queueLabel || (isRu ? 'Добавить в очередь (Enter)' : 'Queue follow-up (Enter)')
    : sendLabel || (isRu ? 'Отправить' : 'Send');
  const resolvedStopTitle = stopLabel || (isRu ? 'Остановить' : 'Stop');

  const triggerAttach = () => {
    if (onAttachClick) {
      onAttachClick();
    } else if (onAttachFiles) {
      fileInputRef.current?.click();
    }
  };

  return (
    <div
      className="relative shrink-0 bg-app px-3 pt-2.5 pb-3 sm:px-4 sm:pt-3 sm:pb-4 md:px-6
        before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-6
        before:bg-gradient-to-t before:from-[var(--imp-color-surface-0)] before:to-transparent"
    >
      <div className="mx-auto max-w-3xl relative">
        {aboveSlot}

        {/* Attachment Chips Strip */}
        {attachments.length > 0 && (
          <div className="mb-2 flex flex-wrap items-center gap-1.5" aria-label={attachTitle || (isRu ? 'Вложения' : 'Attachments')}>
            {attachments.map((att) => (
              <span
                key={att.id}
                className="inline-flex items-center gap-1.5 rounded-lg border border-hair bg-panel px-2.5 py-1 text-xs text-body"
              >
                <Paperclip className="h-3 w-3 text-primary shrink-0" />
                <span className="truncate max-w-[180px] font-medium">{att.name}</span>
                {typeof att.size === 'number' && att.size > 0 && (
                  <span className="text-[10px] text-muted">({formatFileSizeShort(att.size)})</span>
                )}
                {onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    className="p-0.5 text-muted hover:text-[var(--imp-color-danger)] rounded"
                    title={removeAttachmentTitle || (isRu ? 'Убрать вложение' : 'Remove attachment')}
                    aria-label={`${removeAttachmentTitle || (isRu ? 'Убрать' : 'Remove')} ${att.name}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
          </div>
        )}

        {/* Queued Follow-Up Messages Strip */}
        {queue.length > 0 && (
          <div
            data-testid={queueTestId}
            className="mb-2 rounded-xl border border-hair bg-panel/90 px-3 py-2 flex flex-col gap-1.5"
          >
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="font-semibold text-body inline-flex items-center gap-1.5">
                <span className="status-dot status-dot-wait" />
                <span>
                  {isRu
                    ? `Очередь сообщений (${queue.length})`
                    : `Queued messages (${queue.length})`}
                </span>
              </span>
              {queue.length > 1 && onClearQueue && (
                <button
                  type="button"
                  onClick={onClearQueue}
                  className="text-[10px] text-muted hover:text-[var(--imp-color-danger)] transition-colors"
                >
                  {isRu ? 'Очистить всё' : 'Clear all'}
                </button>
              )}
            </div>
            <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
              {queue.map((q, idx) => (
                <div
                  key={q.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-app border border-hair px-2.5 py-1 text-xs"
                >
                  <span className="min-w-0 truncate text-body">
                    <span className="font-mono text-[10px] text-primary mr-1.5">#{idx + 1}</span>
                    {q.text}
                  </span>
                  {onRemoveQueued && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueued(q.id)}
                      className="p-0.5 rounded text-muted hover:text-[var(--imp-color-danger)] shrink-0"
                      aria-label={isRu ? 'Убрать из очереди' : 'Remove from queue'}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Unified Pill Composer */}
        <div className="flex items-end gap-2 min-w-0 max-w-full">
          <div
            data-testid={fieldTestId}
            onDragOver={
              onAttachFiles
                ? (e) => {
                    e.preventDefault();
                    setDragOver(true);
                  }
                : undefined
            }
            onDragLeave={onAttachFiles ? () => setDragOver(false) : undefined}
            onDrop={
              onAttachFiles
                ? (e) => {
                    e.preventDefault();
                    setDragOver(false);
                    if (e.dataTransfer?.files?.length) {
                      onAttachFiles(e.dataTransfer.files);
                    }
                  }
                : undefined
            }
            className={`composer-field relative flex-1 flex flex-col gap-2 rounded-[1.25rem] border px-3 sm:px-4 py-2.5 min-w-0 max-w-full ${
              dragOver ? 'is-drop-target' : ''
            }`}
          >
            {onAttachFiles && (
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="sr-only"
                tabIndex={-1}
                onChange={(e) => {
                  if (e.target.files?.length) {
                    onAttachFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
            )}

            {/* Inline Voice Recording Strip */}
            {voice?.recording && (
              <div
                data-testid={`${testIdPrefix}-voice-equalizer`}
                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--imp-color-danger)]/30 bg-[var(--imp-color-danger)]/8 px-2.5 py-1.5 min-w-0"
              >
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="h-2 w-2 rounded-full bg-[var(--imp-color-danger)] animate-pulse shrink-0" />
                  <span className="text-[11px] font-medium text-[var(--imp-color-danger)] truncate">
                    {isRu ? 'Запись голоса…' : 'Recording…'}
                  </span>
                  <VoiceEqualizer
                    bands={voice.bands || []}
                    mode="recording"
                    variant="inline"
                    className="ml-1 shrink-0"
                  />
                </div>
                {voice.onToggleAutoSend && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-autosend-toggle`}
                    onClick={voice.onToggleAutoSend}
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                      voice.autoSend
                        ? 'border-[var(--imp-color-primary)]/40 bg-[var(--imp-color-primary)]/15 text-[var(--imp-color-primary)]'
                        : 'border-hair bg-app text-muted hover:text-body'
                    }`}
                  >
                    {voice.autoSend
                      ? isRu
                        ? 'Сразу'
                        : 'Auto-send'
                      : isRu
                        ? 'В текст'
                        : 'To input'}
                  </button>
                )}
                {voice.onCancelRecord && (
                  <button
                    type="button"
                    data-testid={`${testIdPrefix}-voice-cancel`}
                    onClick={voice.onCancelRecord}
                    className="shrink-0 w-7 h-7 rounded-lg inline-flex items-center justify-center text-muted hover:text-body hover:bg-card transition-colors"
                    title={isRu ? 'Отменить запись' : 'Cancel recording'}
                    aria-label={isRu ? 'Отменить запись' : 'Cancel recording'}
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}

            {/* Main Input Row */}
            <div className="flex items-end gap-1.5 sm:gap-2 min-w-0 w-full">
              <textarea
                ref={textareaRef}
                data-testid={`${testIdPrefix}-textarea`}
                rows={1}
                value={value}
                disabled={disabled || Boolean(voice?.transcribing)}
                onChange={(e) => {
                  onChange(e.target.value);
                  resizeTextarea();
                }}
                onKeyDown={(e) => {
                  const isComposing = (e.nativeEvent as { isComposing?: boolean })?.isComposing;
                  if (isComposing) return;
                  if (onKeyDown) {
                    onKeyDown(e);
                    if (e.defaultPrevented) return;
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    onSubmit();
                  }
                }}
                onPaste={
                  onAttachFiles
                    ? (e) => {
                        const files = e.clipboardData?.files;
                        if (files && files.length > 0) {
                          e.preventDefault();
                          onAttachFiles(files);
                        }
                      }
                    : undefined
                }
                placeholder={
                  voice?.transcribing
                    ? voice.transcribingTitle || (isRu ? 'Распознаём речь...' : 'Transcribing...')
                    : placeholder
                }
                className="flex-1 min-w-0 bg-transparent text-body text-sm leading-relaxed resize-none focus:outline-none min-h-[32px] max-h-[144px] py-1 placeholder:text-subtle select-text"
              />

              {/* Paperclip Attach */}
              {(onAttachFiles || onAttachClick) && (
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-attach`}
                  onClick={triggerAttach}
                  disabled={attachDisabled}
                  className={`shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                    attachments.length > 0 || attachActive
                      ? 'text-primary bg-[var(--imp-color-primary)]/12'
                      : 'text-muted hover:text-body hover:bg-card'
                  } disabled:opacity-50`}
                  title={attachTitle || (isRu ? 'Прикрепить файл' : 'Attach file')}
                  aria-label={attachTitle || (isRu ? 'Прикрепить файл' : 'Attach file')}
                >
                  <Paperclip className="h-4 w-4" />
                </button>
              )}

              {inlineActionsSlot}

              {/* Voice Input Mic */}
              {voice && (
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-voice-btn`}
                  onClick={voice.onToggleRecord}
                  disabled={running || Boolean(voice.transcribing)}
                  className={`shrink-0 w-8 h-8 rounded-lg flex items-center justify-center transition-colors ${
                    voice.recording
                      ? 'bg-[var(--imp-color-danger)]/18 text-[var(--imp-color-danger)]'
                      : 'text-muted hover:text-body hover:bg-card'
                  } disabled:opacity-50`}
                  title={
                    voice.transcribing
                      ? voice.transcribingTitle || (isRu ? 'Распознаём...' : 'Transcribing...')
                      : voice.recording
                        ? voice.stopTitle || (isRu ? 'Остановить запись' : 'Stop recording')
                        : voice.recordTitle || (isRu ? 'Голосовой ввод' : 'Voice input')
                  }
                  aria-label={
                    voice.recording
                      ? voice.stopTitle || (isRu ? 'Остановить запись' : 'Stop recording')
                      : voice.recordTitle || (isRu ? 'Голосовой ввод' : 'Voice input')
                  }
                >
                  {voice.recording ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
              )}

              {/* Stop Button while running */}
              {running && onStop && (
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-stop`}
                  onClick={onStop}
                  aria-label={resolvedStopTitle}
                  title={resolvedStopTitle}
                  className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center bg-[var(--imp-color-danger)] hover:opacity-90 active:scale-95 text-white transition-all"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                </button>
              )}

              {/* Canonical Send / Queue Arrow */}
              {showSendButton && (
                <button
                  type="button"
                  data-testid={`${testIdPrefix}-send`}
                  onClick={onSubmit}
                  disabled={!hasContent || disabled}
                  aria-label={resolvedSendTitle}
                  title={resolvedSendTitle}
                  className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center bg-[var(--imp-color-primary)] hover:opacity-90 text-[var(--imp-color-text-on-primary)] transition-all active:scale-95 disabled:opacity-45 disabled:cursor-not-allowed"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* Optional Webbee Code / Agents Options Strip */}
            {hasBottomBar && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1.5 border-t border-hair/70">
                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                  {bottomBarLeft}
                </div>
                {bottomBarRight && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {bottomBarRight}
                  </div>
                )}
              </div>
            )}
          </div>

          {rightOutsideSlot}
        </div>
      </div>
    </div>
  );
};
