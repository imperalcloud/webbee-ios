import { useCallback, useState } from 'react';
import { api } from '../../lib/api';
import { invokeCommand, isTauriEnvironment, openExternalUrl } from '../../lib/bridge';
import { isPreviewRuntime } from '../../lib/ui-helpers';

export function useTelegramConnect(isRu: boolean) {
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [telegramLinked, setTelegramLinked] = useState<boolean | null>(null);
  const [telegramDeepLink, setTelegramDeepLink] = useState<string | null>(null);
  const [telegramBusy, setTelegramBusy] = useState(false);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [telegramCopied, setTelegramCopied] = useState(false);

  const loadTelegramStatus = useCallback(async () => {
    setTelegramError(null);
    if (isPreviewRuntime()) {
      setTelegramLinked(false);
      return;
    }
    try {
      const res = isTauriEnvironment()
        ? await invokeCommand<{ linked?: boolean }>('telegram_connector_status')
        : await api.getTelegramStatus();
      setTelegramLinked(Boolean(res?.linked));
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  const handleOpenTelegramModal = useCallback(async () => {
    setTelegramModalOpen(true);
    setTelegramError(null);
    setTelegramDeepLink(null);
    setTelegramCopied(false);
    await loadTelegramStatus();
  }, [loadTelegramStatus]);

  const handleConnectTelegram = useCallback(async () => {
    setTelegramBusy(true);
    setTelegramError(null);
    try {
      const res = isTauriEnvironment()
        ? await invokeCommand<{ deep_link?: string; url?: string }>('telegram_connector_link')
        : await api.linkTelegram();
      const link = res?.deep_link || res?.url || '';
      if (!link) {
        throw new Error(
          isRu ? 'Шлюз не вернул ссылку Telegram' : 'Gateway did not return Telegram link'
        );
      }
      setTelegramDeepLink(link);
      await openExternalUrl(link);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, [isRu]);

  const handleUnlinkTelegram = useCallback(async () => {
    setTelegramBusy(true);
    setTelegramError(null);
    try {
      if (isTauriEnvironment()) {
        await invokeCommand('telegram_connector_unlink');
      } else {
        await api.unlinkTelegram();
      }
      setTelegramLinked(false);
      setTelegramDeepLink(null);
    } catch (err) {
      setTelegramError(err instanceof Error ? err.message : String(err));
    } finally {
      setTelegramBusy(false);
    }
  }, []);

  const handleCopyTelegramLink = useCallback(() => {
    if (!telegramDeepLink) return;
    void navigator.clipboard?.writeText(telegramDeepLink).catch(() => {});
    setTelegramCopied(true);
  }, [telegramDeepLink]);

  return {
    telegramModalOpen,
    setTelegramModalOpen,
    telegramLinked,
    telegramDeepLink,
    telegramBusy,
    telegramError,
    telegramCopied,
    loadTelegramStatus,
    handleOpenTelegramModal,
    handleConnectTelegram,
    handleUnlinkTelegram,
    handleCopyTelegramLink,
  };
}
