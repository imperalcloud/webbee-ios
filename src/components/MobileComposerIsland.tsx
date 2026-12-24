import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FileText,
  Headphones,
  Loader2,
  RotateCcw,
  Send as SendIcon,
  X,
} from 'lucide-react';
import {
  WorkspaceComposerIsland,
  WorkspaceVoiceEqualizer,
  type WorkspaceComposerSettingsPreferences,
  type WorkspaceModeOption,
  type WorkspaceModelOption,
} from '@imperal/ui-kit/workspace';
import { Button } from '@imperal/ui-kit/controls';
import {
  VOICE_SPEED_OPTIONS,
  normalizeVoiceSpeed,
  type FileAttachmentStatus,
  type UnifiedSendShortcut,
  type UnifiedTtsReplyMode,
  type VoicePlaybackSpeed,
} from '@imperal/ui-kit/work';
import { tx } from '../lib/i18n';
import { useI18n } from '../lib/ui-helpers';
import { isTauriEnvironment } from '../lib/bridge';

function isLoopbackComposerSettingsPreview(): boolean {
  if (typeof window === 'undefined' || isTauriEnvironment()) return false;
  const host = (window.location.hostname || '').toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1' && host !== '[::1]') {
    return false;
  }
  const params = new URLSearchParams(window.location.search);
  return Boolean(params.get('preview') && params.get('composerSettings') === '1');
}

export type MobileComposerMode = 'default' | 'plan' | 'autopilot' | 'no_asking';
export type MobileComposerModel = 'auto' | 'smart' | 'super' | 'ultra';

export interface MobileComposerAttachment {
  id: string;
  fileId?: string;
  name: string;
  size?: number;
  mimeType?: string;
  status?: FileAttachmentStatus;
  progress?: number;
  previewUrl?: string;
  error?: string;
}

export interface MobileComposerQueuedItem {
  id: string;
  text: string;
  createdAt?: string | number;
}

export interface MobileComposerVoiceControls {
  recording: boolean;
  transcribing: boolean;
  elapsedSec: number;
  bands?: number[];
  liveTranscript?: string;
  autoSend: boolean;
  onToggleRecord: () => void;
  onFinishAndSend: () => void;
  onCancelRecord: () => void;
  onToggleAutoSend: () => void;
  recordTitle?: string;
  stopTitle?: string;
  transcribingTitle?: string;
}

export interface MobileComposerPreferences {
  sendShortcut: UnifiedSendShortcut;
  onChangeSendShortcut: (next: UnifiedSendShortcut) => void;
  ttsMode?: UnifiedTtsReplyMode;
  onChangeTtsMode?: (next: UnifiedTtsReplyMode) => void;
  ttsSpeed?: VoicePlaybackSpeed;
  onChangeTtsSpeed?: (next: VoicePlaybackSpeed) => void;
}

export interface MobileComposerIslandProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop?: () => void;
  running?: boolean;
  disabled?: boolean;
  placeholder?: string;
  textareaRef?: React.Ref<HTMLTextAreaElement>;
  autoFocus?: boolean;
  onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>;
  /** Mode & model selectors (canonical Desktop v0.2.30 parity) */
  composerMode?: MobileComposerMode;
  onComposerModeChange?: (mode: MobileComposerMode) => void;
  composerModel?: MobileComposerModel;
  onComposerModelChange?: (model: MobileComposerModel) => void;
  /** Attachments */
  attachments?: MobileComposerAttachment[];
  onAttachFiles?: (files: FileList | File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  onRetryAttachment?: (id: string) => void;
  attachDisabled?: boolean;
  attachTitle?: string;
  removeAttachmentTitle?: string;
  /** Queued messages while streaming */
  queue?: MobileComposerQueuedItem[];
  onRemoveQueued?: (id: string) => void;
  onClearQueue?: () => void;
  /** Voice dictation & Live Voice */
  voice?: MobileComposerVoiceControls;
  onOpenLiveVoice?: () => void;
  liveVoiceLabel?: string;
  /** Settings popover */
  preferences?: MobileComposerPreferences;
  settingsExtraSlot?: React.ReactNode;
  defaultSettingsOpen?: boolean;
  aboveSlot?: React.ReactNode;
  /** Labels & test ids */
  sendLabel?: string;
  stopLabel?: string;
  testId?: string;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${mm}:${ss < 10 ? '0' : ''}${ss}`;
}

/**
 * Canonical Mobile Prompt Composer Island (1:1 parity with Webbee Desktop's DesktopComposerIsland
 * on top of @imperal/ui-kit/workspace WorkspaceComposerIsland v0.17.0).
 *
 * Keeps mode, model, Live Voice, and settings strictly on one single non-wrapping bottom row
 * on iPhone viewports so the Live Voice button never drops below the composer bar.
 */
export const MobileComposerIsland: React.FC<MobileComposerIslandProps> = ({
  value,
  onChange,
  onSubmit,
  onStop,
  running = false,
  disabled = false,
  placeholder,
  textareaRef,
  autoFocus = false,
  onKeyDown,
  composerMode = 'default',
  onComposerModeChange,
  composerModel = 'auto',
  onComposerModelChange,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  onRetryAttachment,
  attachDisabled = false,
  attachTitle,
  removeAttachmentTitle,
  queue = [],
  onRemoveQueued,
  onClearQueue,
  voice,
  onOpenLiveVoice,
  liveVoiceLabel,
  preferences,
  settingsExtraSlot,
  defaultSettingsOpen = false,
  aboveSlot,
  sendLabel,
  stopLabel,
  testId = 'ws-composer-island',
}) => {
  const { locale } = useI18n();
  const isRu = locale === 'ru';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(
    () => defaultSettingsOpen || isLoopbackComposerSettingsPreview()
  );

  const modes = useMemo<WorkspaceModeOption[] | undefined>(() => {
    if (!onComposerModeChange) return undefined;
    return [
      {
        id: 'default',
        label: tx('workspace.composer.mode_default'),
        description: tx('workspace.composer.mode_default_desc'),
      },
      {
        id: 'plan',
        label: tx('workspace.composer.mode_plan'),
        description: tx('workspace.composer.mode_plan_desc'),
      },
      {
        id: 'autopilot',
        label: tx('workspace.composer.mode_autopilot'),
        description: tx('workspace.composer.mode_autopilot_desc'),
      },
      {
        id: 'no_asking',
        label: tx('workspace.composer.mode_no_asking'),
        description: tx('workspace.composer.mode_no_asking_desc'),
        danger: true,
      },
    ];
  }, [onComposerModeChange]);

  const models = useMemo<WorkspaceModelOption[] | undefined>(() => {
    if (!onComposerModelChange) return undefined;
    return [
      {
        id: 'auto',
        label: tx('workspace.composer.model_auto'),
        description: tx('workspace.composer.model_auto_desc'),
      },
      {
        id: 'smart',
        label: tx('workspace.composer.model_smart'),
        description: tx('workspace.composer.model_smart_desc'),
      },
      {
        id: 'super',
        label: tx('workspace.composer.model_super'),
        description: tx('workspace.composer.model_super_desc'),
      },
      {
        id: 'ultra',
        label: tx('workspace.composer.model_ultra'),
        description: tx('workspace.composer.model_ultra_desc'),
      },
    ];
  }, [onComposerModelChange]);

  const handleAttachClick = useCallback(() => {
    if (attachDisabled || !onAttachFiles) return;
    fileInputRef.current?.click();
  }, [attachDisabled, onAttachFiles]);

  const handleFileInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = e.target.files;
      if (files && files.length > 0 && onAttachFiles) {
        onAttachFiles(files);
      }
      e.target.value = '';
    },
    [onAttachFiles]
  );

  const handlePaste = useCallback<React.ClipboardEventHandler<HTMLTextAreaElement>>(
    (e) => {
      if (!onAttachFiles) return;
      const files = Array.from(e.clipboardData?.files || []);
      if (files.length > 0) {
        e.preventDefault();
        onAttachFiles(files);
      }
    },
    [onAttachFiles]
  );

  const handleKeyDown = useCallback<React.KeyboardEventHandler<HTMLTextAreaElement>>(
    (e) => {
      onKeyDown?.(e);
      if (e.defaultPrevented) return;
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
        const modOnly = preferences?.sendShortcut === 'mod_enter';
        const shouldSend = modOnly ? e.metaKey || e.ctrlKey : !e.shiftKey && !e.altKey;
        if (shouldSend) {
          e.preventDefault();
          onSubmit();
        }
      }
    },
    [onKeyDown, onSubmit, preferences?.sendShortcut]
  );

  const hasReadyAttachment = attachments.some((a) => !a.status || a.status === 'ready');
  const hasUploadingAttachment = attachments.some(
    (a) => a.status === 'uploading' || a.status === 'queued'
  );
  const canSend =
    !disabled && !hasUploadingAttachment && (value.trim().length > 0 || hasReadyAttachment);

  const hasSettings = Boolean(settingsExtraSlot || preferences);
  const currentSpeed = normalizeVoiceSpeed(preferences?.ttsSpeed);

  const canonicalSettingsPreferences = useMemo<WorkspaceComposerSettingsPreferences | undefined>(() => {
    if (!preferences && !voice) return undefined;
    return {
      sendShortcut: preferences?.sendShortcut,
      onChangeSendShortcut: preferences?.onChangeSendShortcut,
      voiceAutoSend: voice?.autoSend,
      onChangeVoiceAutoSend: voice
        ? (nextAutoSend: boolean) => {
            if (nextAutoSend !== voice.autoSend) voice.onToggleAutoSend();
          }
        : undefined,
      ttsMode: preferences?.ttsMode,
      onChangeTtsMode: preferences?.onChangeTtsMode
        ? (nextMode) => {
            const normalized: UnifiedTtsReplyMode =
              nextMode === 'auto' ? 'when_spoken' : nextMode;
            preferences.onChangeTtsMode?.(normalized);
          }
        : undefined,
      ttsSpeed: currentSpeed,
      onChangeTtsSpeed: preferences?.onChangeTtsSpeed
        ? (speed) => preferences.onChangeTtsSpeed?.(normalizeVoiceSpeed(speed))
        : undefined,
      speedOptions: VOICE_SPEED_OPTIONS,
      labels: {
        title: tx('workspace.composer.settings'),
        close: isRu ? 'Закрыть настройки' : 'Close settings',
        sendShortcut: isRu ? 'Отправка' : 'Send shortcut',
        enterSub: isRu ? 'Shift+↵ перенос' : 'Shift+↵ newline',
        modEnterSub: isRu ? '↵ перенос' : '↵ newline',
        voiceDictation: isRu ? 'Голосовой ввод' : 'Voice dictation',
        insertToDraft: isRu ? 'В черновик' : 'Insert to draft',
        sendImmediately: isRu ? 'Отправлять сразу' : 'Send immediately',
        voiceReplies: isRu ? 'Голосовые ответы' : 'Voice replies',
        ttsOff: isRu ? 'Выкл' : 'Off',
        ttsOnVoice: isRu ? 'На голос' : 'On voice',
        ttsAlways: isRu ? 'Всегда' : 'Always',
        voiceSpeed: isRu ? 'Скорость голоса' : 'Voice speed',
      },
    };
  }, [preferences, voice, currentSpeed, isRu]);

  const topSlot =
    aboveSlot ||
    queue.length > 0 ||
    attachments.length > 0 ||
    voice?.recording ||
    voice?.transcribing ? (
      <div className="flex flex-col gap-1.5 w-full">
        {aboveSlot}

        {queue.length > 0 && (
          <div
            data-testid="chat-message-queue"
            className="ws-composer-queue flex flex-col gap-1 px-2 py-1.5 text-xs"
          >
            <div className="flex items-center justify-between gap-2 text-2xs text-muted">
              <span>{tx('conversationsView.queued_messages', { count: queue.length })}</span>
              {onClearQueue && (
                <button
                  type="button"
                  onClick={onClearQueue}
                  className="text-2xs text-muted hover:text-body cursor-pointer"
                >
                  {tx('conversationsView.clear')}
                </button>
              )}
            </div>
            {queue.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 text-xs text-body">
                <span className="truncate">{item.text}</span>
                {onRemoveQueued && (
                  <button
                    type="button"
                    aria-label={tx('auto.delete')}
                    onClick={() => onRemoveQueued(item.id)}
                    className="text-muted hover:text-body shrink-0 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {attachments.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {attachments.map((att) => (
              <div
                key={att.id}
                className="ws-composer-attachment inline-flex items-center gap-1.5 px-2 py-1 text-xs text-body"
                title={att.error || att.name}
              >
                {att.previewUrl ? (
                  <img
                    src={att.previewUrl}
                    alt={att.name}
                    className="ws-composer-attachment-thumb h-4 w-4 object-cover shrink-0"
                  />
                ) : att.status === 'uploading' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-muted" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />
                )}
                <span className="truncate">{att.name}</span>
                {att.status === 'error' && onRetryAttachment && (
                  <button
                    type="button"
                    onClick={() => onRetryAttachment(att.id)}
                    className="text-danger hover:opacity-80 shrink-0 cursor-pointer"
                    title={tx('conversationsView.retry')}
                  >
                    <RotateCcw className="h-3 w-3" />
                  </button>
                )}
                {onRemoveAttachment && (
                  <button
                    type="button"
                    onClick={() => onRemoveAttachment(att.id)}
                    aria-label={removeAttachmentTitle || tx('auto.delete')}
                    className="text-muted hover:text-body shrink-0 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {(voice?.recording || voice?.transcribing) && (
          <div
            data-testid="composer-voice-bar"
            className="ws-composer-voice-bar flex flex-col gap-1.5 px-2.5 py-2 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {voice.transcribing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0 text-primary" />
                    <span className="truncate text-body">
                      {voice.transcribingTitle || tx('chat.voice_transcribing')}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="status-dot status-dot-fail shrink-0" />
                    <span className="font-mono text-xs text-body shrink-0">
                      {formatDuration(voice.elapsedSec)}
                    </span>
                    <div className="h-6 flex-1 min-w-0">
                      <WorkspaceVoiceEqualizer
                        bands={voice.bands}
                        barCount={24}
                        mode="recording"
                        ariaLabel={voice.recordTitle || tx('chat.voice_record')}
                        data-testid="composer-voice-equalizer"
                      />
                    </div>
                  </>
                )}
              </div>
              {voice.recording && !voice.transcribing && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    data-testid="composer-voice-mode-toggle"
                    onClick={voice.onToggleAutoSend}
                    className="ws-composer-voice-mode-btn px-2 py-1 text-2xs font-medium text-muted hover:text-body whitespace-nowrap"
                    title={
                      voice.autoSend
                        ? tx('chat.voice_autosend_on') || 'Auto-send'
                        : tx('chat.voice_autosend_off') || 'Insert text'
                    }
                  >
                    {voice.autoSend ? '→ Send' : '→ Text'}
                  </button>
                  <Button
                    size="xs"
                    variant="ghost"
                    data-testid="composer-voice-cancel-btn"
                    onClick={voice.onCancelRecord}
                  >
                    <X className="h-3 w-3" />
                  </Button>
                  <Button
                    size="xs"
                    variant="primary"
                    data-testid="composer-voice-send-btn"
                    onClick={voice.onFinishAndSend}
                  >
                    <SendIcon className="h-3 w-3" />
                  </Button>
                </div>
              )}
            </div>
            {voice.recording && voice.liveTranscript && voice.liveTranscript.trim() && (
              <div
                data-testid="composer-voice-live-transcript"
                className="truncate text-2xs text-muted italic px-0.5"
              >
                “{voice.liveTranscript.trim()}”
              </div>
            )}
          </div>
        )}
      </div>
    ) : null;

  return (
    <div className="imp-mobile-composer-dock relative w-full" data-testid="hub-composer-field">
      {onAttachFiles && (
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={handleFileInputChange}
        />
      )}

      <WorkspaceComposerIsland
        className="imp-mobile-ws-composer"
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        onStop={onStop}
        isStreaming={running}
        disabled={disabled}
        canSend={canSend}
        placeholder={placeholder || tx('conversationsView.ask_anything')}
        textareaRef={textareaRef}
        autoFocus={autoFocus}
        onPaste={handlePaste}
        onKeyDown={handleKeyDown}
        topSlot={topSlot}
        glowVariant={composerModel !== 'auto' ? 'tier' : 'default'}
        onAttach={onAttachFiles ? handleAttachClick : undefined}
        onVoice={voice ? voice.onToggleRecord : undefined}
        voiceActive={Boolean(voice?.recording)}
        modes={modes}
        mode={composerMode}
        onModeChange={
          onComposerModeChange
            ? (nextId) => onComposerModeChange(nextId as MobileComposerMode)
            : undefined
        }
        modePrefix={tx('workspace.composer.mode_prefix')}
        models={models}
        model={composerModel}
        onModelChange={
          onComposerModelChange
            ? (nextId) => onComposerModelChange(nextId as MobileComposerModel)
            : undefined
        }
        modelPrefix={tx('workspace.composer.model_prefix')}
        settingsOpen={hasSettings ? settingsOpen : undefined}
        onSettingsOpenChange={hasSettings ? setSettingsOpen : undefined}
        settingsPreferences={hasSettings ? canonicalSettingsPreferences : undefined}
        settingsExtraSlot={hasSettings ? settingsExtraSlot : undefined}
        rightExtras={
          onOpenLiveVoice ? (
            <button
              type="button"
              className="imp-ws-icon-btn imp-mobile-live-voice-btn"
              aria-label={liveVoiceLabel || tx('mobile.shell.liveVoice')}
              title={liveVoiceLabel || tx('mobile.shell.liveVoice')}
              data-testid="composer-live-voice-btn"
              onClick={onOpenLiveVoice}
            >
              <Headphones className="h-4 w-4" />
            </button>
          ) : undefined
        }
        attachLabel={attachTitle || tx('chat.attach_file')}
        voiceLabel={
          voice?.recording
            ? voice.stopTitle || tx('chat.voice_stop')
            : voice?.recordTitle || tx('chat.voice_record')
        }
        sendLabel={sendLabel || tx('chat.send')}
        stopLabel={stopLabel || tx('chat.stop')}
        settingsLabel={tx('workspace.composer.settings')}
        data-testid={testId}
      />
    </div>
  );
};
