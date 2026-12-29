import type { Context, MiddlewareHandler } from 'hono';
import type { Member, Role } from '@fd/shared';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';

/**
 * Who a session is, for permissions (the matrix is in the design doc, docs/design/per-user-sync.md):
 *  - primary: the one adult the household names (household_settings.primary_member). Everything an adult can do, plus the
 *    household Google duties (family calendar, meals on it, household chores list, Drive backup) and the transfer.
 *  - adult: a phone or laptop session whose member is an active adult with an email. Household basics, their own Google
 *    connection and calendar, their own lists and chores.
 *  - frame: everyone else: a wall frame, and a session whose member is a kid or not in the household.
 *
 * A wall frame (not a kid's phone) may also change a few family-safe settings while the household allows it: see familyWrite.
 * Requires a session (`session` and `household` set by the gate and index.ts).
 */
type Ctx = Context<AppEnv>;

/** The signed-in adult making the request, or null (a frame, a kid, or no session). */
export function adultOf(c: Ctx): Member | null {
  const s = c.var.session;
  if (!s || s.kind !== 'phone' || !s.member_id) return null;
  const m = memberById(c.var.household, s.member_id);
  return m && !m.kid && m.email ? m : null;
}

/** The role of the request's session. A request without a session is a frame, which is the least it may do. */
export function roleOf(c: Ctx): Role {
  const me = adultOf(c);
  if (!me) return 'frame';
  return me.id === c.var.household.primaryMember ? 'primary' : 'adult';
}

/** Route guard: 401 without a session, 403 for frames (and anyone who is not an adult). */
export const requireAdult: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.session) return c.json({ error: 'unauthorized' }, 401);
  if (roleOf(c) === 'frame') return c.json({ error: 'forbidden', message: 'Only a signed-in adult can change the household.' }, 403);
  await next();
};

/** Route guard: 401 without a session, 403 for everyone but the primary. */
export const requirePrimary: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!c.var.session) return c.json({ error: 'unauthorized' }, 401);
  if (roleOf(c) !== 'primary') return c.json({ error: 'forbidden', message: 'Only the primary member can do this.' }, 403);
  await next();
};

/** Who is writing, as household_log names them: the adult's member id, else the wall frame (`frame:<device name>`). */
export const writerOf = (c: Ctx): string => adultOf(c)?.id ?? `frame:${c.var.session!.device_name}`;

/**
 * Route guard for a family-safe write: an adult, or a wall frame while "Allow family settings on frames" is on and the request
 * holds only `fields` (and passes `also`). A frame request with anything else is refused whole. A kid's phone is refused.
 * Runs before the body's validator, which would drop unknown fields unseen.
 */
export function familyWrite(fields: readonly string[], also: (body: Record<string, unknown>) => boolean = () => true): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const s = c.var.session;
    if (!s) return c.json({ error: 'unauthorized' }, 401);
    if (!adultOf(c)) {
      const body: unknown = await c.req.json().catch(() => null);
      const allowed =
        s.kind === 'frame' &&
        c.var.household.frameFamilySettings === true &&
        typeof body === 'object' &&
        body !== null &&
        !Array.isArray(body) &&
        Object.keys(body).every((k) => fields.includes(k)) &&
        also(body as Record<string, unknown>);
      if (!allowed) return c.json({ error: 'forbidden', message: 'Only a signed-in adult can change this.' }, 403);
    }
    await next();
  };
}
