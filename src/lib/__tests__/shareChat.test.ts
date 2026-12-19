import { describe, expect, it, vi } from 'vitest';
import { formatConversationForShare, shareTextContent } from '../shareChat';

describe('shareChat', () => {
  it('formats conversation thread as clean Markdown including Guide beats', () => {
    const md = formatConversationForShare({
      title: 'Server Audit',
      isRu: true,
      messages: [
        {
          id: 'm1',
          role: 'user',
          content: 'Проверь статус шлюза',
          created_at: '2026-12-10T10:00:00Z',
        },
        {
          id: 'm2',
          role: 'assistant',
          content: 'Шлюз работает штатно, задержка 18 мс.',
          guide: ['Проверяю состояние auth.imperal.io'],
          created_at: '2026-12-10T10:00:05Z',
        },
      ],
    });

    expect(md).toContain('# Server Audit');
    expect(md).toContain('### Вы');
    expect(md).toContain('Проверь статус шлюза');
    expect(md).toContain('### Webbee');
    expect(md).toContain('> ✧ Проверяю состояние auth.imperal.io');
    expect(md).toContain('Шлюз работает штатно');
  });

  it('uses Web Share API when available and falls back to clipboard otherwise', async () => {
    const shareSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'navigator', {
      value: { share: shareSpy },
      configurable: true,
      writable: true,
    });

    const res1 = await shareTextContent({ title: 'Chat', text: 'Hello world' });
    expect(res1).toEqual({ method: 'web-share', ok: true });
    expect(shareSpy).toHaveBeenCalledWith({ title: 'Chat', text: 'Hello world' });

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'navigator', {
      value: { clipboard: { writeText } },
      configurable: true,
      writable: true,
    });

    const res2 = await shareTextContent({ title: 'Chat', text: 'Fallback text' });
    expect(res2).toEqual({ method: 'clipboard', ok: true });
    expect(writeText).toHaveBeenCalledWith('Fallback text');
  });
});
