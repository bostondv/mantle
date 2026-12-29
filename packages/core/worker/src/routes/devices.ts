import { zValidator } from '@hono/zod-validator';
import { desc, eq, gt } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { DeviceInfo, DeviceSettings, DevicesResponse, IdleMinutes } from '@fd/shared';
import { adultOf } from '../auth/roles.ts';
import { clearSessionCookie } from '../auth/session.ts';
import { summarizeUserAgent } from '../auth/ua.ts';
import { sessions } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';

/**
 * Devices (plan section 1): every live session, frames and phones. An adult sees and can revoke them all; a frame or a kid's
 * phone sees and can revoke only itself (Settings: unpair).
 *  - GET    /api/devices                 DevicesResponse
 *  - DELETE /api/devices/:id             revoke (signed_out true when it was the caller's own session)
 *  - GET    /api/devices/me/settings     DeviceSettings of the caller's session (name, frame dim / screensaver / screen-off timeouts, sleep, brightness)
 *  - PATCH  /api/devices/me/settings     any of those fields; stored in KV `device:<session id>` until the session ends
 */
export const devicesRoutes = new Hono<AppEnv>();

const KEY = (sessionId: string) => `device:${sessionId}`;
const DAY_S = 86_400;

type Ctx = Context<AppEnv>;

/** The choices for the frame's idle timeouts (0 = never). Defaults: dim 1, screensaver 5, off 10. */
const IDLE_MINUTE_CHOICES: number[] = [0, 1, 2, 3, 5, 10, 15, 30, 60];
const idleMinutes = z
  .number()
  .refine((n) => IDLE_MINUTE_CHOICES.includes(n), 'expected 0, 1, 2, 3, 5, 10, 15, 30 or 60')
  .transform((n) => n as IdleMinutes);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 22:00');
const deviceSettingsPatch = z
  .object({
    name: z.string().trim().min(1).max(40),
    dim_minutes: idleMinutes,
    screensaver_minutes: idleMinutes,
    off_minutes: idleMinutes,
    sleep_from: hhmm.nullable(),
    sleep_to: hhmm.nullable(),
    brightness: z.number().int().min(20).max(100),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

devicesRoutes.get('/', async (c) => {
  const rows = await c.var.db.select().from(sessions).where(gt(sessions.expires_at, Date.now())).orderBy(desc(sessions.last_seen_at)).all();
  const current = c.var.session?.id;
  const devices: DeviceInfo[] = rows.filter((r) => adultOf(c) || r.id === current).map((r) => ({
    id: r.id,
    kind: r.kind,
    member_id: r.member_id,
    device_name: r.device_name,
    user_agent: r.user_agent ? summarizeUserAgent(r.user_agent) : null,
    created_at: r.created_at,
    last_seen_at: r.last_seen_at,
    expires_at: r.expires_at,
    current: r.id === current,
  }));
  const body: DevicesResponse = { devices };
  return c.json(body);
});

devicesRoutes.delete('/:id', zValidator('param', z.object({ id: z.string().regex(/^[0-9a-f]{64}$/) })), async (c) => {
  const s = c.var.session;
  if (!s) return c.json({ error: 'forbidden' }, 403);
  const { id } = c.req.valid('param');
  // a frame or a kid's phone can't remove other devices; adults do that from their own. It can always unpair itself.
  if (!adultOf(c) && id !== s.id) return c.json({ error: 'forbidden' }, 403);
  const gone = await c.var.db.delete(sessions).where(eq(sessions.id, id)).returning({ id: sessions.id });
  if (gone.length === 0) return c.json({ error: 'not_found' }, 404);
  await c.env.CACHE.delete(KEY(id));
  const self = id === s.id;
  if (self) clearSessionCookie(c);
  return c.json({ ok: true, signed_out: self });
});

/** The stored settings of a session, with the defaults for anything not set yet. */
async function settingsOf(c: Ctx): Promise<DeviceSettings> {
  const s = c.var.session!;
  const stored = await c.env.CACHE.get<Partial<DeviceSettings>>(KEY(s.id), 'json');
  return {
    name: stored?.name ?? s.device_name,
    // screensaver first, then dim (over the screensaver), then off
    dim_minutes: stored?.dim_minutes ?? 5,
    screensaver_minutes: stored?.screensaver_minutes ?? 1,
    off_minutes: stored?.off_minutes ?? 10,
    sleep_from: stored?.sleep_from ?? null,
    sleep_to: stored?.sleep_to ?? null,
    brightness: stored?.brightness ?? 100,
  };
}

devicesRoutes.get('/me/settings', async (c) => {
  if (!c.var.session) return c.json({ error: 'unauthorized' }, 401);
  const body: DeviceSettings = await settingsOf(c);
  return c.json(body);
});

devicesRoutes.patch('/me/settings', zValidator('json', deviceSettingsPatch, (result, c) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error.issues[0]?.message ?? 'invalid' }, 400);
}), async (c) => {
  const s = c.var.session;
  if (!s) return c.json({ error: 'unauthorized' }, 401);
  const b = c.req.valid('json');
  const current = await settingsOf(c);
  // the sleep window is both ends or neither: a patch may set one end, the other is the stored one
  const sleepFrom = b.sleep_from !== undefined ? b.sleep_from : current.sleep_from;
  const sleepTo = b.sleep_to !== undefined ? b.sleep_to : current.sleep_to;
  if ((sleepFrom === null) !== (sleepTo === null)) {
    return c.json({ error: 'invalid_request', message: 'set both sleep times, or neither' }, 400);
  }
  if (sleepFrom !== null && sleepFrom === sleepTo) {
    return c.json({ error: 'invalid_request', message: 'the sleep window needs two different times' }, 400);
  }
  const next: DeviceSettings = { ...current, ...b, sleep_from: sleepFrom, sleep_to: sleepTo };
  if (b.name !== undefined) await c.var.db.update(sessions).set({ device_name: b.name }).where(eq(sessions.id, s.id));
  // the record lives as long as the session can (at least a minute), so it does not outlive the session by much
  const ttl = Math.min(Math.max(60, Math.floor((s.expires_at - Date.now()) / 1000)), 366 * DAY_S);
  await c.env.CACHE.put(KEY(s.id), JSON.stringify(next), { expirationTtl: ttl });
  const body: DeviceSettings = next;
  return c.json(body);
});
