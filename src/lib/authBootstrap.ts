import { ApiRequestError } from './api';
import type { UserAccount } from '../types';

export interface WalletSummary {
  balance: number;
  plan: string;
  status: string;
  cap: number;
  included_tokens: number;
}

export type DesktopWalletSummary = WalletSummary;

export interface StoredBootCredentials {
  token: string;
  signed_in?: boolean;
  email: string;
  nickname?: string;
  plan?: string;
  plan_status?: string;
  user_id?: string;
}

export interface BootWalletPayload {
  balance: number;
  balance_tokens?: number;
  plan: string;
  status: string;
  cap?: number;
  included_tokens?: number;
}

export interface AuthBootstrapClient {
  getStoredCredentials(): Promise<StoredBootCredentials | null>;
  getMe(): Promise<UserAccount>;
  getWallet(): Promise<BootWalletPayload>;
  setToken(token: string | null): void;
}

export interface BootAuthResult {
  user: UserAccount | null;
  wallet: DesktopWalletSummary | null;
}

export function isAuthRejectionError(err: unknown): boolean {
  return err instanceof ApiRequestError && err.status === 401;
}

/**
 * Builds an instant 0 ms local-first UserAccount directly from sealed local credentials
 * so the UI mounts and hydrates SQLite (chats, messages, live agents, projects) immediately
 * without waiting on network round-trips (Telegram-style instant startup).
 */
export function buildInstantUserFromStoredCredentials(
  creds: StoredBootCredentials | null
): UserAccount | null {
  if (!creds || (!creds.token && !creds.signed_in)) {
    return null;
  }
  const uid = (creds.user_id || '').trim();
  const email = (creds.email || '').trim();
  return {
    signed_in: true,
    user_id: uid,
    imperal_id: uid || undefined,
    id: uid || undefined,
    email,
    nickname: creds.nickname || (email ? email.split('@')[0] : 'User'),
    plan: creds.plan || 'free',
    plan_status: creds.plan_status || 'active',
  };
}

/**
 * Background revalidation of an already-hydrated local session.
 * Runs `getMe()` and `getWallet()` in parallel:
 * - On success: returns updated `user` + `wallet`.
 * - On terminal 401: returns `{ revoked: true, user: null, wallet: null }` so caller clears local store.
 * - On transient network/5xx error: returns `{ revoked: false, user: null, wallet: null }` (keeps offline session intact).
 */
export async function revalidateBootAuthSession(
  client: AuthBootstrapClient
): Promise<{ revoked: boolean; user: UserAccount | null; wallet: DesktopWalletSummary | null }> {
  try {
    const [me, w] = await Promise.all([
      client.getMe(),
      client.getWallet().catch(() => null),
    ]);
    const balance = w ? (w.balance_tokens ?? w.balance) : undefined;
    const wallet: DesktopWalletSummary | null = w
      ? {
          balance: w.balance,
          plan: w.plan,
          status: w.status,
          cap: w.cap ?? 0,
          included_tokens: w.included_tokens ?? 0,
        }
      : null;
    return {
      revoked: false,
      user: { ...me, balance, balance_tokens: balance },
      wallet,
    };
  } catch (err) {
    if (isAuthRejectionError(err)) {
      client.setToken(null);
      return { revoked: true, user: null, wallet: null };
    }
    return { revoked: false, user: null, wallet: null };
  }
}

export async function resolveBootAuthSession(
  client: AuthBootstrapClient
): Promise<BootAuthResult> {
  const creds = await client.getStoredCredentials();
  const localUser = buildInstantUserFromStoredCredentials(creds);
  if (!localUser) {
    return { user: null, wallet: null };
  }

  const reval = await revalidateBootAuthSession(client);
  if (reval.revoked) {
    return { user: null, wallet: null };
  }
  if (reval.user) {
    return { user: reval.user, wallet: reval.wallet };
  }

  // Preserve offline fallback for transient network / 5xx errors (never fabricate a fake email)
  return {
    user: localUser,
    wallet: null,
  };
}
