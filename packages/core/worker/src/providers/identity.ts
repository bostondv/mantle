// The sign-in identity provider, from the environment alone: a sign-in starts before any household is known, so the front
// builds it without one. Mocks (the local "Sign in as" buttons) are refused outside ENV=local, like every mock provider.
import type { HostEnv } from '../env.ts';
import { GoogleIdentityProvider } from './google-identity.ts';
import { MockIdentityProvider } from './mock-misc.ts';
import type { IdentityProvider } from './types.ts';

export function identityFor(env: Pick<HostEnv, 'ENV' | 'IDENTITY_PROVIDER' | 'GOOGLE_CLIENT_ID' | 'GOOGLE_CLIENT_SECRET'>): IdentityProvider {
  switch (env.IDENTITY_PROVIDER) {
    case 'mock':
      if (env.ENV !== 'local') throw new Error('mock identity outside ENV=local');
      return new MockIdentityProvider(env);
    case 'google':
      return new GoogleIdentityProvider({ clientId: env.GOOGLE_CLIENT_ID ?? '', clientSecret: env.GOOGLE_CLIENT_SECRET ?? '' });
    default:
      throw new Error(`IDENTITY_PROVIDER=${String(env.IDENTITY_PROVIDER)} is not implemented`);
  }
}
