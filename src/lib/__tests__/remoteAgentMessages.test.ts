import { describe, expect, it } from 'vitest';
import { cleanRemoteAgentMessage } from '../remoteAgentMessages';
import type { ConversationMessage } from '../../types';

function makeMsg(overrides: Partial<ConversationMessage>): ConversationMessage {
  return {
    id: 'msg_1',
    role: 'assistant',
    content: '',
    created_at: '2026-12-24T15:00:00Z',
    ...overrides,
  };
}

describe('cleanRemoteAgentMessage', () => {
  it('passes through regular non-remote assistant prose untouched', () => {
    const res = cleanRemoteAgentMessage(
      makeMsg({ content: 'Привет! Всё готово к проверке.' }),
      false
    );
    expect(res.cleanText).toBe('Привет! Всё готово к проверке.');
    expect(res.steps).toEqual([]);
    expect(res.technicalOnly).toBe(false);
  });

  it('converts pure tool/function role messages into compact ActivityGroupEntry steps', () => {
    const res = cleanRemoteAgentMessage(
      makeMsg({
        id: 'msg_tool',
        role: 'tool',
        content: JSON.stringify({ tool: 'bash', command: 'pnpm test', exit_code: 0 }),
      }),
      true
    );
    expect(res.cleanText).toBe('');
    expect(res.technicalOnly).toBe(true);
    expect(res.steps).toHaveLength(1);
    expect(res.steps[0].kind).toBe('tool');
    expect(res.steps[0].summary).toContain('pnpm test');
    expect(res.steps[0].ok).toBe(true);
  });

  it('strips [tool_use ...], [tool_result], and XML tool blocks while keeping human prose', () => {
    const raw = [
      'Проверяю конфиг перед сборкой.',
      '[tool_use read_file] {"path":"src/App.tsx"}',
      '[tool_result] {"ok":true,"lines":869}',
      '<tool_call name="bash">{"command":"pnpm typecheck"}</tool_call>',
      'TypeScript ошибок нет, иду дальше.',
    ].join('\n');

    const res = cleanRemoteAgentMessage(makeMsg({ id: 'msg_mix', content: raw }), true);
    expect(res.technicalOnly).toBe(false);
    expect(res.cleanText).toBe('Проверяю конфиг перед сборкой.\n\nTypeScript ошибок нет, иду дальше.');
    expect(res.steps.length).toBeGreaterThanOrEqual(3);
    expect(res.steps.some((s) => s.tool === 'read_file')).toBe(true);
    expect(res.steps.some((s) => s.tool === 'bash')).toBe(true);
  });

  it('folds raw JSON tool payloads into a technical-only step', () => {
    const res = cleanRemoteAgentMessage(
      makeMsg({
        id: 'msg_json',
        content: JSON.stringify({ tool: 'edit_file', path: 'src/lib/api.ts', status: 'error' }),
      }),
      true
    );
    expect(res.technicalOnly).toBe(true);
    expect(res.cleanText).toBe('');
    expect(res.steps).toHaveLength(1);
    expect(res.steps[0].summary).toContain('edit_file');
  });
});
