import React, { useState, useEffect, useRef } from 'react';
import { AlertCircle, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { HiveAtmosphere } from '@imperal/ui-kit';
import { ImperalLogo } from '@imperal/ui-kit/shell';
import { Button, IconButton, Input } from '@imperal/ui-kit/controls';
import { api, DeviceAuthResponse } from '../../lib/api';
import { isAuthRejectionError } from '../../lib/authBootstrap';
import { DEFAULT_PANEL_URL } from '../../lib/imperalConfig';
import { openExternalUrl } from '../../lib/bridge';
import { DevicePairingCard } from '../../components/DevicePairingCard';
import { PortalDots } from '../../components/PortalLoader';
import { tx } from '../../lib/i18n';
import { lastAccount, rememberLastAccount } from '../../lib/lastAccount';
import { UserAccount } from '../../types';

interface LoginScreenProps {
  onSuccess: (account: UserAccount) => void;
  notice?: string | null;
}

/** A sign-in failure in plain words: never a raw stack or status line. */
export function signInErrorText(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const status = /\b(401|403|429|5\d\d)\b/.exec(raw)?.[1];
  if (
    status === '401' ||
    status === '403' ||
    /invalid (credentials|email|password)|unauthori[sz]ed/i.test(raw)
  ) {
    return tx('loginScreen.wrong_email_or_password');
  }
  if (status === '429' || /too many|rate.?limit/i.test(raw)) {
    return tx('loginScreen.too_many_attempts_wait_a');
  }
  if (status && status.startsWith('5')) {
    return tx('loginScreen.the_sign_in_service_is');
  }
  if (
    /failed to fetch|network|timeout|offline|gateway transport error|gateway request failed|\btransient:|dns|connect|certificate|tls|ssl|proxy|econn|etimedout/i.test(
      raw
    )
  ) {
    return tx('loginScreen.no_connection_to_imperal_check');
  }
  return tx('loginScreen.could_not_sign_in_try');
}

type Step = 'email' | 'device' | 'password';

/**
 * Canonical Lit Hive Login Screen (1:1 parity with Webbee Desktop v0.2.30):
 *  1. Email step (pre-filled when remembered) -> Continue;
 *  2. Device confirmation step (code sent to the person's open devices / verification URL);
 *  3. Quiet fallback link to sign in with password when no other device is at hand.
 */
export const LoginScreen: React.FC<LoginScreenProps> = ({ onSuccess, notice }) => {
  const [email, setEmail] = useState(() => lastAccount());
  const [step, setStep] = useState<Step>(() => (lastAccount() ? 'device' : 'email'));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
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

  const stopDeviceFlow = () => {
    cancelledRef.current = true;
    clearPollTimer();
    setDeviceFlow(null);
    setLoading(false);
  };

  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      clearPollTimer();
    };
  }, []);

  useEffect(() => {
    if (email) return;
    let gone = false;
    void api
      .getStoredCredentials()
      .then((saved) => {
        const known = saved?.email?.trim();
        if (!gone && known) setEmail((typed) => typed || known);
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startDeviceFlow = async (account: string) => {
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);
    try {
      const auth = await Promise.race([
        api.startDeviceFlow(account),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 20_000)),
      ]);
      if (cancelledRef.current) return;
      setDeviceFlow(auth);

      const intervalSec = Math.max(auth.interval || 5, 3);
      const poll = async () => {
        if (cancelledRef.current) return;
        try {
          const res = await api.pollDeviceToken(auth.device_code, auth.code_verifier || '');
          if (cancelledRef.current) return;

          if (res.tokens) {
            try {
              if (res.tokens.access_token) {
                api.setToken(res.tokens.access_token);
                await api.saveCredentialsLocally(
                  res.tokens.access_token,
                  res.tokens.refresh_token,
                  res.tokens.expires_in
                );
              }
              const me = await api.getMe();
              const userId =
                me.user_id ||
                me.id ||
                (me as unknown as { imperal_id?: string }).imperal_id ||
                '';
              if (!me || !me.email || !userId) throw new Error('profile not confirmed');
              rememberLastAccount(me.email);
              if (res.tokens.access_token) {
                await api.saveCredentialsLocally(
                  res.tokens.access_token,
                  res.tokens.refresh_token,
                  res.tokens.expires_in,
                  me.email,
                  userId
                );
              }
              onSuccess(me);
            } catch (err) {
              if (isAuthRejectionError(err)) {
                await api.clearStoredCredentials().catch(() => {});
              }
              setDeviceFlow(null);
              setError(signInErrorText(err));
              setLoading(false);
            }
            return;
          }

          if (res.pending) {
            const nextDelay =
              res.error === 'slow_down' ? (intervalSec + 5) * 1000 : intervalSec * 1000;
            pollTimerRef.current = setTimeout(poll, nextDelay);
            return;
          } else if (res.error) {
            setError(
              res.error === 'expired_token'
                ? tx('loginScreen.the_code_expired_show_a')
                : res.error === 'access_denied'
                  ? tx('loginScreen.sign_in_was_declined_on')
                  : signInErrorText(new Error(String(res.error)))
            );
            setDeviceFlow(null);
            setLoading(false);
          }
        } catch (err: unknown) {
          if (!cancelledRef.current) {
            setError(signInErrorText(err));
            setLoading(false);
          }
        }
      };

      pollTimerRef.current = setTimeout(poll, intervalSec * 1000);
    } catch (err: unknown) {
      setError(signInErrorText(err));
      setLoading(false);
    }
  };

  useEffect(() => {
    if (step === 'device' && email.trim() && !deviceFlow) {
      void startDeviceFlow(email.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const goTo = (next: Step) => {
    stopDeviceFlow();
    setError(null);
    setStep(next);
  };

  const handleContinue = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = email.trim();
    if (!cleaned) return;
    rememberLastAccount(cleaned);
    setError(null);
    setStep('device');
    void startDeviceFlow(cleaned);
  };

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    clearPollTimer();
    cancelledRef.current = false;
    setLoading(true);
    setError(null);

    const cleanedEmail = email.trim();
    try {
      const tokens = await api.loginPassword(cleanedEmail, password);
      if (tokens.access_token) {
        api.setToken(tokens.access_token);
        await api.saveCredentialsLocally(
          tokens.access_token,
          tokens.refresh_token,
          tokens.expires_in,
          cleanedEmail
        );
      }
      const me = await api.getMe();
      const userId =
        me.user_id ||
        (me as unknown as { imperal_id?: string }).imperal_id ||
        me.id ||
        '';
      if (!me || !me.email || !userId) throw new Error('profile not confirmed');
      rememberLastAccount(me.email);
      if (tokens.access_token) {
        await api.saveCredentialsLocally(
          tokens.access_token,
          tokens.refresh_token,
          tokens.expires_in,
          me.email,
          userId
        );
      }
      onSuccess(me);
    } catch (err: unknown) {
      if (isAuthRejectionError(err)) {
        await api.clearStoredCredentials().catch(() => {});
      }
      setError(signInErrorText(err));
    } finally {
      setLoading(false);
    }
  };

  const forgotPasswordUrl = `${DEFAULT_PANEL_URL}/forgot-password`;
  const quietLink = 'text-xs text-muted hover:text-body transition-colors cursor-pointer';

  return (
    <div
      data-testid="login-screen"
      data-theme="dark"
      className="imp-portal-stage relative flex h-full w-full flex-col items-center overflow-y-auto px-4"
    >
      <HiveAtmosphere density="rich" />
      <div className="pointer-events-none fixed inset-0 z-10 imp-portal-veil" aria-hidden="true" />

      <div className="relative z-20 my-auto flex w-full shrink-0 justify-center py-6">
        <div
          data-suppress-global-glow="true"
          className="imp-portal-card w-full max-w-sm overflow-hidden"
        >
        <div className="imp-portal-card-rim" />

        <div className="px-7 py-8 sm:px-8">
          <div className="mb-6 flex flex-col items-center text-center">
            <div className="imp-portal-emblem mb-4">
              <ImperalLogo className="relative h-14 w-14" title="Imperal Cloud" />
            </div>
            <h1 className="text-base font-semibold tracking-tight text-body">
              {tx('loginScreen.welcome')}
            </h1>
            <p className="mt-1 text-xs text-muted">
              {step === 'device' && email.trim()
                ? tx('loginScreen.signing_in_as', { email: email.trim() })
                : tx('loginScreen.to_imperal_cloud_your_ai')}
            </p>
            {step !== 'email' && email.trim() && (
              <Button
                variant="ghost"
                size="xs"
                className="mt-1 text-muted"
                onClick={() => goTo('email')}
                data-testid="login-change-account"
              >
                {tx('loginScreen.change_account')}
              </Button>
            )}
          </div>

          {notice && !error && (
            <div
              role="status"
              className="mb-4 flex items-start gap-2.5 notice notice-info p-3 text-xs text-body"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
              <p className="leading-relaxed">{notice}</p>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2.5 notice notice-danger p-3 text-xs text-danger"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <p className="leading-relaxed">{error}</p>
            </div>
          )}

          {step === 'email' && (
            <form onSubmit={handleContinue} className="space-y-4">
              <Input
                id="imperal-login-email"
                type="email"
                autoComplete="email"
                autoFocus
                required
                aria-label={tx('loginScreen.email_label')}
                placeholder={tx('loginScreen.email_label')}
                value={email}
                maxLength={254}
                onChange={(e) => setEmail(e.target.value)}
                className="min-h-11 w-full"
              />
              <Button
                variant="primary"
                type="submit"
                disabled={!email.trim()}
                data-testid="login-continue-btn"
                className="min-h-11 w-full justify-center text-sm"
              >
                {tx('loginScreen.continue')}
              </Button>
            </form>
          )}

          {step === 'device' && (
            <div className="space-y-4">
              {deviceFlow ? (
                <DevicePairingCard
                  userCode={deviceFlow.user_code}
                  verificationUri={deviceFlow.verification_uri}
                  verificationUriComplete={deviceFlow.verification_uri_complete}
                />
              ) : loading ? (
                <div className="flex justify-center py-6">
                  <PortalDots />
                </div>
              ) : (
                <Button
                  variant="primary"
                  onClick={() => void startDeviceFlow(email.trim())}
                  data-testid="login-new-code-btn"
                  className="min-h-11 w-full justify-center text-sm"
                >
                  {tx('loginScreen.new_code')}
                </Button>
              )}
            </div>
          )}

          {step === 'password' && (
            <form onSubmit={handlePasswordLogin} className="space-y-4">
              {!email.trim() && (
                <Input
                  id="imperal-login-email"
                  type="email"
                  autoComplete="email"
                  required
                  aria-label={tx('loginScreen.email_label')}
                  placeholder={tx('loginScreen.email_label')}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="min-h-11 w-full"
                />
              )}
              <div className="relative">
                <Input
                  id="imperal-login-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  autoFocus
                  required
                  aria-label={tx('loginScreen.password_label')}
                  placeholder={tx('loginScreen.password_label')}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="min-h-11 w-full pl-3.5 pr-11"
                />
                <IconButton
                  size="lg"
                  onClick={() => setShowPassword((prev) => !prev)}
                  pressed={showPassword}
                  label={
                    showPassword
                      ? tx('loginScreen.hide_password')
                      : tx('loginScreen.show_password')
                  }
                  icon={showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  className="absolute right-1 top-1/2 -translate-y-1/2 text-muted"
                />
              </div>
              <Button
                variant="primary"
                type="submit"
                disabled={loading}
                data-testid="login-submit-btn"
                className="min-h-11 w-full justify-center text-sm"
              >
                {loading ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <span>{tx('loginScreen.sign_in')}</span>
                )}
              </Button>
              <div className="flex justify-center">
                <a
                  href={forgotPasswordUrl}
                  onClick={(e) => {
                    e.preventDefault();
                    void openExternalUrl(forgotPasswordUrl);
                  }}
                  className={`${quietLink} hover:underline`}
                >
                  {tx('loginScreen.forgot_password')}
                </a>
              </div>
            </form>
          )}

          <div className="mt-5 flex justify-center border-t divide-hairline pt-4">
            {step === 'password' ? (
              <Button
                variant="ghost"
                size="xs"
                className="text-muted"
                onClick={() => goTo(email.trim() ? 'device' : 'email')}
              >
                {tx('loginScreen.use_other_device')}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="xs"
                className="text-muted"
                onClick={() => goTo('password')}
                data-testid="login-use-password"
              >
                {tx('loginScreen.use_password')}
              </Button>
            )}
          </div>
        </div>
        </div>
      </div>

      <p className="imp-portal-footnote relative z-20 shrink-0 mt-4 pt-2 pb-2 text-center text-2xs">
        © Imperal, Inc.
      </p>
    </div>
  );
};
