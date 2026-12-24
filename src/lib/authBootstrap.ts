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

export async function resolveBootAuthSession(
  client: AuthBootstrapClient
): Promise<BootAuthResult> {
  const creds = await client.getStoredCredentials();
  if (!creds || (!creds.token && !creds.signed_in)) {
    return { user: null, wallet: null };
  }

  try {
    const me = await client.getMe();
    let balance: number | undefined;
    let wallet: DesktopWalletSummary | null = null;
    try {
      const w = await client.getWallet();
      balance = w.balance_tokens ?? w.balance;
      wallet = {
        balance: w.balance,
        plan: w.plan,
        status: w.status,
        cap: w.cap ?? 0,
        included_tokens: w.included_tokens ?? 0,
      };
    } catch {
      // Wallet fetch is optional on startup
    }
    return {
      user: { ...me, balance, balance_tokens: balance },
      wallet,
    };
  } catch (err) {
    // If the gateway explicitly returned HTTP 401 even after Rust's automatic
    // proactive + reactive refresh, the session is genuinely invalid/revoked:
    // do NOT fall back to a fake signed-in local user (which would spam 401s).
    if (isAuthRejectionError(err)) {
      client.setToken(null);
      return { user: null, wallet: null };
    }

    // Preserve offline fallback for transient network / 5xx errors (never fabricate a fake email)
    return {
      user: {
        signed_in: true,
        user_id: creds.user_id || '',
        email: creds.email || '',
        nickname: creds.nickname || (creds.email ? creds.email.split('@')[0] : 'User'),
        plan: creds.plan || 'pro',
        plan_status: creds.plan_status || 'active',
      },
      wallet: null,
    };
  }
}
