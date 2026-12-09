import React, { useState, useEffect, useRef } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { api, DEFAULT_PANEL_URL, DeviceAuthResponse } from '../../lib/api';
import { openExternalUrl } from '../../lib/bridge';
import { ImperalLogo } from '../../components/BrandIcons';
import { usePlatformCapabilities } from '../mobile/platform';
import { UserAccount } from '../../types';

interface LoginScreenProps {
  onSuccess: (account: UserAccount) => void;
}

const GRID_BG_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96" fill="none">
    <path d="M0 48L48 0L96 48L48 96Z" stroke="rgba(148,163,184,0.08)" stroke-width="1"/>
    <path d="M48 39L55.8 43.5V52.5L48 57L40.2 52.5V43.5L48 39Z" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>
    <circle cx="48" cy="48" r="3" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>
    <circle cx="0" cy="0" r="1.5" fill="rgba(79,134,247,0.22)"/>
    <circle cx="96" cy="96" r="1.5" fill="rgba(79,134,247,0.22)"/>
  </svg>`
);

export const LoginScreen: React.FC<LoginScreenProps> = ({ onSuccess }) => {
  const platformCaps = usePlatformCapabilities();
  const [mode, setMode] = useState<'password' | 'device'>('password');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [deviceFlow, setDeviceFlow] = useState<DeviceAuthResponse | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelledRef = useRef(false);

  const clearPollTimer = () => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      clearPollTimer();
    };
  }, []);

  const handleStartDeviceFlow = async () => {
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    try {
      const auth = await api.startDeviceFlow();
      if (cancelledRef.current) return;
      setDeviceFlow(auth);

      const intervalSec = Math.max(auth.interval || 5, 3);
      const poll = async () => {
        if (cancelledRef.current) return;
        try {
          const res = await api.pollDeviceToken(auth.device_code, auth.code_verifier || '');
          if (cancelledRef.current) return;

          if (res.tokens) {
            let userEmail = email;
            try {
              api.setToken(res.tokens.access_token);
              const me = await api.getMe();
              if (me && me.email) {
                userEmail = me.email;
              }
              const userId =
                me.user_id ||
                me.id ||
                (me as unknown as { imperal_id?: string }).imperal_id ||
                '';
              await api.saveCredentialsLocally(
                res.tokens.access_token,
                res.tokens.refresh_token,
                res.tokens.expires_in,
                userEmail,
                userId
              );
              onSuccess(me);
            } catch (err) {
              console.warn('Profile fetch fallback:', err);
              await api.saveCredentialsLocally(
                res.tokens.access_token,
                res.tokens.refresh_token,
                res.tokens.expires_in,
                userEmail || 'user@imperal.io',
                ''
              );
              onSuccess({
                signed_in: true,
                email: userEmail || 'user@imperal.io',
                nickname: 'Imperal User',
                plan: 'developer',
                plan_status: 'active',
              });
            }
            return;
          }

          if (res.pending) {
            const nextDelay =
              res.error === 'slow_down' ? (intervalSec + 5) * 1000 : intervalSec * 1000;
            pollTimerRef.current = setTimeout(poll, nextDelay);
            return;
          } else if (res.error) {
            setError(`Device login error: ${res.error}`);
            setLoading(false);
          }
        } catch (err: unknown) {
          if (!cancelledRef.current) {
            setError(err instanceof Error ? err.message : 'Polling failed');
            setLoading(false);
          }
        }
      };

      pollTimerRef.current = setTimeout(poll, intervalSec * 1000);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to start device flow');
      setLoading(false);
    }
  };

  const handleModeChange = (nextMode: 'password' | 'device') => {
    clearPollTimer();
    cancelledRef.current = false;
    setMode(nextMode);
    setError(null);
    if (nextMode === 'device' && !deviceFlow) {
      void handleStartDeviceFlow();
    }
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);

    try {
      const tokens = await api.loginPassword(email.trim(), password);
      api.setToken(tokens.access_token);
      const me = await api.getMe();
      const userId =
        me.user_id ||
        (me as unknown as { imperal_id?: string }).imperal_id ||
        me.id ||
        '';
      await api.saveCredentialsLocally(
        tokens.access_token,
        tokens.refresh_token,
        tokens.expires_in,
        email.trim(),
        userId
      );
      onSuccess(me);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleConnectLocalCli = async () => {
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    try {
      const creds = await api.getStoredCredentials();
      if (!creds || !creds.token) {
        throw new Error('No saved credentials found in ~/.imperal/credentials.json or OS Keychain');
      }
      api.setToken(creds.token);
      const me = await api.getMe();
      onSuccess(me);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to read local credentials');
    } finally {
      setLoading(false);
    }
  };

  const forgotPasswordUrl = `${DEFAULT_PANEL_URL}/forgot-password`;

  return (
    <div
      data-testid="login-screen"
      className="relative flex min-h-[100dvh] w-screen flex-col items-center justify-center overflow-y-auto bg-app px-4 py-8"
      style={{
        backgroundImage: `radial-gradient(circle at 50% 25%, rgba(79, 134, 247, 0.08), transparent 55%), url("data:image/svg+xml,${GRID_BG_SVG}")`,
        backgroundSize: '100% 100%, 96px 96px',
      }}
    >
      {/* Drag region for macOS frameless window on login screen */}
      <div
        data-tauri-drag-region
        className="fixed inset-x-0 top-0 h-10 z-10"
        aria-hidden="true"
      />

      <div className="relative z-20 w-full max-w-[392px] overflow-hidden rounded-2xl border border-hair bg-panel shadow-[0_24px_70px_rgba(0,0,0,0.45)]">
        {/* Signature Imperal Panel top blue accent bar */}
        <div className="h-[3px] w-full bg-[var(--imp-color-primary,#4f86f7)]" />

        <div className="px-7 py-8 sm:px-8">
          {/* Official Imperal Logo + Panel Login Heading */}
          <div className="mb-7 flex flex-col items-center text-center">
            <div className="mb-5 flex items-center justify-center text-body">
              <ImperalLogo className="h-[84px] w-[84px]" title="Imperal Cloud" />
            </div>
            <h1 className="text-[16px] font-semibold tracking-tight text-body">
              Welcome to your AI Cloud OS
            </h1>
            <p className="mt-1 text-[13px] text-muted">
              Sign in to continue
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 flex items-start gap-2.5 rounded-xl border border-[var(--imp-color-danger)]/35 bg-[var(--imp-color-danger)]/10 p-3 text-xs text-[var(--imp-color-danger)]"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          {mode === 'password' ? (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              <div>
                <label
                  htmlFor="imperal-login-email"
                  className="mb-1.5 block text-xs font-medium text-muted"
                >
                  Email
                </label>
                <input
                  id="imperal-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  placeholder="your@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-hair bg-app px-3.5 py-2.5 text-sm text-body placeholder:text-muted/60 transition-colors focus:border-[var(--imp-color-primary,#4f86f7)] focus:outline-none focus:ring-2 focus:ring-[var(--imp-color-primary,#4f86f7)]/25"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between gap-2">
                  <label
                    htmlFor="imperal-login-password"
                    className="block text-xs font-medium text-muted"
                  >
                    Password
                  </label>
                  <a
                    href={forgotPasswordUrl}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => {
                      e.preventDefault();
                      void openExternalUrl(forgotPasswordUrl);
                    }}
                    className="inline-flex min-h-[28px] items-center text-xs font-medium text-[var(--imp-color-primary,#4f86f7)] hover:underline"
                  >
                    Forgot your password?
                  </a>
                </div>
                <div className="relative">
                  <input
                    id="imperal-login-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="min-h-[44px] w-full rounded-xl border border-hair bg-app pl-3.5 pr-11 py-2.5 text-sm text-body placeholder:text-muted/60 transition-colors focus:border-[var(--imp-color-primary,#4f86f7)] focus:outline-none focus:ring-2 focus:ring-[var(--imp-color-primary,#4f86f7)]/25"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex h-10 w-10 items-center justify-center rounded-lg text-muted hover:text-body transition-colors"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                data-testid="login-submit-btn"
                className="mt-2 min-h-[44px] flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--imp-color-primary,#4f86f7)] px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50"
              >
                {loading ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Sign In</span>
                )}
              </button>
            </form>
          ) : (
            <div className="space-y-4">
              {!deviceFlow ? (
                <button
                  type="button"
                  onClick={handleStartDeviceFlow}
                  disabled={loading}
                  className="min-h-[44px] flex w-full items-center justify-center gap-2 rounded-xl bg-[var(--imp-color-primary,#4f86f7)] px-4 py-2.5 text-sm font-semibold text-white hover:opacity-95 transition disabled:opacity-50"
                >
                  {loading ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <span>Start Browser Authorization</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              ) : (
                <div className="space-y-4 rounded-xl border border-hair bg-app p-4 text-center">
                  <p className="text-xs text-muted">Open verification page in your browser:</p>
                  <a
                    href={deviceFlow.verification_uri_complete || deviceFlow.verification_uri}
                    target="_blank"
                    rel="noreferrer"
                    onClick={(e) => {
                      e.preventDefault();
                      void openExternalUrl(
                        deviceFlow.verification_uri_complete || deviceFlow.verification_uri
                      );
                    }}
                    className="min-h-[44px] inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--imp-color-primary,#4f86f7)] hover:underline"
                  >
                    <span>{deviceFlow.verification_uri}</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>

                  <div className="my-2 flex flex-col items-center">
                    <span className="text-[10px] uppercase tracking-wider text-muted">
                      Confirmation Code
                    </span>
                    <div className="mt-1 rounded-lg border border-hair bg-panel px-4 py-2 font-mono text-xl font-bold tracking-widest text-body">
                      {deviceFlow.user_code}
                    </div>
                  </div>

                  <div className="flex items-center justify-center gap-2 text-xs text-muted">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-[var(--imp-color-primary,#4f86f7)]" />
                    <span>Waiting for authorization in browser...</span>
                  </div>
                </div>
              )}

              <button
                type="button"
                onClick={() => handleModeChange('password')}
                className="min-h-[40px] flex w-full items-center justify-center gap-1.5 rounded-xl border border-hair bg-app px-3 py-2 text-xs font-medium text-muted hover:text-body transition-colors"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Email &amp; Password</span>
              </button>
            </div>
          )}

          {/* Subtle desktop-native SSO helpers (quiet, preserves 1:1 panel card clarity) */}
          {!platformCaps.isMobile && mode === 'password' && (
            <div className="mt-5 flex items-center justify-between gap-2 border-t border-hair pt-4 text-[11px]">
              <button
                type="button"
                onClick={() => handleModeChange('device')}
                disabled={loading}
                className="inline-flex min-h-[32px] items-center gap-1 text-muted hover:text-body transition-colors"
              >
                <ExternalLink className="h-3 w-3" />
                <span>Browser sign-in</span>
              </button>
              <button
                type="button"
                onClick={handleConnectLocalCli}
                disabled={loading}
                className="inline-flex min-h-[32px] items-center gap-1 text-muted hover:text-body transition-colors"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-[var(--imp-color-success)]" />
                <span>Use CLI session</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Exact Imperal Panel footer */}
      <p className="relative z-20 mt-6 text-center text-[12px] text-muted">
        Imperal Cloud · the ICNLI AI Cloud OS · © 2026 Imperal, Inc.
      </p>
    </div>
  );
};
