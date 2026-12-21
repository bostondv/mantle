// Completing a sign-in: one function for every method. Google and an email code both end here with a verified address.
// The directory says which household and member it is; an invitation can claim the address first; anything else is
// the host's unknown-email answer (cloud: sign-up), or a refusal.
import type { Context } from 'hono';

import { safeNext } from '../auth/next.ts';
import { inviteTokenHash, isToken } from '../auth/tokens.ts';
import { setSessionCookie } from '../auth/session.ts';
import { clearFlow, getFlow, INVITE } from './cookies.ts';
import type { FrontEnv } from './context.ts';

/** Why a sign-in was refused. The sign-in page explains each (front/views.tsx ERRORS). */
export type SignInRefusal = 'not_allowed' | 'other_family' | 'email_in_use' | 'invite_gone' | 'plan_limit';

export type SignInResult =
  | { kind: 'signed_in'; next: string }
  | { kind: 'refused'; error: SignInRefusal }
  | { kind: 'respond'; response: Response };

/**
 * Signs a verified address in. In order: a live invitation in this browser (its address joins the member, or a new adult
 * is created); the directory (the address's member, in whichever household); the host's unknown-email answer; a refusal.
 */
export async function completeSignIn(c: Context<FrontEnv>, email: string, next: string): Promise<SignInResult> {
  const f = c.var.front;
  const token = getFlow(c, INVITE);
  if (token && isToken(token)) {
    const invited = await acceptInvitation(c, email, next, token);
    if (invited) return invited;
  }
  const placed = await f.directory.lookup(email);
  if (placed) return signInAs(c, placed.household_id, placed.member_id, next);
  if (f.options.onUnknownEmail) return { kind: 'respond', response: await f.options.onUnknownEmail(c, email, next) };
  return { kind: 'refused', error: 'not_allowed' };
}

/**
 * An invitation accepted by a verified address. Nothing is consumed unless the address can take the member: an address that
 * belongs to another family refuses (the invitation stays live), and a failure part way gives the claim back.
 */
async function acceptInvitation(c: Context<FrontEnv>, email: string, next: string, token: string): Promise<SignInResult | null> {
  const f = c.var.front;
  const now = Date.now();
  const invite = await f.lobby.inviteFind(await inviteTokenHash(token, c.env.SESSION_KEY), now);
  if (!invite) {
    clearInvite(c);
    return null;
  }
  const placed = await f.directory.lookup(email);
  if (placed) {
    // already in this family: sign in as that member (the invitation keeps its time); another family refuses
    if (placed.household_id === invite.household_id) return signInAs(c, placed.household_id, placed.member_id, next);
    return { kind: 'refused', error: 'other_family' };
  }
  if (!(await f.lobby.inviteConsume(invite.id, now))) return { kind: 'refused', error: 'invite_gone' };
  if ((await f.directory.claim(email, invite.household_id, invite.member_id)) === 'taken') {
    await f.lobby.inviteRestore(invite.id);
    return { kind: 'refused', error: 'other_family' };
  }
  const accepted = await f.household(invite.household_id).acceptInvite({
    member_id: invite.member_id,
    new_member: invite.new_member,
    name: invite.name,
    color: invite.color,
    email,
  });
  if (!accepted.ok) {
    await f.directory.release(email, invite.household_id);
    await f.lobby.inviteRestore(invite.id);
    // the invitation stays live: a full plan is a reason to ask again later, not a spent invitation
    if (accepted.error === 'plan_limit') return { kind: 'refused', error: 'plan_limit' };
    return { kind: 'refused', error: accepted.error === 'email_in_use' ? 'email_in_use' : 'invite_gone' };
  }
  clearInvite(c);
  return signInAs(c, invite.household_id, invite.member_id, next);
}

/** A 30-day phone session for the member, its cookie set on this browser. */
export async function signInAs(c: Context<FrontEnv>, householdId: string, memberId: string, next: string): Promise<SignInResult> {
  const token = await c.var.front.household(householdId).createSession({
    kind: 'phone',
    member_id: memberId,
    device_name: null,
    user_agent: c.req.header('user-agent') ?? null,
  });
  if (!token) return { kind: 'refused', error: 'not_allowed' };
  await setSessionCookie(c, householdId, token, 'phone');
  return { kind: 'signed_in', next: safeNext(next) };
}

function clearInvite(c: Context<FrontEnv>): void {
  clearFlow(c, INVITE);
}
