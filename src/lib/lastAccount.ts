/**
 * The account this app was last signed in to, kept on this device only so a sign-in request
 * reaches the person's open devices immediately without re-typing the email.
 */
const KEY = 'webbee.last_account';

export function rememberLastAccount(email: string | null | undefined): void {
  const v = (email || '').trim();
  if (!v || v.length > 254) return;
  try {
    window.localStorage.setItem(KEY, v);
  } catch {
    // ignore storage errors
  }
}

export function lastAccount(): string {
  try {
    return window.localStorage.getItem(KEY) || '';
  } catch {
    return '';
  }
}
