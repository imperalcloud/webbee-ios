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
import { HiveAtmosphere } from '@imperal/ui-kit';
import { ImperalLogo } from '@imperal/ui-kit/shell';
import { Button, Input } from '@imperal/ui-kit/controls';
import { api, DeviceAuthResponse } from '../../lib/api';
import { DEFAULT_PANEL_URL } from '../../lib/imperalConfig';
import { openExternalUrl } from '../../lib/bridge';
import { usePlatformCapabilities } from '../mobile/platform';
import { UserAccount } from '../../types';

interface LoginScreenProps {
  onSuccess: (account: UserAccount) => void;
}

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
      const auth = await api.startDeviceFlow(email.trim() || undefined);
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
              if (res.tokens.access_token) {
                api.setToken(res.tokens.access_token);
              }
              const me = await api.getMe();
              if (me && me.email) {
                userEmail = me.email;
              }
              const userId =
                me.user_id ||
                me.id ||
                (me as unknown as { imperal_id?: string }).imperal_id ||
                '';
              if (res.tokens.access_token) {
                await api.saveCredentialsLocally(
                  res.tokens.access_token,
                  res.tokens.refresh_token,
                  res.tokens.expires_in,
                  userEmail,
                  userId
                );
              }
              onSuccess(me);
            } catch (err) {
              console.warn('Profile fetch fallback:', err);
              if (res.tokens.access_token) {
                await api.saveCredentialsLocally(
                  res.tokens.access_token,
                  res.tokens.refresh_token,
                  res.tokens.expires_in,
                  userEmail || 'user@imperal.io',
                  ''
                );
              }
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
      if (tokens.access_token) {
        api.setToken(tokens.access_token);
      }
      const me = await api.getMe();
      const userId =
        me.user_id ||
        (me as unknown as { imperal_id?: string }).imperal_id ||
        me.id ||
        '';
      if (tokens.access_token) {
        await api.saveCredentialsLocally(
          tokens.access_token,
          tokens.refresh_token,
          tokens.expires_in,
          email.trim(),
          userId
        );
      }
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
      if (!creds || (!creds.token && !creds.signed_in)) {
        throw new Error('No saved credentials found in OS Keychain');
      }
      if (creds.token) {
        api.setToken(creds.token);
      }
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
      className="relative flex min-h-[100dvh] w-screen flex-col items-center justify-center overflow-y-auto pane-app px-4 py-8"
    >
      <HiveAtmosphere density="calm" className="imp-login-hive" />
      <div className="pointer-events-none fixed inset-0 z-[15] imp-login-scrim" aria-hidden="true" />

      <div
        data-suppress-global-glow="true"
        className="relative z-20 w-full max-w-[392px] overflow-hidden rounded-2xl border divide-hairline pane-glass shadow-2xl"
      >
        <div className="h-[3px] w-full fill-primary" />

        <div className="px-7 py-8 sm:px-8">
          <div className="mb-7 flex flex-col items-center text-center">
            <div className="mb-5 flex items-center justify-center text-body">
              <ImperalLogo className="h-[64px] w-[64px]" title="Imperal Cloud" />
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
              className="mb-5 flex items-start gap-2.5 notice notice-danger p-3 text-xs text-danger"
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
                <Input
                  id="imperal-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  size="lg"
                  placeholder="your@email.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="min-h-[44px] w-full"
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
                  <Button
                    type="button"
                    variant="link"
                    size="xs"
                    onClick={() => void openExternalUrl(forgotPasswordUrl)}
                  >
                    Forgot your password?
                  </Button>
                </div>
                <Input
                  id="imperal-login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  size="lg"
                  placeholder="••••••••"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="min-h-[44px] w-full"
                  trailing={
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => setShowPassword((prev) => !prev)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="h-9 w-9 p-0"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" />
                      ) : (
                        <Eye className="h-4 w-4" />
                      )}
                    </Button>
                  }
                />
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={loading}
                data-testid="login-submit-btn"
                className="mt-2 min-h-[44px] w-full justify-center"
              >
                {loading ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <span>Sign In</span>
                )}
              </Button>
            </form>
          ) : (
            <div className="space-y-4">
              {!deviceFlow ? (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  onClick={handleStartDeviceFlow}
                  disabled={loading}
                  className="min-h-[44px] w-full justify-center"
                >
                  {loading ? (
                    <RefreshCw className="h-4 w-4 animate-spin" />
                  ) : (
                    <>
                      <span>Start Browser Authorization</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </>
                  )}
                </Button>
              ) : (
                <div className="space-y-4 surface border p-4 text-center">
                  <p className="text-xs text-muted">Open verification page in your browser:</p>
                  <Button
                    type="button"
                    variant="link"
                    onClick={() =>
                      void openExternalUrl(
                        deviceFlow.verification_uri_complete || deviceFlow.verification_uri
                      )
                    }
                    className="min-h-[44px]"
                  >
                    <span>{deviceFlow.verification_uri}</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </Button>

                  <div className="my-2 flex flex-col items-center">
                    <span className="text-[10px] uppercase tracking-wider text-muted">
                      Confirmation Code
                    </span>
                    <div className="mt-1 surface border px-4 py-2 font-mono text-xl font-bold tracking-widest text-body">
                      {deviceFlow.user_code}
                    </div>
                  </div>

                  <div className="flex items-center justify-center gap-2 text-xs text-muted">
                    <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" />
                    <span>Waiting for authorization in browser...</span>
                  </div>
                </div>
              )}

              <Button
                type="button"
                variant="secondary"
                onClick={() => handleModeChange('password')}
                className="min-h-[44px] w-full justify-center"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Email &amp; Password</span>
              </Button>
            </div>
          )}

          {!platformCaps.isMobile && mode === 'password' && (
            <div className="mt-5 flex items-center justify-between gap-2 border-t divide-hairline pt-4 text-xs">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={() => handleModeChange('device')}
                disabled={loading}
              >
                <ExternalLink className="h-3 w-3" />
                <span>Browser sign-in</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                onClick={handleConnectLocalCli}
                disabled={loading}
              >
                <ShieldCheck className="h-3.5 w-3.5 text-success" />
                <span>Use CLI session</span>
              </Button>
            </div>
          )}
        </div>
      </div>

      <p className="relative z-20 mt-6 text-center text-xs text-muted">
        Imperal Cloud · the ICNLI AI Cloud OS · © 2026 Imperal, Inc.
      </p>
    </div>
  );
};
