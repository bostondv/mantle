import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { adultOf, requireAdult } from '../auth/roles.ts';
import { householdLog, members } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { memberById } from '../household.ts';
import { MEMBER_COLOURS } from '../household/create.ts';
import { newToken, inviteTokenHash } from '../auth/tokens.ts';
import { slugFor } from './household.ts';

/**
 * Invitations to a family. An adult invites a member who has no address yet (`member_id`), or a new adult (`name` and
 * `color`, which the invitation reserves an id for). The invitation is a link good for 7 days, once. The token is shown once,
 * at creation; the lobby keeps only its hash, and the list shows no tokens. Accepting it is the front's (front/complete.ts).
 */
export const inviteRoutes = new Hono<AppEnv>();

const INVITE_TTL = 7 * 24 * 3_600_000;

const createInvite = z
  .object({
    member_id: z.string().min(1).max(40).optional(),
    name: z.string().trim().min(1).max(40).optional(),
    color: z.enum(MEMBER_COLOURS).optional(),
  })
  .refine((b) => (b.member_id === undefined) !== (b.name === undefined), 'give a member_id, or a name (and a color)');

inviteRoutes.post('/', requireAdult, zValidator('json', createInvite), async (c) => {
  const body = c.req.valid('json');
  const household = c.var.household;
  const actor = adultOf(c)!;
  const now = c.var.providers.clock.now();
  let memberId: string;
  if (body.member_id !== undefined) {
    const member = memberById(household, body.member_id);
    if (!member) return c.json({ error: 'not_found' }, 404);
    if (member.kid) return c.json({ error: 'invalid_request', message: 'A kid cannot be invited: kids do not sign in.' }, 400);
    if (member.email) return c.json({ error: 'has_email', message: 'That member already has an email.' }, 409);
    memberId = member.id;
  } else {
    const taken = new Set((await c.var.db.select({ id: members.id }).from(members).all()).map((m) => m.id));
    memberId = slugFor(body.name!, taken);
  }
  const token = newToken();
  const expires_at = Date.now() + INVITE_TTL;
  await c.var.lobby.inviteCreate({
    id: crypto.randomUUID(),
    token_hash: await inviteTokenHash(token, c.env.SESSION_KEY),
    household_id: c.var.householdId,
    member_id: memberId,
    new_member: body.member_id === undefined,
    name: body.name ?? null,
    color: body.color ?? null,
    family_name: household.name,
    inviter_name: actor.name,
    created_by: actor.id,
    created_at: now,
    expires_at,
  });
  await c.var.db.insert(householdLog).values({ at: now, by: actor.id, action: 'invite.create', detail: { member: memberId, new: body.member_id === undefined } });
  const url = `${new URL(c.req.url).origin}/join?t=${token}`;
  return c.json({ url, expires_at }, 201);
});

/** The pending invitations (no tokens): who each is for, and when it ends. */
inviteRoutes.get('/', requireAdult, async (c) => {
  const rows = await c.var.lobby.inviteList(c.var.householdId, Date.now());
  return c.json({
    invites: rows.map((r) => ({
      id: r.id,
      member_id: r.member_id,
      new_member: r.new_member,
      name: r.new_member ? r.name : null,
      created_at: r.created_at,
      expires_at: r.expires_at,
    })),
  });
});

inviteRoutes.delete('/:id', requireAdult, async (c) => {
  const revoked = await c.var.lobby.inviteRevoke(c.var.householdId, c.req.param('id'), Date.now());
  if (!revoked) return c.json({ error: 'not_found' }, 404);
  await c.var.db.insert(householdLog).values({ at: Date.now(), by: adultOf(c)!.id, action: 'invite.revoke', detail: {} });
  return c.json({ ok: true });
});
