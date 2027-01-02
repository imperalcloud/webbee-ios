import React from 'react';
import { Check, Copy, Send as SendIcon, X } from 'lucide-react';
import { openExternalUrl } from '../../lib/bridge';

export interface TelegramConnectModalProps {
  open: boolean;
  isRu: boolean;
  linked: boolean;
  busy: boolean;
  error: string | null;
  deepLink: string | null;
  copied: boolean;
  onClose: () => void;
  onConnect: () => void;
  onUnlink: () => void;
  onCopyDeepLink: () => void;
}

export const TelegramConnectModal: React.FC<TelegramConnectModalProps> = ({
  open,
  isRu,
  linked,
  busy,
  error,
  deepLink,
  copied,
  onClose,
  onConnect,
  onUnlink,
  onCopyDeepLink,
}) => {
  if (!open) return null;

  return (
    <div
      data-testid="telegram-connect-modal"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center imp-modal-scrim p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Telegram"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-sm p-4 space-y-3.5 overflow-x-hidden imp-tg-card">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center text-primary imp-tg-icon">
              <SendIcon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-body truncate">Telegram</h3>
              <p className="text-muted truncate imp-tg-subtitle">
                {linked
                  ? isRu
                    ? 'Бот Webbee привязан к аккаунту'
                    : 'Webbee bot linked to your account'
                  : isRu
                    ? 'Быстрый доступ к чату из Telegram'
                    : 'Chat with Webbee from Telegram'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center justify-center text-muted hover:text-body imp-tg-close"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="px-3 py-2 text-xs break-words imp-tg-error">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-2">
          {linked ? (
            <>
              <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-body imp-tg-status">
                <span className="h-2 w-2 shrink-0 imp-tg-dot-success" />
                <span>{isRu ? 'Telegram активно подключён' : 'Telegram is connected'}</span>
              </div>
              <button
                type="button"
                onClick={() => void openExternalUrl('https://t.me/webbee_tg_bot')}
                className="w-full fill-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity imp-tg-btn-primary"
              >
                <SendIcon className="h-3.5 w-3.5" />
                <span>{isRu ? 'Открыть @webbee_tg_bot' : 'Open @webbee_tg_bot'}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onUnlink}
                className="w-full text-xs font-medium transition-colors disabled:opacity-50 imp-tg-btn-danger"
              >
                {isRu ? 'Отвязать Telegram' : 'Disconnect Telegram'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onConnect}
                className="w-full fill-primary text-on-primary text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-95 transition-opacity disabled:opacity-50 imp-tg-btn-primary"
              >
                <SendIcon className="h-3.5 w-3.5" />
                <span>
                  {busy
                    ? isRu
                      ? 'Создаём ссылку…'
                      : 'Creating link…'
                    : isRu
                      ? 'Открыть в Telegram'
                      : 'Open in Telegram'}
                </span>
              </button>
              {deepLink && (
                <button
                  type="button"
                  onClick={onCopyDeepLink}
                  className="w-full text-xs text-body flex items-center justify-center gap-1.5 transition-colors imp-tg-btn-secondary"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-primary" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-muted" />
                  )}
                  <span>
                    {copied
                      ? isRu
                        ? 'Ссылка скопирована'
                        : 'Link copied'
                      : isRu
                        ? 'Скопировать ссылку привязки'
                        : 'Copy link URL'}
                  </span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
