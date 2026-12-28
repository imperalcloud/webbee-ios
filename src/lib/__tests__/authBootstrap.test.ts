import { describe, it, expect, vi } from 'vitest';
import { ApiRequestError } from '../api';
import {
  buildInstantUserFromStoredCredentials,
  revalidateBootAuthSession,
  resolveBootAuthSession,
  type AuthBootstrapClient,
} from '../authBootstrap';

function makeClient(overrides: Partial<AuthBootstrapClient> = {}): AuthBootstrapClient {
  return {
    getStoredCredentials: vi.fn().mockResolvedValue({
      token: 'stored_jwt',
      email: 'admin@imperal.io',
      nickname: 'Admin',
      plan: 'pro',
      plan_status: 'active',
      user_id: 'imp_u_123',
    }),
    getMe: vi.fn().mockResolvedValue({
      signed_in: true,
      user_id: 'imp_u_123',
      email: 'admin@imperal.io',
      nickname: 'Admin',
      plan: 'pro',
      plan_status: 'active',
    }),
    getWallet: vi.fn().mockResolvedValue({
      balance: 1000,
      balance_tokens: 1000,
      plan: 'pro',
      status: 'active',
      cap: 5000,
      included_tokens: 5000,
    }),
    setToken: vi.fn(),
    ...overrides,
  };
}

describe('resolveBootAuthSession', () => {
  it('returns null user and clears token when getMe rejects with HTTP 401', async () => {
    const client = makeClient({
      getMe: vi.fn().mockRejectedValue(new ApiRequestError(401, 'Session expired')),
    });

    const result = await resolveBootAuthSession(client);

    expect(result).toEqual({ user: null, wallet: null });
    expect(client.setToken).toHaveBeenCalledWith(null);
  });

  it('preserves cached offline fallback when getMe fails with a network error', async () => {
    const client = makeClient({
      getMe: vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });

    const result = await resolveBootAuthSession(client);

    expect(result.wallet).toBeNull();
    expect(result.user).toEqual({
      signed_in: true,
      user_id: 'imp_u_123',
      imperal_id: 'imp_u_123',
      id: 'imp_u_123',
      email: 'admin@imperal.io',
      nickname: 'Admin',
      plan: 'pro',
      plan_status: 'active',
    });
    expect(client.setToken).not.toHaveBeenCalled();
  });

  it('preserves cached offline fallback when getMe fails with HTTP 503', async () => {
    const client = makeClient({
      getMe: vi.fn().mockRejectedValue(new ApiRequestError(503, 'Service Unavailable')),
    });

    const result = await resolveBootAuthSession(client);

    expect(result.user?.signed_in).toBe(true);
    expect(result.user?.email).toBe('admin@imperal.io');
    expect(client.setToken).not.toHaveBeenCalled();
  });

  it('returns user and wallet on successful boot authentication', async () => {
    const client = makeClient();

    const result = await resolveBootAuthSession(client);

    expect(result.user?.signed_in).toBe(true);
    expect(result.user?.balance).toBe(1000);
    expect(result.wallet).toEqual({
      balance: 1000,
      plan: 'pro',
      status: 'active',
      cap: 5000,
      included_tokens: 5000,
    });
  });

  it('returns null user when no stored credentials exist', async () => {
    const client = makeClient({
      getStoredCredentials: vi.fn().mockResolvedValue(null),
    });

    const result = await resolveBootAuthSession(client);

    expect(result).toEqual({ user: null, wallet: null });
    expect(client.getMe).not.toHaveBeenCalled();
  });
});

describe('0 ms instant boot & background revalidation', () => {
  it('buildInstantUserFromStoredCredentials builds canonical user immediately from sealed creds', () => {
    expect(buildInstantUserFromStoredCredentials(null)).toBeNull();
    expect(
      buildInstantUserFromStoredCredentials({
        token: '',
        signed_in: false,
        email: 'a@imperal.io',
      })
    ).toBeNull();

    const instant = buildInstantUserFromStoredCredentials({
      token: '',
      signed_in: true,
      email: 'val@imperal.io',
      user_id: 'imp_u_val',
      plan: 'pro',
      plan_status: 'active',
    });
    expect(instant).toEqual({
      signed_in: true,
      user_id: 'imp_u_val',
      imperal_id: 'imp_u_val',
      id: 'imp_u_val',
      email: 'val@imperal.io',
      nickname: 'val',
      plan: 'pro',
      plan_status: 'active',
    });
  });

  it('revalidateBootAuthSession marks revoked on 401 and keeps offline session on transient error', async () => {
    const client401 = makeClient({
      getMe: vi.fn().mockRejectedValue(new ApiRequestError(401, 'Revoked')),
    });
    const r401 = await revalidateBootAuthSession(client401);
    expect(r401).toEqual({ revoked: true, user: null, wallet: null });
    expect(client401.setToken).toHaveBeenCalledWith(null);

    const clientOffline = makeClient({
      getMe: vi.fn().mockRejectedValue(new TypeError('offline')),
    });
    const rOff = await revalidateBootAuthSession(clientOffline);
    expect(rOff).toEqual({ revoked: false, user: null, wallet: null });
    expect(clientOffline.setToken).not.toHaveBeenCalled();

    const clientOk = makeClient();
    const rOk = await revalidateBootAuthSession(clientOk);
    expect(rOk.revoked).toBe(false);
    expect(rOk.user?.balance).toBe(1000);
    expect(rOk.wallet?.balance).toBe(1000);
  });
});
