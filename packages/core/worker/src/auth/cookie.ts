// The session cookie's name and flags. No imports: the front and the household app both read them, so they agree.

/** Secure unless this is plain http in local mode (browsers and Safari refuse Secure cookies on http://localhost). */
export function cookieSecure(url: string, env: { ENV: string }): boolean {
  return new URL(url).protocol === 'https:' || env.ENV !== 'local';
}

/** `__Host-session` (Secure, Path=/, no Domain) when secure; plain `session` for local dev over http. */
export function sessionCookieName(url: string, env: { ENV: string }): string {
  return cookieSecure(url, env) ? '__Host-session' : 'session';
}
