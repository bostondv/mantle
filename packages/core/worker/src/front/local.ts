// The local seeding route: POST /api/test/seed, the one path the front answers itself before it picks a household by its
// credentials. scripts/seed.ts sends a household's fixture rows here, and the route hands them to that household's object
// (household/seed.ts, through its `seed` RPC). A seed may carry the plan the household starts on (the hosted demo households start
// on a trial): it is stored through the object's setEntitlements, the same validated push the control plane makes. Local only:
// ENV=local (and the front's guard already limits that to a localhost Host); every other env answers 404 as if the route did not
// exist. A page on another site cannot reach it: its Origin must be localhost, and the body must be JSON, which a cross-site form cannot send.
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type { HostEnv } from '../env.ts';
import { entitlementsSchema } from '../entitlements/plan.ts';
import type { SeedInput, SeedResult } from '../household/seed.ts';
import { icsTestRoutes } from '../routes/test.ts';

export const SEED_PATH = '/api/test/seed';

/** The households a local seed may address: the self-hosted one and the hosted local pair (scripts/seed-sql.ts). */
export const LOCAL_HOUSEHOLDS = ['home', 'demo', 'demo2'] as const;

const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;

// Limits for one seed. The fixtures are a few MB at most; these stop a runaway caller, not a real seed.
const MAX_STATEMENT_CHARS = 1_000_000;
const MAX_STATEMENTS = 50_000;
const MAX_IMAGES = 2_000;
const MAX_IMAGE_BASE64 = 25_000_000;

const BODY = z
  .object({
    household: z.enum(LOCAL_HOUSEHOLDS),
    statements: z.array(z.string().min(1).max(MAX_STATEMENT_CHARS)).min(1).max(MAX_STATEMENTS),
    images: z
      .array(z.object({ key: z.string().min(1).max(400), base64: z.string().max(MAX_IMAGE_BASE64), contentType: z.string().max(100).optional() }).strict())
      .max(MAX_IMAGES),
    /** the plan to store once the rows are in; absent: the household keeps the plan it has (self-hosted seeds, which stay self) */
    entitlements: entitlementsSchema.optional(),
  })
  .strict();

/** The `seed` and `setEntitlements` RPCs of a household object (household/do.ts). Typed here so the route does not depend on the whole interface. */
export interface SeedRpc {
  seed(input: SeedInput): Promise<SeedResult>;
  setEntitlements(input: unknown): Promise<{ ok: boolean }>;
}

type LocalEnv = { Bindings: HostEnv };

/** Standard base64 to bytes. Throws on anything that is not base64. */
function decodeBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

export async function seedRoute(c: Context<LocalEnv>): Promise<Response> {
  if (c.env.ENV !== 'local') return c.json({ error: 'not_found' }, 404);
  const origin = c.req.header('origin');
  if (origin !== undefined && !LOCAL_ORIGIN.test(origin)) return c.json({ error: 'forbidden' }, 403);
  if (!(c.req.header('content-type') ?? '').toLowerCase().startsWith('application/json')) {
    return c.json({ error: 'unsupported_media_type', message: 'send application/json' }, 415);
  }
  const parsed = BODY.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'bad_request', message: parsed.error.issues[0]?.message ?? 'bad body' }, 400);

  const { household, statements, images, entitlements } = parsed.data;
  let decoded: SeedInput['images'];
  try {
    decoded = images.map((i) => ({ key: i.key, bytes: decodeBase64(i.base64), ...(i.contentType ? { contentType: i.contentType } : {}) }));
  } catch {
    return c.json({ error: 'bad_request', message: 'an image is not base64' }, 400);
  }

  const stub = c.env.HOUSEHOLD.get(c.env.HOUSEHOLD.idFromName(household)) as unknown as SeedRpc;
  try {
    const result = await stub.seed({ statements, images: decoded });
    if (entitlements && !(await stub.setEntitlements(entitlements)).ok) {
      return c.json({ error: 'seed_failed', message: 'the plan was refused' }, 500);
    }
    return c.json({ ok: true, household, ...result });
  } catch (err) {
    // the name and the message of the failure: a SQL error names the statement's problem, and the rows are local test data
    console.error('[seed] failed', errorName(err));
    return c.json({ error: 'seed_failed', message: err instanceof Error ? err.message : 'unknown error' }, 500);
  }
}

/** The local routes, mounted by the front before its household dispatch (front/app.ts). */
export const localRoutes = new Hono<LocalEnv>();
localRoutes.post(SEED_PATH, seedRoute);
localRoutes.route('/', icsTestRoutes); // GET /api/test/ics/<name>.ics, ENV=local only (routes/test.ts)
