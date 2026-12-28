// The host's own notices (a generic hook). A host may declare one notice category (makeHouseholdDO's `noticeCategory`); its
// members choose push, email or both on Settings > Notifications, and the host sends a notice to one member through the
// household's RPC. Core pushes; it never sends the email: the host does, from the returned result. Never log tokens,
// titles or bodies.
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { HouseholdConfig, NoticeChannel } from '@fd/shared';
import type { Db } from '../db/index.ts';
import { pushPrefs } from '../db/schema.ts';
import type { Env } from '../env.ts';
import type { KvStore } from '../household/kv.ts';
import { memberById } from '../household.ts';
import { deliverPush, loadPushPrefs, type SendPushOptions } from './send.ts';

export interface NoticeCategory {
  id: string;
  /** the group's title on Settings > Notifications */
  title: string;
  /** one line under it */
  help: string;
  /** who sees it and can be sent to: the primary adult only, or every adult */
  audience: 'primary' | 'adults';
}

export const NoticeInput = z.object({
  member_id: z.string().min(1).max(100),
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(1000),
  /** a path inside the app: one leading slash, so never another origin */
  path: z.string().max(500).regex(/^\/(?![/\\])[^\s\\\p{Cc}]*$/u),
  idempotency_key: z.string().min(1).max(200),
});

export type NoticeInput = z.infer<typeof NoticeInput>;

export type NoticeRefusal = 'no_category' | 'not_a_recipient';

export type NoticePreferenceResult = { ok: true; channel: NoticeChannel } | { ok: false; error: NoticeRefusal };

export type SendNoticeResult =
  /** `pushed`: at least one device accepted the push */
  { ok: true; channel: NoticeChannel; pushed: boolean } | { ok: false; error: NoticeRefusal | 'invalid' };

/** Whether this member is one the category is for: an adult who can sign in, and the primary one when it says so. */
export function seesNotice(category: NoticeCategory, household: HouseholdConfig, memberId: string): boolean {
  const m = memberById(household, memberId);
  if (!m || m.kid || !m.email) return false;
  return category.audience === 'adults' || m.id === household.primaryMember;
}

export async function loadNoticeChannel(db: Db, memberId: string): Promise<NoticeChannel> {
  const row = await db.select({ channel: pushPrefs.notice_channel }).from(pushPrefs).where(eq(pushPrefs.member_id, memberId)).get();
  return row?.channel ?? 'both';
}

export interface NoticeContext {
  env: Env;
  db: Db;
  /** where the idempotency keys are kept: the household's own store */
  kv: KvStore;
  /** the sends under way in this object, so a repeat that arrives meanwhile gets the same answer */
  inFlight: Map<string, Promise<SendNoticeResult>>;
}

/**
 * Pushes one notice to one member, once per member and idempotency key: a repeat answers what the first call did and pushes
 * nothing. Email only, "Allow notifications" off, no device and push not configured are all normal results (`pushed: false`).
 * The key is claimed before anything is sent, so a send cut short is not sent again.
 */
export async function sendNotice(
  ctx: NoticeContext,
  category: NoticeCategory,
  household: HouseholdConfig,
  input: NoticeInput,
  opts: SendPushOptions = {},
): Promise<SendNoticeResult> {
  if (!seesNotice(category, household, input.member_id)) return { ok: false, error: 'not_a_recipient' };
  const channel = await loadNoticeChannel(ctx.db, input.member_id);
  const { enabled } = await loadPushPrefs(ctx.db, input.member_id);

  // no await between looking the key up and claiming it
  const key = `notice:${JSON.stringify([input.member_id, input.idempotency_key])}`;
  const running = ctx.inFlight.get(key);
  if (running) return running;
  const stored = ctx.kv.get(key);
  if (typeof stored === 'string') return JSON.parse(stored) as SendNoticeResult;
  const record = (pushed: boolean): SendNoticeResult => {
    const result: SendNoticeResult = { ok: true, channel, pushed };
    ctx.kv.put(key, JSON.stringify(result), null);
    return result;
  };
  record(false);

  const send = (async () => {
    if (channel === 'email' || !enabled) return record(false);
    const payload = { title: input.title, body: input.body, path: input.path };
    const res = await deliverPush(ctx.env, ctx.db, input.member_id, category.id, payload, { ...opts, keepGoing: true });
    return record(res.sent > 0);
  })();
  ctx.inFlight.set(key, send);
  try {
    return await send;
  } finally {
    ctx.inFlight.delete(key);
  }
}
