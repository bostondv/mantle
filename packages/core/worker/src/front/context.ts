// What the front knows for one request: the options the host gave it, the household object stubs, the lobby and the
// directory. Built per request from the Worker's bindings (no household is loaded here).
import type { Context, Hono } from 'hono';
import type { HostEnv } from '../env.ts';
import type { HouseholdRpc } from '../household/do.ts';
import { parseCredential } from '../household/id.ts';
import { lobbyOf, type LobbyRpc } from '../lobby/rpc.ts';
import { SingleDirectory, type Directory } from '../tenancy.ts';

export interface FrontOptions {
  /**
   * The household that answers a request that names none: self `home`. `null`: the front answers the gate itself (401, or the
   * sign-in page) and never touches a household object for a request without credentials.
   */
  fixedHousehold?: string | null;
  /**
   * The household the local "Sign in as" buttons sign into (ENV=local with the mock identity only; see front/auth.tsx). Default:
   * fixedHousehold. Set it where no household is fixed: the hosted entry's `demo`. null: no dev sign-in.
   */
  devHousehold?: string | null;
  /** Who belongs where (tenancy.ts). Required when fixedHousehold is null. Default: the fixed household's own members. */
  directory?: Directory;
  /** A verified address the directory does not know. Default: back to /signin with `not_allowed` (cloud: sign-up, when open). */
  onUnknownEmail?: (c: Context<FrontEnv>, email: string, next: string) => Response | Promise<Response>;
  /** Mounts the host's own routes on the front, before the auth ones (cloud: sign-up, billing webhook, the operator admin). */
  routes?: (front: Hono<FrontEnv>) => void;
  /** Anyone may start a household: the sign-in page gets a Sign up tab, and /signup is there (else see signUpClosed). */
  signUpOpen?: boolean;
  /** What GET /signup answers while sign-up is not open (default: a redirect to /signin). */
  signUpClosed?: (c: Context<FrontEnv>) => Response | Promise<Response>;
  /** Mounts POST /api/operator/setup (the household file import). Self-hosted only. */
  operatorSetup?: boolean;
}

export type FrontEnv = { Bindings: HostEnv; Variables: { front: FrontContext; formAction?: string } };

export interface FrontContext {
  fixed: string | null;
  /** The household the local dev sign-in signs into (FrontOptions.devHousehold), or null. */
  devHousehold: string | null;
  directory: Directory;
  lobby: LobbyRpc;
  /** The household object's RPC surface (household/do.ts) for the id. */
  household(id: string): HouseholdRpc;
  options: FrontOptions;
}

export function householdStub(env: HostEnv, id: string): HouseholdRpc {
  return env.HOUSEHOLD.get(env.HOUSEHOLD.idFromName(id)) as unknown as HouseholdRpc;
}

/** The front's view of one request. `options.directory` is set by createFront (required when no household is fixed). */
export function frontContextFor(env: HostEnv, options: FrontOptions): FrontContext {
  const fixed = options.fixedHousehold ?? null;
  const devHousehold = options.devHousehold !== undefined ? options.devHousehold : fixed;
  const household = (id: string) => householdStub(env, id);
  const directory: Directory =
    options.directory ??
    new SingleDirectory(async (email) => {
      if (fixed === null) return null;
      const member = await household(fixed).memberByEmail(email);
      return member ? { household_id: fixed, member_id: member.member_id } : null;
    });
  return { fixed, devHousehold, directory, lobby: lobbyOf(env), household, options };
}

/** The household a credential names, or null. */
export async function householdOf(value: string, env: HostEnv): Promise<string | null> {
  const credential = await parseCredential(value, env.SESSION_KEY);
  return credential?.id ?? null;
}
