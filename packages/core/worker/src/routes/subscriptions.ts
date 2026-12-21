import { zValidator } from '@hono/zod-validator';
import { asc, eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { CalendarSubscriptionsResponse } from '@fd/shared';
import { adultOf, requireAdult } from '../auth/roles.ts';
import { MAX_SUBSCRIPTIONS, addressOf, addressParts, feedCalendarId, refreshFeed, subscriptionView, type SubRow } from '../calendar/feeds.ts';
import type { Db } from '../db/index.ts';
import { calCacheEvents, calendarSubscriptions } from '../db/schema.ts';
import type { AppEnv } from '../env.ts';
import { encryptToken } from '../google/crypto.ts';
import { memberById } from '../household.ts';
import { localMockOf, SafeFetchError, type SafeFetchCode } from '../lib/safe-fetch.ts';

/**
 * ICS subscriptions (calendar/feeds.ts): calendar feeds the household reads, read only. Mounted under /api/calendar.
 *  - GET    /subscriptions                    any signed-in session (the addresses are masked)
 *  - POST   /subscriptions                    adults only: CreateSubscriptionRequest; the address is read at once
 *  - PATCH  /subscriptions/:id                adults only: PatchSubscriptionRequest; a new address is read at once
 *  - DELETE /subscriptions/:id                adults only: its events go with it
 *  - POST   /subscriptions/:id/refresh        adults only: reads the feed now
 * The address is sealed with SESSION_KEY and is never returned or logged. A refusal names its reason, never the address.
 */
export const subscriptionRoutes = new Hono<AppEnv>();

const memberId = z.string().min(1).max(40);
const HEX = /^#[0-9A-Fa-f]{6}$/;
const createBody = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().trim().min(1).max(500),
  color: z.string().regex(HEX).nullable().optional(),
  member_ids: z
    .array(memberId)
    .max(10)
    .transform((ids) => [...new Set(ids)])
    .optional(),
});
const patchBody = createBody.partial().refine((b) => Object.keys(b).length > 0, 'nothing to change');
const idParam = z.object({ id: z.string().min(1).max(80) });

const badRequest = (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error?.issues[0]?.message ?? 'invalid' }, 400);
};

/** What a refused address is told, by its reason. The address itself never appears in an answer. */
const REASONS: Partial<Record<SafeFetchCode, string>> = {
  invalid_url: 'That is not a web address.',
  scheme: 'The address must start with https:// or webcal://.',
  credentials: 'The address must not include a user name or password.',
  port: 'The address must use the standard https port.',
  host: 'That host cannot be used.',
  private_address: 'That address is on a private network, so it cannot be read.',
};

/** A refused address: 400 with the reason. Anything that is not a refusal is an error of ours, so it is rethrown. */
function refuse(c: Context, err: unknown): Response {
  if (!(err instanceof SafeFetchError)) throw err;
  return c.json({ error: 'invalid_url', message: REASONS[err.code] ?? 'That address cannot be read.' }, 400);
}

const ownHostOf = (c: Context<AppEnv>): string => new URL(c.env.PUBLIC_ORIGIN).hostname;

const findSub = (db: Db, id: string) => db.select().from(calendarSubscriptions).where(eq(calendarSubscriptions.id, id)).get();

subscriptionRoutes.get('/', async (c) => {
  const rows = await c.var.db.select().from(calendarSubscriptions).orderBy(asc(calendarSubscriptions.created_at)).all();
  const body: CalendarSubscriptionsResponse = { subscriptions: rows.map((r) => subscriptionView(r)), limit: MAX_SUBSCRIPTIONS };
  return c.json(body);
});

subscriptionRoutes.post('/', requireAdult, zValidator('json', createBody, badRequest), async (c) => {
  const body = c.req.valid('json');
  const h = c.var.household;
  const db = c.var.db;
  if (body.member_ids?.some((id) => memberById(h, id) === undefined)) return c.json({ error: 'invalid_request', message: 'unknown member' }, 400);
  const existing = await db.select({ id: calendarSubscriptions.id }).from(calendarSubscriptions).all();
  if (existing.length >= MAX_SUBSCRIPTIONS) return c.json({ error: 'limit', message: `A household can have ${MAX_SUBSCRIPTIONS} subscriptions.` }, 409);
  let address: string;
  try {
    address = addressOf(body.url, ownHostOf(c), localMockOf(c.env));
  } catch (err) {
    return refuse(c, err);
  }
  const now = c.var.providers.clock.now();
  const parts = addressParts(address);
  const row: SubRow = {
    id: `sub-${crypto.randomUUID().slice(0, 8)}`,
    name: body.name,
    url_sealed: await encryptToken(address, c.env.SESSION_KEY),
    host: parts.host,
    tail: parts.tail,
    color: body.color ?? null,
    member_ids: body.member_ids ?? [],
    added_by: adultOf(c)?.id ?? null,
    created_at: now,
    last_synced_at: null,
    last_error: null,
    etag: null,
    last_modified: null,
    next_sync_at: 0,
    failures: 0,
  };
  await db.insert(calendarSubscriptions).values(row);
  // read at once: the answer says whether it worked (last_error), and the hourly refresh takes it from here
  const fresh = await refreshFeed(c.env, db, row, h, now);
  return c.json(subscriptionView(fresh), 201);
});

subscriptionRoutes.patch(
  '/:id',
  requireAdult,
  zValidator('param', idParam, badRequest),
  zValidator('json', patchBody, badRequest),
  async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const h = c.var.household;
    const db = c.var.db;
    const row = await findSub(db, id);
    if (!row) return c.json({ error: 'not_found' }, 404);
    if (body.member_ids?.some((m) => memberById(h, m) === undefined)) return c.json({ error: 'invalid_request', message: 'unknown member' }, 400);
    const next: Partial<SubRow> = {};
    if (body.name !== undefined) next.name = body.name;
    if (body.color !== undefined) next.color = body.color ?? null;
    if (body.member_ids !== undefined) next.member_ids = body.member_ids;
    let newAddress: string | null = null;
    if (body.url !== undefined) {
      try {
        newAddress = addressOf(body.url, ownHostOf(c), localMockOf(c.env));
      } catch (err) {
        return refuse(c, err);
      }
      const parts = addressParts(newAddress);
      Object.assign(next, {
        url_sealed: await encryptToken(newAddress, c.env.SESSION_KEY),
        host: parts.host,
        tail: parts.tail,
        etag: null,
        last_modified: null,
        failures: 0,
        next_sync_at: 0,
      });
    }
    if (newAddress !== null) {
      // the old address's events go: the new address is read now, and until then the feed shows nothing
      await db.batch([
        db.delete(calCacheEvents).where(eq(calCacheEvents.calendar_id, feedCalendarId(id))),
        db.update(calendarSubscriptions).set(next).where(eq(calendarSubscriptions.id, id)),
      ]);
      const fresh = await refreshFeed(c.env, db, { ...row, ...next }, h, c.var.providers.clock.now());
      return c.json(subscriptionView(fresh));
    }
    if (Object.keys(next).length) await db.update(calendarSubscriptions).set(next).where(eq(calendarSubscriptions.id, id));
    return c.json(subscriptionView({ ...row, ...next }));
  },
);

subscriptionRoutes.delete('/:id', requireAdult, zValidator('param', idParam, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const db = c.var.db;
  if (!(await findSub(db, id))) return c.json({ error: 'not_found' }, 404);
  await db.batch([
    db.delete(calCacheEvents).where(eq(calCacheEvents.calendar_id, feedCalendarId(id))),
    db.delete(calendarSubscriptions).where(eq(calendarSubscriptions.id, id)),
  ]);
  return c.body(null, 204);
});

subscriptionRoutes.post('/:id/refresh', requireAdult, zValidator('param', idParam, badRequest), async (c) => {
  const { id } = c.req.valid('param');
  const row = await findSub(c.var.db, id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  const fresh = await refreshFeed(c.env, c.var.db, row, c.var.household, c.var.providers.clock.now());
  return c.json(subscriptionView(fresh));
});
