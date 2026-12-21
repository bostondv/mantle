import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { BindChoreMirrorRequest, ChoreMirrorInfo, MySyncsResponse } from '@fd/shared';
import { schema } from '../db/index.ts';
import { adultOf, requireAdult } from '../auth/roles.ts';
import { requireFeature } from '../entitlements/guard.ts';
import type { AppEnv } from '../env.ts';
import { GoogleApiError } from '../google/api.ts';
import { GoogleNotConnected } from '../google/tokens.ts';
import { choreMirrorOf, bindChoreMirror, toMirrorInfo, unbindChoreMirror } from '../chores/member-sync.ts';
import { ctxOf } from '../lists/ctx.ts';

const { listSyncs, lists } = schema;

/**
 * The signed-in adult's own Google Tasks syncs (Settings: You). Adults only: a frame has no Google connection.
 *  - GET    /api/me/syncs                  { lists: MyListSync[], chores: ChoreMirrorInfo | null }
 *  - PUT    /api/me/chore-mirror           {google_list_id} or {create: true}: "My chores to my Tasks" (ChoreMirrorInfo)
 *  - DELETE /api/me/chore-mirror           unlink (the Google list is not touched)
 * Mounted at /api/me in index.ts.
 */
export const meSyncRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

const bindBody = z.union([z.object({ google_list_id: z.string().min(1).max(200) }), z.object({ create: z.literal(true) })]);

const badRequest = (result: { success: boolean; error?: { issues: { message: string }[] } }, c: Context) => {
  if (!result.success) return c.json({ error: 'invalid_request', message: result.error?.issues[0]?.message ?? 'invalid' }, 400);
};

function googleFailure(c: Ctx, err: unknown) {
  if (err instanceof GoogleNotConnected) return c.json({ error: 'not_connected', message: 'Connect Google first.' }, 409);
  if (err instanceof GoogleApiError) return c.json({ error: 'google_unavailable', message: 'Google did not answer. Try again.' }, 502);
  throw err;
}

meSyncRoutes.get('/syncs', requireAdult, async (c) => {
  const me = adultOf(c)!;
  const rows = await c.var.db.select({ sync: listSyncs, title: lists.title, position: lists.position }).from(listSyncs)
    .innerJoin(lists, eq(lists.id, listSyncs.list_id))
    .where(and(eq(listSyncs.member_id, me.id), isNull(lists.archived_at)))
    .all();
  const mirror = await choreMirrorOf(c.var.db, me.id);
  const body: MySyncsResponse = {
    lists: rows
      .sort((a, b) => a.position - b.position)
      .map(({ sync, title }) => ({
        list_id: sync.list_id, title, google_list_id: sync.google_list_id, status: sync.status, error: sync.error, last_pulled_at: sync.last_pulled_at,
      })),
    chores: mirror ? toMirrorInfo(mirror) : null,
  };
  return c.json(body);
});

meSyncRoutes.put('/chore-mirror', requireAdult, requireFeature('google_tasks'), zValidator('json', bindBody, badRequest), async (c) => {
  const me = adultOf(c)!;
  const target: BindChoreMirrorRequest = c.req.valid('json');
  try {
    const out = await bindChoreMirror(ctxOf(c), me.id, target);
    if (out === 'not_found') return c.json({ error: 'not_found', message: 'That Google list is no longer in Google Tasks.' }, 404);
    if (out === 'in_use') {
      return c.json({ error: 'list_in_use', message: 'That Google list already syncs with a list or the chores list.' }, 409);
    }
    const body: ChoreMirrorInfo = toMirrorInfo(out);
    return c.json(body);
  } catch (err) {
    return googleFailure(c, err);
  }
});

meSyncRoutes.delete('/chore-mirror', requireAdult, async (c) => {
  const me = adultOf(c)!;
  if (!(await unbindChoreMirror(c.var.db, me.id))) return c.json({ error: 'not_found' }, 404);
  return c.body(null, 204);
});
