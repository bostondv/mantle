import { zValidator } from '@hono/zod-validator';
import { and, desc, eq, isNotNull, isNull, ne } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import type {
  ClockInfo, HouseholdLogEntry, HouseholdLogResponse, HouseholdResponse, Member, MemberResponse, Role,
} from '@fd/shared';
import { adultOf, familyWrite, requireAdult, requirePrimary, roleOf, writerOf } from '../auth/roles.ts';
import { isBirthdayText } from '../calendar/birthdays.ts';
import type { Db } from '../db/index.ts';
import { householdLog, householdSettings, importTokens, mcpTokens, oauthGrants, lists, members, pushDevices, sessions } from '../db/schema.ts';
import { CHORES_SYNC_KEYS } from '../chores/sync.ts';
import { DemoRefused } from '../demo/refuse.ts';
import type { AppEnv } from '../env.ts';
import { exportDatabase } from '../backup/export.ts';
import { adoptLegacyAccount, clearAccount } from '../google/store.ts';
import { loadHousehold, memberById, toMember } from '../household.ts';
import { resyncMealsCalendar } from '../meals/calendar-sync.ts';
import { MEAL_COLOR_IDS, MEAL_SLOTS } from '../meals/settings.ts';
import { getProviders } from '../providers/index.ts';
import { dayOf } from '../lib/time.ts';
import { checkFeature, requireRoom } from '../entitlements/guard.ts';
import { usageOf } from '../entitlements/usage.ts';

/**
 * The household (settings and members, all in D1) and its change log.
 *  GET    /api/household                    HouseholdResponse: the family as the app shows it (primaryMember included), plus the clock
 *  PATCH  /api/household                    settings: name, timezone, location {name, lat, lon}, grocery_list (a live app list), meal_times, nav,
 *                                           and primary only: calendar, chores_list, meals_to_calendar, meals_calendar_slots, meals_color,
 *                                           primary_member (a transfer to another active adult). The plan may refuse chores_list (Google
 *                                           Tasks) or meals_to_calendar (Google meals) when it turns them on; turning them off is never refused
 *  POST   /api/household/members            add a kid or an adult (an adult needs an email); calendar, calendar_owner, birthday.
 *                                           402 when the plan's member cap is full (entitlements/guard.ts)
 *  PATCH  /api/household/members/:id        edit one member (the id never changes); calendar, calendar_owner, birthday (null clears)
 *  DELETE /api/household/members/:id        archive a member (they can no longer sign in); not the primary
 *  GET    /api/household/log?limit=         an adult: the recent changes, newest first
 *  GET    /api/household/export             an adult: every table as one JSON file (a download)
 *  POST   /api/household/delete {confirm}   the primary: the whole household goes (its name, typed). The front destroys it (see below)
 *
 * Roles (auth/roles.ts): writes are for an adult (a phone session whose member is an adult with an email); the primary
 * may also change the household's Google bindings and transfer the role. A wall frame may change the family-safe settings
 * and add or edit people's basics while frame_family_settings is on (familyWrite); otherwise frames get 403. Every write
 * appends to household_log with `by` = the member id, or `frame:<device name>`.
 */
export const householdRoutes = new Hono<AppEnv>();

type Ctx = Context<AppEnv>;

/** What a wall frame may change, while the household allows it (auth/roles.ts familyWrite). */
const FRAME_SETTINGS = ['name', 'timezone', 'location', 'nav', 'meal_times', 'meals_to_calendar', 'meals_calendar_slots', 'meals_color', 'grocery_list'] as const;
const FRAME_NEW_KID = ['name', 'color', 'birthday', 'kid'] as const;
const FRAME_MEMBER = ['name', 'color', 'birthday'] as const;

/** Settings only the primary may change: the family's Google bindings, the meals on the calendar and the role itself. */
const PRIMARY_ONLY = ['calendar', 'chores_list', 'meals_to_calendar', 'meals_calendar_slots', 'meals_color', 'primary_member'] as const;

// ---- guards and helpers ----------------------------------------------------------------------------

const now = (c: Ctx) => c.var.providers.clock.now();

async function writeLog(db: Db, at: number, by: string, action: string, detail: Record<string, unknown>): Promise<void> {
  await db.insert(householdLog).values({ at, by, action, detail });
}

/**
 * A member who stops being an active adult (archived, or no longer able to sign in) owns no calendars any more: their
 * calendars go to the primary's connection. Owners must be active adults (calendarOwnerFor), so this keeps them valid.
 */
async function releaseCalendarsOf(db: Db, memberId: string, primary: string): Promise<void> {
  await db.update(members).set({ calendar_owner: primary }).where(eq(members.calendar_owner, memberId));
}

/** Signs a member out everywhere: every session row of theirs goes, and so do their import and assistant tokens and connected apps. */
async function revokeSessions(db: Db, memberId: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.member_id, memberId));
  await db.delete(pushDevices).where(eq(pushDevices.member_id, memberId));
  await db.delete(importTokens).where(eq(importTokens.member_id, memberId));
  await db.delete(mcpTokens).where(eq(mcpTokens.member_id, memberId));
  await db.delete(oauthGrants).where(eq(oauthGrants.member_id, memberId));
}

/** Active adults who can sign in (an email, not a kid), other than `exceptId`. Zero: nobody else could sign in. */
async function otherSignInAdults(db: Db, exceptId: string): Promise<number> {
  const rows = await db
    .select({ id: members.id })
    .from(members)
    .where(and(isNull(members.archived_at), eq(members.kid, false), isNotNull(members.email), ne(members.id, exceptId)))
    .all();
  return rows.length;
}

const isZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** A member id from a name: lower-case words joined by hyphens, unique among every row (archived ones too). */
export function slugFor(name: string, taken: Set<string>): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30) || 'member';
  let id = base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

const badRequest = (c: Ctx, message: string) => c.json({ error: 'invalid_request', message }, 400);
const forbidden = (c: Ctx, message: string) => c.json({ error: 'forbidden', message }, 403);

/** A refusal from a check that answers with a status, a code and a message. */
type Refusal = { status: 400 | 403; error: string; message: string };

/**
 * The calendar owner a member row ends up with, and who may set it. The owner is the adult whose Google connection reads
 * and writes the calendar. No calendar means no owner. The default owner is the member for an adult and the editor for a
 * kid (so the primary editing a kid gets the primary). A non-primary adult may change only their own row's calendar (or a
 * kid's) and may name only themselves as owner; the primary may name any active adult.
 * `target` is the row after the change (kid, adult) and before it (calendar, owner); `change` holds the request's fields.
 */
async function calendarOwnerFor(
  db: Db,
  actor: Member,
  role: Role,
  target: { id: string; kid: boolean; adult: boolean; calendar: string | null; owner: string | null },
  change: { calendar?: string | null; owner?: string | null },
): Promise<{ owner: string | null } | Refusal> {
  if (change.calendar === undefined && change.owner === undefined) return { owner: target.owner };
  if (role !== 'primary' && target.id !== actor.id && !target.kid) {
    return { status: 403, error: 'forbidden', message: "Only the primary member can change another adult's calendar." };
  }
  const calendar = change.calendar === undefined ? target.calendar : change.calendar;
  if (!calendar) return { owner: null };
  let owner = change.owner === undefined ? target.owner : change.owner;
  owner ??= target.kid ? actor.id : target.id;
  if (role !== 'primary' && owner !== actor.id) {
    return { status: 403, error: 'forbidden', message: "Only the primary member can choose another adult's Google connection for a calendar." };
  }
  const ownerOk =
    owner === target.id
      ? target.adult
      : !!(await db
          .select({ id: members.id })
          .from(members)
          .where(and(eq(members.id, owner), isNull(members.archived_at), eq(members.kid, false), isNotNull(members.email)))
          .get());
  if (!ownerOk) return { status: 400, error: 'invalid_request', message: 'calendar_owner must be an adult who can sign in' };
  return { owner };
}

// ---- schemas ---------------------------------------------------------------------------------------

const name = z.string().trim().min(1).max(40);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'expected a colour like #3D74F2');
const email = z.string().trim().max(254).pipe(z.email('expected an email address')).transform((s) => s.toLowerCase());
const calendarId = z.string().trim().min(1).max(255);
const mealTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 17:30');
const memberRef = z.string().min(1).max(40);
/** A date of birth, 'YYYY-MM-DD' with the year (a real date, from 1900). The handler refuses a future one (the clock's today). */
const birthday = z.string().refine(isBirthdayText, 'expected a real date of birth, YYYY-MM-DD (from 1900)');

const navIds = z.array(z.enum(['calendar', 'lists', 'meals', 'chores', 'recipes', 'photos', 'notes', 'draw'])).max(8).transform((ids) => [...new Set(ids)]);

const settingsPatch = z
  .object({
    name: z.string().trim().min(1).max(60),
    timezone: z.string().trim().max(60).refine(isZone, 'unknown time zone'),
    location: z.object({
      name: z.string().trim().min(1).max(80),
      lat: z.number().min(-90).max(90),
      lon: z.number().min(-180).max(180),
    }),
    calendar: calendarId.nullable(),
    grocery_list: calendarId.nullable(),
    chores_list: calendarId.nullable(),
    meals_to_calendar: z.boolean(),
    meals_calendar_slots: z
      .array(z.enum(MEAL_SLOTS))
      .max(3)
      .transform((slots) => MEAL_SLOTS.filter((m) => slots.includes(m))),
    meal_times: z.object({ breakfast: mealTime, lunch: mealTime, dinner: mealTime }),
    meals_color: z.enum(MEAL_COLOR_IDS),
    nav: z.object({ order: navIds, hidden: navIds }).nullable(),
    primary_member: memberRef,
    frame_family_settings: z.boolean(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

const createMember = z.object({
  name,
  color,
  kid: z.boolean().optional(),
  email: email.nullable().optional(),
  stars: z.boolean().optional(),
  calendar: calendarId.nullable().optional(),
  calendar_owner: memberRef.nullable().optional(),
  birthday: birthday.nullable().optional(),
});

const memberParam = z.object({ id: z.string().min(1).max(40) });

const patchMember = z
  .object({
    name,
    color,
    kid: z.boolean(),
    email: email.nullable(),
    stars: z.boolean(),
    calendar: calendarId.nullable(),
    calendar_owner: memberRef.nullable(),
    birthday: birthday.nullable(),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'nothing to change');

// ---- reads -----------------------------------------------------------------------------------------

function clockInfo(c: { var: AppEnv['Variables'] }): ClockInfo {
  const { clock } = c.var.providers;
  return { now: clock.now(), timezone: clock.timezone, fixed: clock.fixed };
}

/**
 * GET /api/household: the household as the app shows it (members with colours, emails, calendars and their owners, time
 * zone, grocery list id, primary member) plus the app clock. Everything is behind the auth gate, so emails are only ever
 * sent to signed-in clients.
 */
householdRoutes.get('/', async (c) => {
  // the plan is for every signed-in client; the usage is for an adult (a frame or a kid gets the plan only)
  const usage = adultOf(c) ? await usageOf(c.var.db, now(c), c.var.household.timezone) : undefined;
  const body: HouseholdResponse = {
    ...c.var.household,
    clock: clockInfo(c),
    mockCalendar: c.env.CALENDAR_PROVIDER === 'mock',
    plan: c.var.plan,
    ...(usage ? { usage } : {}),
  };
  return c.json(body);
});

/** GET /api/household/log?limit=: newest first. */
householdRoutes.get('/log', requireAdult, zValidator('query', z.object({ limit: z.coerce.number().int().min(1).max(200).default(30) })), async (c) => {
  const rows = await c.var.db.select().from(householdLog).orderBy(desc(householdLog.id)).limit(c.req.valid('query').limit).all();
  const entries: HouseholdLogEntry[] = rows.map((r) => ({ id: r.id, at: r.at, by: r.by, action: r.action, detail: r.detail ?? null }));
  const body: HouseholdLogResponse = { entries };
  return c.json(body);
});

// ---- settings --------------------------------------------------------------------------------------

householdRoutes.patch('/', familyWrite(FRAME_SETTINGS), zValidator('json', settingsPatch), async (c) => {
  const b = c.req.valid('json');
  // a demo's weather is for its own fixed city: a new place would be looked up with the weather service
  if (c.var.demo && b.location !== undefined) throw new DemoRefused();
  // a frame's fields were already checked (FRAME_SETTINGS, which holds the meals on the calendar)
  if (adultOf(c) && roleOf(c) !== 'primary' && PRIMARY_ONLY.some((k) => b[k] !== undefined)) {
    return forbidden(c, 'Only the primary member can change the family calendar, the chores list, the meals on the calendar or the primary member.');
  }
  // the grocery list is an app list (lists, not Google Tasks): a live one, or null to clear it
  if (b.grocery_list) {
    const list = await c.var.db.select({ id: lists.id }).from(lists).where(and(eq(lists.id, b.grocery_list), isNull(lists.archived_at))).get();
    if (!list) return badRequest(c, 'the grocery list must be one of your lists');
  }
  // turning a Google feature on needs the plan's feature (turning it off is never refused)
  if (b.chores_list) checkFeature(c, 'google_tasks');
  if (b.meals_to_calendar === true) checkFeature(c, 'google_meals');
  const by = writerOf(c);
  const at = now(c);
  const set: Partial<typeof householdSettings.$inferInsert> = {};
  const changed: Record<string, unknown> = {};
  if (b.name !== undefined) {
    set.name = b.name;
    changed.name = b.name;
  }
  if (b.timezone !== undefined) {
    set.timezone = b.timezone;
    changed.timezone = b.timezone;
  }
  if (b.location !== undefined) {
    set.location_name = b.location.name;
    set.lat = b.location.lat;
    set.lon = b.location.lon;
    changed.location = b.location;
  }
  if (b.calendar !== undefined) {
    set.calendar = b.calendar;
    changed.calendar = b.calendar;
  }
  if (b.grocery_list !== undefined) {
    set.grocery_list = b.grocery_list;
    changed.grocery_list = b.grocery_list;
  }
  if (b.chores_list !== undefined) {
    set.chores_list = b.chores_list;
    changed.chores_list = b.chores_list;
  }
  if (b.meals_to_calendar !== undefined) {
    set.meals_to_calendar = b.meals_to_calendar;
    changed.meals_to_calendar = b.meals_to_calendar;
  }
  if (b.meals_calendar_slots !== undefined) {
    set.meals_calendar_slots = b.meals_calendar_slots;
    changed.meals_calendar_slots = b.meals_calendar_slots;
  }
  if (b.meal_times !== undefined) {
    set.meal_times = b.meal_times;
    changed.meal_times = b.meal_times;
  }
  if (b.meals_color !== undefined) {
    set.meals_color = b.meals_color;
    changed.meals_color = b.meals_color;
  }
  if (b.nav !== undefined) {
    set.nav = b.nav;
    changed.nav = b.nav;
  }
  if (b.frame_family_settings !== undefined) {
    set.frame_family_settings = b.frame_family_settings;
    changed.frame_family_settings = b.frame_family_settings;
  }
  // a transfer of the primary role: the target is an active adult who can sign in. The one legacy Google connection
  // belongs to the current primary, so it moves to their key before the role changes hands.
  let transfer: { from: string; to: string } | null = null;
  if (b.primary_member !== undefined && b.primary_member !== c.var.household.primaryMember) {
    const target = await c.var.db.select().from(members).where(eq(members.id, b.primary_member)).get();
    if (!target || target.archived_at !== null || target.kid || !target.email) {
      return badRequest(c, 'the primary member must be an active adult who can sign in');
    }
    transfer = { from: c.var.household.primaryMember, to: target.id };
    await adoptLegacyAccount(c.env.CACHE, transfer.from);
    set.primary_member = transfer.to;
  }
  await c.var.db.update(householdSettings).set({ ...set, updated_at: at, updated_by: by }).where(eq(householdSettings.id, 1));
  await writeLog(c.var.db, at, by, 'settings.update', { changes: changed });
  if (transfer) await writeLog(c.var.db, at, by, 'primary.transfer', { from: transfer.from, to: transfer.to });
  // a different chores list starts a fresh sync: a full pull of the new list on the next pass, no stale error
  if (b.chores_list !== undefined && b.chores_list !== c.var.household?.choresList) {
    await Promise.all([c.env.CACHE.delete(CHORES_SYNC_KEYS.last), c.env.CACHE.delete(CHORES_SYNC_KEYS.error)]);
  }
  // any meal setting re-syncs the planned meals on the family calendar, with the household as it is now. Without the plan's
  // Google meals feature only a turn-off writes (it removes the events); nothing new is written.
  const mealsSetting = b.meals_to_calendar !== undefined || b.meals_calendar_slots !== undefined || b.meal_times !== undefined || b.meals_color !== undefined;
  if (mealsSetting && (c.var.plan.features.google_meals || b.meals_to_calendar === false)) {
    const fresh = await loadHousehold(c.var.db);
    if (fresh) {
      await resyncMealsCalendar({ db: c.var.db, providers: getProviders(c.env, c.var.db, fresh), household: fresh, origin: c.env.PUBLIC_ORIGIN });
    }
  }
  return c.json({ ok: true });
});

// ---- members ---------------------------------------------------------------------------------------

householdRoutes.post('/members', familyWrite(FRAME_NEW_KID, (b) => b.kid === true), zValidator('json', createMember), async (c) => {
  const db = c.var.db;
  const b = c.req.valid('json');
  const actor = adultOf(c);
  const kid = b.kid ?? false;
  const address = b.email ?? null;
  if (c.var.demo && address) throw new DemoRefused();
  if (kid && address) return badRequest(c, 'kids cannot have an email');
  if (!kid && !address) return badRequest(c, 'an adult needs an email to sign in');
  if (b.birthday && b.birthday > dayOf(now(c), c.var.providers.clock.timezone)) return badRequest(c, 'a birthday cannot be in the future');

  const existing = await db.select({ id: members.id, email: members.email, position: members.position }).from(members).all();
  if (address && existing.some((m) => m.email === address)) {
    return c.json({ error: 'email_taken', message: 'Another member already has that email (archived members keep theirs).' }, 409);
  }
  const id = slugFor(b.name, new Set(existing.map((m) => m.id)));
  // a frame sends no calendar fields (FRAME_NEW_KID), so only an adult gets as far as choosing an owner
  const owned = actor
    ? await calendarOwnerFor(
        db,
        actor,
        roleOf(c),
        { id, kid, adult: !kid && !!address, calendar: null, owner: null },
        b.calendar || b.calendar_owner ? { calendar: b.calendar ?? null, owner: b.calendar_owner } : {},
      )
    : { owner: null };
  if ('status' in owned) return c.json({ error: owned.error, message: owned.message }, owned.status);
  const position = Math.max(-1, ...existing.map((m) => m.position)) + 1;
  const at = now(c);
  // the address is claimed for this household before anything is written: another household holding it refuses the add
  if (address && (await c.var.directory.claim(address, c.var.householdId, id)) === 'taken') {
    return c.json({ error: 'email_in_use', message: 'That email already belongs to another family.' }, 409);
  }
  // the plan's member cap, checked right before the insert (no await between them); a refused add gives its address back
  try {
    await requireRoom(c, 'members');
  } catch (err) {
    if (address) await c.var.directory.release(address, c.var.householdId);
    throw err;
  }
  await db.insert(members).values({
    id,
    name: b.name,
    color: b.color,
    email: address,
    kid,
    stars: b.stars ?? false,
    calendar: b.calendar ?? null,
    calendar_owner: owned.owner,
    birthday: b.birthday ?? null,
    position,
    archived_at: null,
  });
  await writeLog(db, at, writerOf(c), 'member.add', { id, name: b.name, kid, stars: b.stars ?? false });
  const row = await db.select().from(members).where(eq(members.id, id)).get();
  const body: MemberResponse = { member: toMember(row!) };
  return c.json(body, 201);
});

householdRoutes.patch('/members/:id', familyWrite(FRAME_MEMBER), zValidator('param', memberParam), zValidator('json', patchMember), async (c) => {
  const db = c.var.db;
  const { id } = c.req.valid('param');
  const b = c.req.valid('json');
  const actor = adultOf(c);
  const row = await db.select().from(members).where(eq(members.id, id)).get();
  if (!row || row.archived_at !== null) return c.json({ error: 'not_found' }, 404);

  if (c.var.demo && b.email !== undefined && b.email !== row.email) throw new DemoRefused();
  const nextKid = b.kid ?? row.kid;
  const nextEmail = b.email === undefined ? row.email : b.email;
  if (nextKid && nextEmail) return badRequest(c, 'kids cannot have an email');
  if (nextEmail && nextEmail !== row.email) {
    const clash = await db.select({ id: members.id }).from(members).where(eq(members.email, nextEmail)).get();
    if (clash) return c.json({ error: 'email_taken', message: 'Another member already has that email (archived members keep theirs).' }, 409);
  }
  if (b.birthday && b.birthday > dayOf(now(c), c.var.providers.clock.timezone)) return badRequest(c, 'a birthday cannot be in the future');
  const adultBefore = !row.kid && !!row.email;
  const adultAfter = !nextKid && !!nextEmail;
  if (actor?.id === id && adultBefore && !adultAfter && (await otherSignInAdults(db, id)) === 0) {
    return c.json({ error: 'last_adult', message: 'You are the last adult who can sign in, so you cannot remove your own email.' }, 409);
  }
  if (id === c.var.household.primaryMember && !adultAfter) {
    return c.json({ error: 'primary_member', message: 'The primary member must be an adult who can sign in. Transfer the primary role first.' }, 409);
  }

  const addressChanges = b.email !== undefined && nextEmail !== row.email;
  if (addressChanges && nextEmail && (await c.var.directory.claim(nextEmail, c.var.householdId, id)) === 'taken') {
    return c.json({ error: 'email_in_use', message: 'That email already belongs to another family.' }, 409);
  }

  const touchesCalendar = b.calendar !== undefined || b.calendar_owner !== undefined;
  let owner = row.calendar_owner;
  if (touchesCalendar) {
    const resolved = await calendarOwnerFor(
      db,
      actor!, // a frame sends no calendar fields (FRAME_MEMBER)
      roleOf(c),
      { id, kid: nextKid, adult: adultAfter, calendar: row.calendar, owner: row.calendar_owner },
      { calendar: b.calendar, owner: b.calendar_owner },
    );
    if ('status' in resolved) return c.json({ error: resolved.error, message: resolved.message }, resolved.status);
    owner = resolved.owner;
  }

  const set: Partial<typeof members.$inferInsert> = {};
  const changes: Record<string, unknown> = {};
  if (b.name !== undefined) {
    set.name = b.name;
    changes.name = b.name;
  }
  if (b.color !== undefined) {
    set.color = b.color;
    changes.color = b.color;
  }
  if (b.kid !== undefined) {
    set.kid = b.kid;
    changes.kid = b.kid;
  }
  if (b.stars !== undefined) {
    set.stars = b.stars;
    changes.stars = b.stars;
  }
  if (b.calendar !== undefined) {
    set.calendar = b.calendar;
    changes.calendar = b.calendar;
  }
  if (touchesCalendar) {
    set.calendar_owner = owner;
    if (owner !== row.calendar_owner) changes.calendar_owner = owner;
  }
  if (b.birthday !== undefined && b.birthday !== row.birthday) {
    set.birthday = b.birthday;
    // the date itself stays out of the log, as the email does
    changes.birthday = b.birthday && row.birthday ? 'changed' : b.birthday ? 'added' : 'removed';
  }
  if (b.email !== undefined && nextEmail !== row.email) {
    set.email = nextEmail;
    // the address itself stays out of the log
    changes.email = row.email && nextEmail ? 'changed' : nextEmail ? 'added' : 'removed';
  }
  await db.update(members).set(set).where(eq(members.id, id));
  if (addressChanges && row.email) await c.var.directory.release(row.email, c.var.householdId);
  if (!adultAfter) await releaseCalendarsOf(db, id, c.var.household.primaryMember);
  // a changed or removed address signs the member out everywhere, so an old address can't keep a session;
  // turning a member into a kid does too (kids are not adults: their sessions and import token end)
  if ((row.email && nextEmail !== row.email) || (nextKid && !row.kid)) await revokeSessions(db, id);
  await writeLog(db, now(c), writerOf(c), 'member.update', { id, changes });
  const updated = await db.select().from(members).where(eq(members.id, id)).get();
  const body: MemberResponse = { member: toMember(updated!) };
  return c.json(body);
});

/** Archives a member: they leave the household, their sessions end, and their email no longer signs them in. */
householdRoutes.delete('/members/:id', requireAdult, zValidator('param', memberParam), async (c) => {
  const db = c.var.db;
  const { id } = c.req.valid('param');
  const actor = adultOf(c)!;
  const row = await db.select().from(members).where(eq(members.id, id)).get();
  if (!row || row.archived_at !== null) return c.json({ error: 'not_found' }, 404);
  if (actor.id === id && (await otherSignInAdults(db, id)) === 0) {
    return c.json({ error: 'last_adult', message: 'You are the last adult who can sign in, so you cannot archive yourself.' }, 409);
  }
  if (id === c.var.household.primaryMember) {
    return c.json({ error: 'primary_member', message: 'Transfer the primary role before archiving this member.' }, 409);
  }
  const at = now(c);
  await db.update(members).set({ archived_at: at }).where(eq(members.id, id));
  await releaseCalendarsOf(db, id, c.var.household.primaryMember);
  await clearAccount(c.env.CACHE, id);
  if (row.email) await c.var.directory.release(row.email, c.var.householdId);
  await revokeSessions(db, id);
  await writeLog(db, at, actor.id, 'member.archive', { id, name: row.name });
  return c.json({ ok: true });
});

/**
 * An adult leaves the family: their address is released (it can join another family), their member is archived and their
 * sessions end. The primary must hand the role over first.
 */
householdRoutes.post('/leave', requireAdult, async (c) => {
  const db = c.var.db;
  const actor = adultOf(c)!;
  if (actor.id === c.var.household.primaryMember) {
    return c.json({ error: 'transfer_first', message: 'Transfer the primary role to another adult before you leave.' }, 409);
  }
  const row = await db.select().from(members).where(eq(members.id, actor.id)).get();
  if (!row || row.archived_at !== null) return c.json({ error: 'not_found' }, 404);
  const at = now(c);
  await db.update(members).set({ archived_at: at }).where(eq(members.id, actor.id));
  await releaseCalendarsOf(db, actor.id, c.var.household.primaryMember);
  await clearAccount(c.env.CACHE, actor.id);
  if (row.email) await c.var.directory.release(row.email, c.var.householdId);
  await revokeSessions(db, actor.id);
  await writeLog(db, at, actor.id, 'member.leave', { id: actor.id, name: row.name });
  return c.json({ ok: true });
});

/** The name typed to confirm a deletion. */
const deleteBody = z.object({ confirm: z.string().max(200) });

/** The answer header that asks the front to destroy this household (front/app.ts). Only this route sends it. */
export const DESTROY_HEADER = 'x-fd-destroy';

/**
 * POST /api/household/delete: the primary deletes the whole household (its settings, members, sessions, photos and sign-in
 * addresses). The confirmation is the household's name, typed. Nothing is deleted here: this object cannot destroy itself from
 * inside a request, so the answer carries DESTROY_HEADER and the front destroys the object (front/app.ts deleteHousehold).
 */
householdRoutes.post('/delete', requirePrimary, zValidator('json', deleteBody), (c) => {
  if (c.req.valid('json').confirm.trim() !== c.var.household.name) {
    return c.json({ error: 'confirm_mismatch', message: 'Type the household name to delete it.' }, 400);
  }
  return c.json({ ok: true }, 200, { [DESTROY_HEADER]: 'household' });
});

/**
 * GET /api/household/export: every table the household keeps, as one JSON file (backup/export.ts: the same tables the nightly
 * backup keeps, without sign-in state). Adults only: the file holds every member's email address.
 */
householdRoutes.get('/export', requireAdult, async (c) => {
  const body = await exportDatabase(c.var.db, now(c));
  return c.body(JSON.stringify(body, null, 2), 200, {
    'content-type': 'application/json; charset=utf-8',
    'content-disposition': `attachment; filename="mantle-export-${body.exported_at.slice(0, 10)}.json"`,
    'cache-control': 'no-store',
  });
});

/** GET /api/clock: the app's "now" (fixed in local dev). The client derives an offset from it. */
export const clockRoutes = new Hono<AppEnv>();
clockRoutes.get('/', (c) => c.json(clockInfo(c)));
