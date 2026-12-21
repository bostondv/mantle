// The household's first write (the create RPC): settings, members and a starter Groceries list, in one transaction. The input is
// checked here before anything is written: planSetup is pure, writeSetup only inserts. The rules match scripts/household-sql.ts
// (the file import), so a household made either way is the same shape.
import { z } from 'zod';
import { householdLog, householdSettings, lists, members } from '../db/schema.ts';
import { newId } from '../lists/store.ts';
import type { SyncDb } from './db.ts';

/** The colours a member can have: the web's palette (packages/core/web MemberSheets). Anything else is refused. */
export const MEMBER_COLOURS = ['#3D74F2', '#E2508F', '#1FA36E', '#F0A01A', '#7C5CFA', '#E4572E', '#2AAFC2', '#8C6A4F', '#64748B'] as const;
export type MemberColour = (typeof MEMBER_COLOURS)[number];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

const MemberInput = z.object({
  name: z.string().trim().min(1).max(40),
  kid: z.boolean().optional(),
  email: z
    .string()
    .trim()
    .max(254)
    .regex(EMAIL)
    .transform((e) => e.toLowerCase())
    .optional(),
  color: z.enum(MEMBER_COLOURS).optional(),
  stars: z.boolean().optional(),
});

export const SetupInput = z.object({
  name: z.string().trim().min(1).max(60),
  timezone: z.string().refine(isZone, 'not an IANA time zone'),
  location: z.object({
    name: z.string().trim().min(1).max(120),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
  }),
  members: z.array(MemberInput).min(1).max(20),
});

export interface SetupIssue {
  path: string;
  code: string;
}

export interface SetupPlan {
  name: string;
  timezone: string;
  location: { name: string; lat: number; lon: number };
  primaryId: string;
  members: { id: string; name: string; color: MemberColour; email: string | null; kid: boolean; stars: boolean }[];
}

/** A member id from a name: lower-case letters and digits, hyphens between words. */
export function slugId(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return base || 'member';
}

/** Checks the input and plans the rows. Never writes. Issues carry the path and a code, never the values. */
export function planSetup(input: unknown): { ok: true; plan: SetupPlan } | { ok: false; issues: SetupIssue[] } {
  const parsed = SetupInput.safeParse(input);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: i.code })) };
  const v = parsed.data;

  const issues: SetupIssue[] = [];
  const adults = v.members.filter((m) => !m.kid);
  if (adults.length === 0) issues.push({ path: 'members', code: 'no_adult' });
  else if (!adults.some((m) => m.email)) issues.push({ path: 'members', code: 'no_sign_in_adult' });
  const emails = new Set<string>();
  v.members.forEach((m, i) => {
    if (m.kid && m.email) issues.push({ path: `members.${i}.email`, code: 'kid_with_email' });
    if (m.email && emails.has(m.email)) issues.push({ path: `members.${i}.email`, code: 'duplicate_email' });
    if (m.email) emails.add(m.email);
  });
  if (issues.length) return { ok: false, issues };

  // ids: the slug of each name, with -2, -3 ... on a clash
  const used = new Set<string>();
  const ids = v.members.map((m) => {
    const base = slugId(m.name);
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    return id;
  });

  // colours: the ones given, then the first palette colour nobody has yet
  const taken = new Set<string>(v.members.map((m) => m.color).filter((c): c is MemberColour => !!c));
  const free = MEMBER_COLOURS.filter((c) => !taken.has(c));
  const members = v.members.map((m, i) => {
    const color = m.color ?? free.shift() ?? MEMBER_COLOURS[i % MEMBER_COLOURS.length]!;
    return { id: ids[i]!, name: m.name, color, email: m.email ?? null, kid: m.kid ?? false, stars: m.stars ?? m.kid ?? false };
  });
  const primary = members.find((m) => !m.kid)!;
  return {
    ok: true,
    plan: {
      name: v.name,
      timezone: v.timezone,
      location: { name: v.location.name, lat: v.location.lat, lon: v.location.lon },
      primaryId: primary.id,
      members,
    },
  };
}

/**
 * Inserts the plan. Call inside one transaction (the caller's transactionSync), with no other writes: the settings row, the
 * members, the starter list (a shopping list, which becomes the groceries list) and a log row.
 */
export function writeSetup(db: SyncDb, plan: SetupPlan, now: number): { groceryListId: string } {
  const groceryListId = newId('l');
  db.insert(householdSettings)
    .values({
      id: 1,
      name: plan.name,
      timezone: plan.timezone,
      location_name: plan.location.name,
      lat: plan.location.lat,
      lon: plan.location.lon,
      grocery_list: groceryListId,
      primary_member: plan.primaryId,
      updated_at: now,
      updated_by: 'setup',
    })
    .run();
  plan.members.forEach((m, position) => {
    db.insert(members)
      .values({ id: m.id, name: m.name, color: m.color, email: m.email, kid: m.kid, stars: m.stars, position, archived_at: null })
      .run();
  });
  db.insert(lists)
    .values({
      id: groceryListId,
      title: 'Groceries',
      kind: 'shopping',
      sort: 'manual',
      aisle_order: null,
      color: null,
      emoji: null,
      position: 0,
      created_by: null,
      created_at: now,
      archived_at: null,
    })
    .run();
  db.insert(householdLog).values({ at: now, by: 'setup', action: 'household.create', detail: { members: plan.members.length } }).run();
  return { groceryListId };
}
