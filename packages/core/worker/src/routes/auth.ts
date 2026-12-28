import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import type { MeResponse, PairPreviewResponse } from '@fd/shared';
import { defaultKindOf, previewPairing } from '../auth/pairing.ts';
import { pairCodeHash } from '../auth/tokens.ts';
import { clearSessionCookie, revokeSession } from '../auth/session.ts';
import { roleOf } from '../auth/roles.ts';
import { phoneDeviceName, summarizeUserAgent } from '../auth/ua.ts';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';
import { burstLimit } from '../lib/ratelimit.ts';
import { requireRoom } from '../entitlements/guard.ts';

/**
 * The household's own auth routes (signed in, or the approver): /me, /signout, and approving a pairing. Everything before a
 * household is known (Google, email codes, pairing start and claim, links, invites, the local dev sign-in) is the front's
 * (front/auth.tsx).
 */
export const authRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

const sixDigits = z.string().trim().regex(/^\d{6}$/);

authRoutes.get('/me', (c) => {
  const s = c.var.session;
  if (!s) return c.json({ error: 'unauthorized' }, 401);
  const body: MeResponse = {
    kind: s.kind,
    member_id: s.member_id,
    role: roleOf(c),
    device_name: s.device_name,
    dev_signin: c.var.providers.identity.allowsDevSignIn(),
    ...(c.var.demo ? { demo: c.var.demo } : {}),
  };
  return c.json(body);
});

authRoutes.post('/signout', async (c) => {
  if (c.var.session) await revokeSession(c, c.var.session.id);
  clearSessionCookie(c);
  return c.json({ ok: true });
});

/** Only a signed-in family member's phone may look at or approve a pairing, never another frame. */
async function approver(c: Ctx) {
  const s = c.var.session;
  if (!s) return { error: c.json({ error: 'unauthorized' }, 401) } as const;
  if (s.kind !== 'phone' || !s.member_id) return { error: c.json({ error: 'forbidden' }, 403) } as const;
  if (!(await burstLimit(c.env, c.var.lobby, 'pair', `session:${s.id}`))) return { error: c.json({ error: 'rate_limited' }, 429) } as const;
  return { member_id: s.member_id } as const;
}

authRoutes.get('/pair/preview', zValidator('query', z.object({ code: sixDigits })), async (c) => {
  const a = await approver(c);
  if ('error' in a) return a.error;
  const row = await previewPairing(c.var.lobby, c.env.SESSION_KEY, c.req.valid('query').code, Date.now());
  if (!row) return c.json({ error: 'invalid_code' }, 404);
  const body: PairPreviewResponse = {
    user_agent: summarizeUserAgent(row.user_agent),
    approx_location: row.ip_hint ?? 'Unknown',
    created_at: row.created_at,
    default_kind: defaultKindOf(row),
  };
  return c.json(body);
});

/** 'phone' signs the new device in as the approver (30 days). 'frame' makes a shared frame (1 year) and is named. */
const approveBody = z.discriminatedUnion('kind', [
  z.object({ code: sixDigits, kind: z.literal('phone') }),
  z.object({ code: sixDigits, kind: z.literal('frame'), device_name: z.string().trim().min(1).max(40) }),
]);

/** Approves a pending pairing for this household, as the signed-in member. The lobby makes the approval one step. */
authRoutes.post('/pair/approve', zValidator('json', approveBody), async (c) => {
  const a = await approver(c);
  if ('error' in a) return a.error;
  const body = c.req.valid('json');
  const now = Date.now();
  const lobby = c.var.lobby;
  const row = await previewPairing(lobby, c.env.SESSION_KEY, body.code, now);
  const member = memberById(c.var.household, a.member_id);
  if (!row || !member) return c.json({ error: 'invalid_code' }, 404);
  // a frame counts against the plan's frames (live frame sessions): approving one past the cap is a 402, before the lobby approves
  if (body.kind === 'frame') await requireRoom(c, 'frames');
  const device_name = body.kind === 'frame' ? body.device_name : phoneDeviceName(member.name, row.user_agent);
  const approved = await lobby.pairApprove({
    codeHash: await pairCodeHash(body.code, c.env.SESSION_KEY),
    now,
    household_id: c.var.householdId,
    member_id: member.id,
    kind: body.kind,
    device_name,
  });
  if (!approved) return c.json({ error: 'invalid_code' }, 404);
  return c.json({ ok: true });
});
authRoutes.all('*', (c) => c.json({ error: 'not_found' }, 404));
