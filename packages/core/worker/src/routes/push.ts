// Native mobile push notification device registration and per-member preference routes.
//  - POST   /api/push/register   upsert a device token for the authenticated member + session
//  - DELETE /api/push/register   remove a device token owned by the authenticated member
//  - GET    /api/push/prefs      current member's prefs + device_count + configured
//  - PATCH  /api/push/prefs      partial prefs update, returning updated PushPrefsResponse
import { zValidator } from '@hono/zod-validator';
import { and, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { NoticeChannel, PushPrefsResponse, PushRegisterResponse, PushUnregisterResponse } from '@fd/shared';
import { pushDevices, pushPrefs } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { randomToken } from '../lib/crypto.ts';
import { loadNoticeChannel, seesNotice } from '../push/notice.ts';
import { countPushDevices, DEFAULT_PUSH_PREFS, loadPushPrefs, pushConfigured } from '../push/send.ts';

export const pushRoutes = new Hono<AppEnv>();

const badRequest = (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error?.issues[0]?.message ?? 'invalid' }, 400);
};

const registerBody = z.object({
  platform: z.enum(['ios', 'android']),
  token: z.string().trim().min(10).max(4096),
  device_name: z.string().trim().min(1).max(80).optional(),
});

const unregisterBody = z.object({
  token: z.string().trim().min(1).max(4096),
});

const prefsPatchBody = z
  .object({
    enabled: z.boolean(),
    calendar: z.boolean(),
    chores: z.boolean(),
    meals: z.boolean(),
    lists: z.boolean(),
    // checked in the route: without a notice category it is not a field at all
    notice: z.unknown(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

/** Resolves the authenticated session's member_id (frames have none and get 403). */
function requireMember(c: Context<AppEnv>): { memberId: string; sessionId: string } | Response {
  const s = c.var.session;
  if (!s) return c.json({ error: 'unauthorized' }, 401);
  if (!s.member_id) return c.json({ error: 'forbidden', message: 'Push notifications require a member session.' }, 403);
  return { memberId: s.member_id, sessionId: s.id };
}

/** The host's category, when this session's member is one it is for (never in a demo). */
function noticeFor(c: Context<AppEnv>, memberId: string) {
  const category = c.var.notice;
  return category && !c.var.demo && seesNotice(category, c.var.household, memberId) ? category : null;
}

async function prefsResponse(c: Context<AppEnv>, memberId: string): Promise<PushPrefsResponse> {
  const category = noticeFor(c, memberId);
  const [prefs, device_count, channel] = await Promise.all([
    loadPushPrefs(c.var.db, memberId),
    countPushDevices(c.var.db, memberId),
    category ? loadNoticeChannel(c.var.db, memberId) : null,
  ]);
  const notice = category && channel ? { notice: { id: category.id, title: category.title, help: category.help, channel } } : {};
  return { ...prefs, device_count, configured: pushConfigured(c.env), ...notice };
}

pushRoutes.post('/register', zValidator('json', registerBody, badRequest), async (c) => {
  const who = requireMember(c);
  if (who instanceof Response) return who;
  const body = c.req.valid('json');
  const now = Date.now();
  const deviceName = body.device_name ?? null;

  const existing = await c.var.db.select({ id: pushDevices.id }).from(pushDevices).where(eq(pushDevices.token, body.token)).get();
  const id = existing?.id ?? `pd_${randomToken(12)}`;

  await c.var.db
    .insert(pushDevices)
    .values({
      id,
      member_id: who.memberId,
      session_id: who.sessionId,
      platform: body.platform,
      token: body.token,
      device_name: deviceName,
      created_at: now,
      updated_at: now,
    })
    .onConflictDoUpdate({
      target: pushDevices.token,
      set: {
        member_id: who.memberId,
        session_id: who.sessionId,
        platform: body.platform,
        device_name: deviceName,
        updated_at: now,
      },
    });

  const device_count = await countPushDevices(c.var.db, who.memberId);
  const res: PushRegisterResponse = { ok: true, id, device_count };
  return c.json(res);
});

pushRoutes.delete('/register', zValidator('json', unregisterBody, badRequest), async (c) => {
  const who = requireMember(c);
  if (who instanceof Response) return who;
  const { token } = c.req.valid('json');

  const deleted = await c.var.db
    .delete(pushDevices)
    .where(and(eq(pushDevices.token, token), eq(pushDevices.member_id, who.memberId)))
    .returning({ id: pushDevices.id });

  const device_count = await countPushDevices(c.var.db, who.memberId);
  const res: PushUnregisterResponse = { ok: true, removed: deleted.length > 0, device_count };
  return c.json(res);
});

pushRoutes.get('/prefs', async (c) => {
  const who = requireMember(c);
  if (who instanceof Response) return who;
  return c.json(await prefsResponse(c, who.memberId));
});

pushRoutes.patch('/prefs', zValidator('json', prefsPatchBody, badRequest), async (c) => {
  const who = requireMember(c);
  if (who instanceof Response) return who;
  const { notice, ...patch } = c.req.valid('json');

  let notice_channel: NoticeChannel | undefined;
  if (notice !== undefined && c.var.notice) {
    if (!noticeFor(c, who.memberId)) return c.json({ error: 'forbidden', message: 'These notices are not yours to set.' }, 403);
    const parsed = z.enum(['push', 'email', 'both']).safeParse(notice);
    if (!parsed.success) return c.json({ error: 'invalid_request', message: parsed.error.issues[0]?.message ?? 'invalid' }, 400);
    notice_channel = parsed.data;
  } else if (Object.keys(patch).length === 0) {
    return c.json({ error: 'invalid_request', message: 'nothing to change' }, 400);
  }

  const current = await loadPushPrefs(c.var.db, who.memberId);
  const next = { ...DEFAULT_PUSH_PREFS, ...current, ...patch };
  const values = {
    enabled: next.enabled,
    calendar: next.calendar,
    chores: next.chores,
    meals: next.meals,
    lists: next.lists,
    ...(notice_channel ? { notice_channel } : {}),
    updated_at: Date.now(),
  };

  await c.var.db
    .insert(pushPrefs)
    .values({ member_id: who.memberId, ...values })
    .onConflictDoUpdate({ target: pushPrefs.member_id, set: values });

  return c.json(await prefsResponse(c, who.memberId));
});
