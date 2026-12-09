import { describe, expect, it, vi } from 'vitest';
import {
  ORCHESTRA_ROLES,
  OrchestraRoomError,
  actOrchestraRoom,
  actOrchestraRoomWithRetry,
  buildOrchestraRoomActBody,
  formatOrchestraRoomChip,
  orchestraRoleLabel,
  orchestraStrings,
  refreshOrchestraRoomState,
  resolveDesktopOrchestraSessionId,
  sanitizeOrchestraRoomId,
  type OrchestraRoomsTransport,
} from '../orchestraRooms';
import type { OrchestraRoomState } from '../../types';

describe('tandem rooms wording & formatting (synced with terminal webbee/i18n.py)', () => {
  it('matches exact role labels in Russian and English', () => {
    expect(ORCHESTRA_ROLES).toEqual(['master', 'leads', 'checks', 'helps']);
    expect(orchestraRoleLabel('master', 'ru')).toBe('мастер');
    expect(orchestraRoleLabel('leads', 'ru')).toBe('ведёт');
    expect(orchestraRoleLabel('checks', 'ru')).toBe('проверяет');
    expect(orchestraRoleLabel('helps', 'ru')).toBe('помогает');

    expect(orchestraRoleLabel('master', 'en')).toBe('master');
    expect(orchestraRoleLabel('leads', 'en')).toBe('leads');
    expect(orchestraRoleLabel('checks', 'en')).toBe('checks');
    expect(orchestraRoleLabel('helps', 'en')).toBe('helps');
  });

  it('formats all 4 footer chip states identically to Webbee terminal', () => {
    // 1) Not in tandem
    const noneState: OrchestraRoomState = {
      sessionId: 'sess-1',
      available: true,
      version: 1,
      inRooms: [],
      rooms: [],
      error: '',
    };
    expect(formatOrchestraRoomChip(noneState, 'ru')).toEqual({
      text: 'не в тандеме',
      kind: 'none',
    });
    expect(formatOrchestraRoomChip(noneState, 'en')).toEqual({
      text: 'not in tandem',
      kind: 'none',
    });

    // 2) Single room: "<room name> · <role label>"
    const oneRoomState: OrchestraRoomState = {
      sessionId: 'sess-1',
      available: true,
      version: 2,
      inRooms: [{ room: 'desktop', name: 'Webbee Desktop', role: 'leads' }],
      rooms: [],
      error: '',
    };
    expect(formatOrchestraRoomChip(oneRoomState, 'ru')).toEqual({
      text: 'Webbee Desktop · ведёт',
      kind: 'active',
    });
    expect(formatOrchestraRoomChip(oneRoomState, 'en')).toEqual({
      text: 'Webbee Desktop · leads',
      kind: 'active',
    });

    // 3) Multiple rooms: "<first room> · <role> +N"
    const multiRoomState: OrchestraRoomState = {
      sessionId: 'sess-1',
      available: true,
      version: 3,
      inRooms: [
        { room: 'core', name: 'Core', role: 'master' },
        { room: 'desktop', name: 'Desktop', role: 'checks' },
        { room: 'ops', name: 'Ops', role: 'helps' },
      ],
      rooms: [],
      error: '',
    };
    expect(formatOrchestraRoomChip(multiRoomState, 'ru')).toEqual({
      text: 'Core · мастер +2',
      kind: 'active',
    });
    expect(formatOrchestraRoomChip(multiRoomState, 'en')).toEqual({
      text: 'Core · master +2',
      kind: 'active',
    });

    // 4) Gateway unavailable / error (never confused with "not in tandem")
    const unavailState: OrchestraRoomState = {
      sessionId: 'sess-1',
      available: false,
      version: 0,
      inRooms: [],
      rooms: [],
      error: 'kernel did not respond (502)',
    };
    expect(formatOrchestraRoomChip(unavailState, 'ru')).toEqual({
      text: 'комнаты недоступны',
      kind: 'unavailable',
    });
    expect(formatOrchestraRoomChip(unavailState, 'en')).toEqual({
      text: 'rooms unavailable',
      kind: 'unavailable',
    });
  });

  it('matches exact modal strings and room id sanitization', () => {
    expect(orchestraStrings('ru').modalTitle).toBe('Комнаты тандема');
    expect(orchestraStrings('ru').createTitle).toBe('Создать комнату');
    expect(orchestraStrings('ru').newRoomBtn).toBe('+ Новая комната');
    expect(orchestraStrings('en').modalTitle).toBe('Tandem Rooms');
    expect(orchestraStrings('en').createTitle).toBe('Create Tandem Room');
    expect(orchestraStrings('en').newRoomBtn).toBe('+ New room');
    expect(sanitizeOrchestraRoomId('  Webbee Desktop #1!  ')).toBe('webbee-desktop-1');
  });
});

describe('orchestraRooms gateway contract & retry behavior', () => {
  it('builds strict POST /v1/agents/rooms/act payload with allowed fields only', () => {
    const body = buildOrchestraRoomActBody({
      op: 'join',
      room: 'webbee-desktop',
      version: 4,
      session: 'sess-abc',
      role: 'checks',
    });
    expect(body).toEqual({
      op: 'join',
      room: 'webbee-desktop',
      version: 4,
      session: 'sess-abc',
      role: 'checks',
    });
    expect(() =>
      buildOrchestraRoomActBody({
        op: 'join',
        room: 'webbee-desktop',
        version: 1,
        session: 'sess-abc',
        role: 'admin' as unknown as 'master',
      })
    ).toThrow(/Unsupported orchestra role/);
  });

  it('retries POST /v1/agents/rooms/act once on 409 conflict with fresh version', async () => {
    const actMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 409,
        ok: false,
        version: 7,
        rooms: [],
        conflict: true,
        detail: { conflict: true, version: 7, rooms: [] },
        error: 'version conflict',
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        version: 8,
        rooms: [{ id: 'webbee-desktop', name: 'Webbee Desktop' }],
      });

    const getRoomsMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      version: 7,
      rooms: [{ id: 'webbee-desktop', name: 'Webbee Desktop' }],
    });

    const transport: OrchestraRoomsTransport = {
      getRooms: getRoomsMock,
      getSessionRooms: vi.fn(),
      actRoom: actMock,
    };

    const res = await actOrchestraRoomWithRetry(
      {
        op: 'join',
        room: 'webbee-desktop',
        version: 5,
        session: 'sess-1',
        role: 'leads',
      },
      transport
    );

    expect(res.version).toBe(8);
    expect(getRoomsMock).toHaveBeenCalledTimes(1);
    expect(actMock).toHaveBeenCalledTimes(2);
    expect(actMock.mock.calls[0][0].version).toBe(5);
    expect(actMock.mock.calls[1][0].version).toBe(7);
  });

  it('surfaces 422 kernel detail verbatim without retrying', async () => {
    const actMock = vi.fn().mockResolvedValue({
      status: 422,
      ok: false,
      version: 2,
      rooms: [],
      detail: 'room already has a master',
      error: 'room already has a master',
    });

    const transport: OrchestraRoomsTransport = {
      getRooms: vi.fn(),
      getSessionRooms: vi.fn(),
      actRoom: actMock,
    };

    await expect(
      actOrchestraRoomWithRetry(
        { op: 'join', room: 'core', version: 2, session: 'sess-2', role: 'master' },
        transport
      )
    ).rejects.toMatchObject({
      statusCode: 422,
      message: 'room already has a master',
    });
    expect(actMock).toHaveBeenCalledTimes(1);
  });

  it('maps 403 / 502 / fetch failures into unavailable state (not "not in tandem")', async () => {
    const transport502: OrchestraRoomsTransport = {
      getRooms: vi.fn().mockResolvedValue({
        status: 502,
        ok: false,
        version: 0,
        rooms: [],
        error: 'kernel did not respond (502)',
      }),
      getSessionRooms: vi.fn(),
      actRoom: vi.fn(),
    };

    const state502 = await refreshOrchestraRoomState('sess-1', undefined, transport502);
    expect(state502.available).toBe(false);
    expect(formatOrchestraRoomChip(state502, 'ru')).toEqual({
      text: 'комнаты недоступны',
      kind: 'unavailable',
    });

    const transport403: OrchestraRoomsTransport = {
      getRooms: vi.fn(),
      getSessionRooms: vi.fn(),
      actRoom: vi.fn().mockResolvedValue({
        status: 403,
        ok: false,
        version: 0,
        rooms: [],
        error: "a role is given with the user's own sign-in only (403)",
      }),
    };

    await expect(
      actOrchestraRoom(
        { op: 'join', room: 'core', version: 1, session: 'sess-1', role: 'helps' },
        transport403
      )
    ).rejects.toBeInstanceOf(OrchestraRoomError);
  });

  it('sends the exact full active session_id (with tab suffix) in rooms/of, join, and leave', async () => {
    const fullSessionId = 'marathon-imp_u_tE-J9c_NxX-r8ff65fbc8014-s8aeedb';
    const resolved = resolveDesktopOrchestraSessionId(fullSessionId, 'imp_u_tE-J9c_NxX');
    expect(resolved).toBe(fullSessionId);
    expect(resolved).not.toBe('marathon-imp_u_tE-J9c_NxX-r8ff65fbc8014');
    expect(resolved).not.toBe('desktop-imp_u_tE-J9c_NxX');

    const getRoomsMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      version: 3,
      rooms: [{ id: 'desktop', name: 'Webbee Desktop' }],
    });
    const getSessionRoomsMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      version: 3,
      in: [{ room: 'desktop', name: 'Webbee Desktop', role: 'leads' }],
    });
    const actRoomMock = vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      version: 4,
      rooms: [{ id: 'desktop', name: 'Webbee Desktop' }],
    });

    const transport: OrchestraRoomsTransport = {
      getRooms: getRoomsMock,
      getSessionRooms: getSessionRoomsMock,
      actRoom: actRoomMock,
    };

    // 1) GET /v1/agents/rooms/of/{fullSessionId}
    const state = await refreshOrchestraRoomState(resolved, undefined, transport);
    expect(getSessionRoomsMock).toHaveBeenCalledWith(fullSessionId);
    expect(state.sessionId).toBe(fullSessionId);
    expect(state.inRooms).toEqual([{ room: 'desktop', name: 'Webbee Desktop', role: 'leads' }]);

    // 2) POST /v1/agents/rooms/act {op: "join", session: fullSessionId}
    await actOrchestraRoomWithRetry(
      {
        op: 'join',
        room: 'desktop',
        version: state.version,
        session: state.sessionId,
        role: 'leads',
      },
      transport
    );
    expect(actRoomMock).toHaveBeenNthCalledWith(1, {
      op: 'join',
      room: 'desktop',
      version: 3,
      session: fullSessionId,
      role: 'leads',
    });

    // 3) POST /v1/agents/rooms/act {op: "leave", session: fullSessionId}
    await actOrchestraRoomWithRetry(
      {
        op: 'leave',
        room: 'desktop',
        version: 4,
        session: state.sessionId,
      },
      transport
    );
    expect(actRoomMock).toHaveBeenNthCalledWith(2, {
      op: 'leave',
      room: 'desktop',
      version: 4,
      session: fullSessionId,
    });
  });
});
