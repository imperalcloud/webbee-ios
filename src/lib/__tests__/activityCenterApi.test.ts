import { beforeEach, describe, expect, it, vi } from 'vitest';

const { gatewayMock } = vi.hoisted(() => ({
  gatewayMock: vi.fn(),
}));

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    api: {
      ...actual.api,
      gateway: gatewayMock,
    },
  };
});

import { ApiRequestError } from '../api';
import {
  addServerConnection,
  buildCodingRemotePatchBody,
  buildRemoteNodeItems,
  buildRemotePlaceOptions,
  cancelActiveTask,
  getCodingRemoteStatus,
  listActiveTasks,
  listServerConnections,
  mapServerConnectionToQuickItem,
  normalizeUiRemotePlace,
  parseCodingRemoteStatus,
  removeServerConnection,
  saveCodingRemoteRoute,
  testServerConnection,
  toGatewayRemotePlace,
  turnOffCodingRemoteEverywhere,
} from '../activityCenterApi';

describe('activityCenterApi — live gateway contract v0.20.2', () => {
  beforeEach(() => {
    gatewayMock.mockReset();
  });

  describe('Coding Remote (/v1/me/coding-remote)', () => {
    it('maps UI-kit place ids (web/tg/ios/desktop) <-> live gateway tokens (panel/telegram/ios/desktop)', () => {
      expect(normalizeUiRemotePlace('panel')).toBe('web');
      expect(normalizeUiRemotePlace('web')).toBe('web');
      expect(normalizeUiRemotePlace('telegram')).toBe('tg');
      expect(normalizeUiRemotePlace('tg')).toBe('tg');
      expect(normalizeUiRemotePlace('ios')).toBe('ios');
      expect(normalizeUiRemotePlace('desktop')).toBe('desktop');
      expect(normalizeUiRemotePlace('unknown')).toBeNull();

      expect(toGatewayRemotePlace('web')).toBe('panel');
      expect(toGatewayRemotePlace('tg')).toBe('telegram');
      expect(toGatewayRemotePlace('ios')).toBe('ios');
      expect(toGatewayRemotePlace('desktop')).toBe('desktop');
      expect(toGatewayRemotePlace('bogus')).toBeNull();
    });

    it('builds strict MePatch(extra="forbid") PUT body with ONLY enabled, mirror, steer and optional session_id', () => {
      const accountBody = buildCodingRemotePatchBody({
        enabled: true,
        places: ['web', 'tg', 'web', 'invalid'],
      });
      expect(accountBody).toEqual({
        enabled: true,
        mirror: ['panel', 'telegram'],
        steer: ['panel', 'telegram'],
      });
      expect(Object.keys(accountBody).sort()).toEqual(['enabled', 'mirror', 'steer']);

      const sessionBody = buildCodingRemotePatchBody(
        { enabled: true, places: ['ios', 'desktop'] },
        'sess_42'
      );
      expect(sessionBody).toEqual({
        enabled: true,
        mirror: ['ios', 'desktop'],
        steer: ['ios', 'desktop'],
        session_id: 'sess_42',
      });
      expect(Object.keys(sessionBody).sort()).toEqual(['enabled', 'mirror', 'session_id', 'steer']);

      const offBody = buildCodingRemotePatchBody({ enabled: false, places: ['web'] });
      expect(offBody).toEqual({
        enabled: false,
        mirror: [],
        steer: [],
      });
    });

    it('parses live GET /v1/me/coding-remote response and marks Telegram unavailable when not linked', async () => {
      gatewayMock.mockResolvedValueOnce({
        user_id: 'imp_u_1',
        telegram_linked: false,
        state: {
          enabled: true,
          mirror: ['panel', 'ios'],
          steer: ['panel'],
        },
        places_available: {
          panel: { ok: true },
          telegram: { ok: false, reason: 'Link Telegram in Settings' },
          ios: { ok: true },
          desktop: { ok: true },
        },
        tabs: [
          {
            session_id: 'tab_1',
            title: 'webbee-ios',
            active: true,
            route: { enabled: true, mirror: ['desktop'], steer: ['desktop'] },
          },
        ],
      });

      const status = await getCodingRemoteStatus();
      expect(gatewayMock).toHaveBeenCalledWith('/v1/me/coding-remote', {
        method: 'GET',
        silent: true,
      });
      expect(status.account).toEqual({ enabled: true, places: ['web', 'ios'] });
      expect(status.telegramLinked).toBe(false);
      expect(status.tabs).toHaveLength(1);
      expect(status.tabs[0]).toEqual({
        sessionId: 'tab_1',
        title: 'webbee-ios',
        live: true,
        route: { enabled: true, places: ['desktop'] },
      });

      const placeOpts = buildRemotePlaceOptions(status);
      const tgOpt = placeOpts.find((o) => o.id === 'tg');
      expect(tgOpt?.available).toBe(false);
      expect(tgOpt?.unavailableReason).toBe('Link Telegram in Settings');

      const nodes = buildRemoteNodeItems(status, (en, pl) => (en ? pl.join(',') : 'off'));
      expect(nodes).toEqual([
        {
          id: 'tab_1',
          name: 'webbee-ios',
          status: 'online',
          enabled: true,
          routeSummary: 'desktop',
        },
      ]);
    });

    it('sends strict PUT /v1/me/coding-remote and POST /v1/me/coding-remote/off', async () => {
      gatewayMock.mockResolvedValueOnce({ state: { enabled: true, mirror: ['panel'], steer: ['panel'] } });
      await saveCodingRemoteRoute({ enabled: true, places: ['web'] });
      expect(gatewayMock).toHaveBeenCalledWith('/v1/me/coding-remote', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, mirror: ['panel'], steer: ['panel'] }),
      });

      gatewayMock.mockResolvedValueOnce({ state: { enabled: false, mirror: [], steer: [] } });
      const offStatus = await turnOffCodingRemoteEverywhere();
      expect(gatewayMock).toHaveBeenLastCalledWith('/v1/me/coding-remote/off', { method: 'POST' });
      expect(offStatus.account.enabled).toBe(false);
    });

    it('handles empty/partial coding-remote payloads safely', () => {
      const parsed = parseCodingRemoteStatus({});
      expect(parsed.account).toEqual({ enabled: false, places: [] });
      expect(parsed.tabs).toEqual([]);
      expect(parsed.telegramLinked).toBeNull();
    });
  });

  describe('Cloud SSH Connections (/v1/connections)', () => {
    it('lists connections and maps 403 to not_on_plan', async () => {
      gatewayMock.mockResolvedValueOnce({
        connections: [
          {
            id: 'conn_1',
            label: 'Prod EU',
            endpoint: '10.0.0.5:22',
            username: 'root',
            status: 'connected',
          },
        ],
      });
      const res = await listServerConnections();
      expect(res.state).toBe('ok');
      expect(res.items).toEqual([
        mapServerConnectionToQuickItem({
          id: 'conn_1',
          label: 'Prod EU',
          endpoint: '10.0.0.5:22',
          username: 'root',
          status: 'connected',
        }),
      ]);

      gatewayMock.mockRejectedValueOnce(new ApiRequestError(403, 'Forbidden'));
      const denied = await listServerConnections();
      expect(denied).toEqual({ state: 'not_on_plan', items: [] });
    });

    it('adds, tests, and removes connections via canonical gateway endpoints', async () => {
      gatewayMock.mockResolvedValueOnce({ ok: true });
      await addServerConnection({
        label: 'Staging',
        endpoint: 'staging.example.com:22',
        host: 'staging.example.com',
        port: 22,
        username: 'deploy',
        authMode: 'key',
        secret: 'ssh-ed25519 TESTKEY',
      });
      const [addUrl, addInit] = gatewayMock.mock.calls[0];
      expect(addUrl).toBe('/v1/connections');
      expect(addInit.method).toBe('POST');
      expect(JSON.parse(addInit.body)).toEqual({
        kind: 'ssh',
        endpoint: 'staging.example.com:22',
        username: 'deploy',
        auth_mode: 'key',
        private_key: 'ssh-ed25519 TESTKEY',
        label: 'Staging',
      });

      gatewayMock.mockResolvedValueOnce({ ok: true, detail: 'Connected in 42ms' });
      const testRes = await testServerConnection('conn_1');
      expect(testRes).toEqual({ ok: true, detail: 'Connected in 42ms', code: null });
      expect(gatewayMock).toHaveBeenCalledWith('/v1/connections/conn_1/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accept_new_host_key: false }),
      });

      gatewayMock.mockResolvedValueOnce(undefined);
      await removeServerConnection('conn_1');
      expect(gatewayMock).toHaveBeenCalledWith('/v1/connections/conn_1', {
        method: 'DELETE',
      });
    });
  });

  describe('Active Tasks (/v1/tasks/active)', () => {
    it('normalizes active tasks and gracefully returns [] on 403', async () => {
      gatewayMock.mockResolvedValueOnce({
        tasks: [
          {
            id: 'task_1',
            title: 'Deploy gateway',
            status: 'running',
            stage: 'Building image',
            progress: 65,
            source: 'cloud',
            session_id: 'sess_1',
          },
        ],
      });
      const items = await listActiveTasks();
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        id: 'task_1',
        title: 'Deploy gateway',
        status: 'running',
        stage: 'Building image',
        progress: 65,
        source: 'cloud',
        sessionId: 'sess_1',
      });

      gatewayMock.mockRejectedValueOnce(new ApiRequestError(403, 'Admin only'));
      expect(await listActiveTasks()).toEqual([]);

      gatewayMock.mockResolvedValueOnce({ ok: true });
      const cancelRes = await cancelActiveTask('task_1');
      expect(cancelRes).toEqual({ ok: true });
      expect(gatewayMock).toHaveBeenCalledWith('/v1/tasks/task_1/cancel', {
        method: 'POST',
      });
    });
  });
});
