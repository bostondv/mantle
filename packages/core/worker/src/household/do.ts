// The Durable Object of one household: its SQLite (migrated when the object starts), its scoped environment, its app, its
// jobs and its alarms. Exported from each entry as `HouseholdDO = makeHouseholdDO()` and addressed by name: the name is the
// household id (`HOUSEHOLD.idFromName(id)`, see front/app.ts). Everything here is about one household; nothing is shared.
import { DurableObject } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import type { Entitlements, HouseholdConfig, Member, Usage } from '@fd/shared';
import { hashToken, insertSession, sessionOf, type Session } from '../auth/session.ts';
import { phoneDeviceName } from '../auth/ua.ts';
import type { Db } from '../db/index.ts';
import { householdLog, members as membersTable, sessions } from '../db/schema.ts';
import type { AppEnv, Env, HostEnv } from '../env.ts';
import { loadHousehold, memberById, memberByEmail, signInMembers } from '../household.ts';
import { lobbyOf } from '../lobby/rpc.ts';
import { discardBody } from '../lib/discard-body.ts';
import { MIGRATIONS } from '../../migrations/index.ts';
import { issueGrant, refreshGrant, revokeGrant, type GrantInput, type IssuedTokens, type RefreshInput } from '../oauth/grants.ts';
import {
  loadNoticeChannel,
  NoticeInput,
  seesNotice,
  sendNotice,
  type NoticeCategory,
  type NoticePreferenceResult,
  type SendNoticeResult,
} from '../push/notice.ts';
import { SingleDirectory, type Directory } from '../tenancy.ts';
import { entitlementsSchema, loadEntitlements, storeEntitlements } from '../entitlements/plan.ts';
import { roomFull } from '../entitlements/guard.ts';
import { countMembers, usageOf } from '../entitlements/usage.ts';
import { createHouseholdApp } from './app.ts';
import { DEMO_MEMBER, demoHouseholdSql, writeDemoContent } from '../demo/content.ts';
import { DEMO_META, DemoInput, type CreateDemoResult, type DemoInfo } from '../demo/create.ts';
import { randomToken } from '../lib/crypto.ts';
import { getProviders } from '../providers/index.ts';
import { planSetup, writeSetup, MEMBER_COLOURS, type SetupIssue } from './create.ts';
import { checkHouseholdFile, householdSql, type HouseholdFile } from './file.ts';
import { seedHousehold, type SeedResult } from './seed.ts';
import { openDb, openSyncDb, type SyncDb } from './db.ts';
import { scopedEnv } from './env.ts';
import { HOUSEHOLD_HEADER } from './id.ts';
import { anyAdultConnected, runFeeds, runNightly, runSync, type JobName, type JobReport } from './jobs.ts';
import { KvStore } from './kv.ts';
import { migrate, MigrationError, type Migration } from './migrate.ts';
import { householdPrefix } from './photos.ts';
import { FIVE_MINUTES, icsDue, nextAlarm, nightlyDue, type AlarmState } from './schedule.ts';
import { nextFeedSync } from '../calendar/feeds.ts';

export interface HouseholdDOOptions {
  /** The migrations to apply: the bundled list (migrations/index.ts) unless a test passes its own (a failing one, say). */
  migrations?: readonly Migration[];
  /** Who belongs where (tenancy.ts). Default: this Worker's one household, whose own members answer the lookups. */
  directory?: (env: HostEnv) => Directory;
  /**
   * What the household may do until the control plane pushes its plan (entitlements/plan.ts). Required: a Worker states its
   * own default, so an entry that forgets it cannot fall back to unlimited by accident. Self: SELF_ENTITLEMENTS.
   */
  defaultEntitlements: Entitlements;
  /** The host's own notices (push/notice.ts). None (the default, and self-hosted): no setting, and nothing to send. */
  noticeCategory?: NoticeCategory;
}

/** Where a sign-in leads inside the household: a member who may sign in (an adult with an email, not archived). */
export interface SignInTarget {
  member_id: string;
  name: string;
}

export interface NewSession {
  kind: 'phone' | 'frame';
  /** A phone's member. A frame has none. */
  member_id: string | null;
  /** Omitted for a phone: it is named from the member and the browser. */
  device_name: string | null;
  user_agent: string | null;
}

/** An invited person's acceptance: the verified address joins the member, or a new adult is created for it. */
export interface AcceptInput {
  member_id: string;
  new_member: boolean;
  name: string | null;
  color: string | null;
  email: string;
}

export type AcceptResult =
  | { ok: true; member_id: string }
  | { ok: false; error: 'member_gone' | 'email_in_use' | 'has_email' | 'plan_limit' };

export type SetEntitlementsResult = { ok: true } | { ok: false; error: 'invalid' };

export interface ImportInput {
  file: unknown;
  /** A household that is already set up is replaced only when this is set (the import is an upsert otherwise). */
  overwrite: boolean;
  /** Who the change is for: the members' updated_by and the log entry. */
  by: string;
}

export type ImportResult = { ok: true; members: number } | { ok: false; error: 'already_set_up' | 'invalid'; message?: string };

/** The methods the front and the tests call on a household object (RPC). Each one is a public method of the class. */
export interface HouseholdRpc {
  status(): Promise<HouseholdStatus>;
  create(input: unknown): Promise<CreateResult>;
  /**
   * The host's hook for a "try it without signing up" demo (demo/create.ts): fills a brand-new object with made-up content,
   * marks it a demo for good, and returns a session token of its main adult that ends with the demo. Nothing in core calls
   * this: a household is a demo only when a host makes one. Refused when the object already has a household.
   */
  createDemo(input: unknown): Promise<CreateDemoResult>;
  destroy(): Promise<{ photosDeleted: number }>;
  runJob(name: JobName): Promise<JobReport>;
  /** The session a token is, or null. */
  session(token: string): Promise<Session | null>;
  /** A new connected app for a consent already given (front/oauth.tsx). Null when the member may not sign in. */
  oauthGrant(input: GrantInput): Promise<IssuedTokens | null>;
  /** New tokens for a refresh token. Null when it is not good; one used before also revokes its grant. */
  oauthRefresh(input: RefreshInput): Promise<IssuedTokens | null>;
  oauthRevoke(grantId: string): Promise<void>;
  /** A session row for a phone (its member must be able to sign in) or a frame. Returns the token, or null when refused. */
  createSession(opts: NewSession): Promise<string | null>;
  memberByEmail(email: string): Promise<SignInTarget | null>;
  signInMember(memberId: string): Promise<SignInTarget | null>;
  signInMembers(): Promise<Member[]>;
  acceptInvite(input: AcceptInput): Promise<AcceptResult>;
  importFile(input: ImportInput): Promise<ImportResult>;
  /** The control plane's push of this household's plan (billing). Validated here; stored until the next push. */
  setEntitlements(input: unknown): Promise<SetEntitlementsResult>;
  /** What the household uses now (the plan's counts and counters). */
  usage(): Promise<Usage>;
  /**
   * The host's hook to send one of its notices to a member (push/notice.ts): pushes it unless they chose email or turned
   * notifications off, once per idempotency key. The email is the host's to send, from the answer.
   */
  sendNotice(input: unknown): Promise<SendNoticeResult>;
  /** How this member wants the host's notices. */
  noticePreference(memberId: string): Promise<NoticePreferenceResult>;
  /** Local only: loads a fixture's statements and images (household/seed.ts). Refused outside ENV=local. */
  seed(input: unknown): Promise<SeedResult>;
}

/** The object's class as the entries see it: a constructor, not the anonymous class (declaration emit cannot name that). */
export type HouseholdDOClass = new (ctx: DurableObjectState, env: HostEnv) => DurableObject<HostEnv> & HouseholdRpc;

export interface HouseholdStatus {
  householdId: string;
  /** Settings and at least one active member exist. */
  setUp: boolean;
  /** False when the migrations failed or the household was deleted: every request is then refused (503, or 410 once deleted). */
  available: boolean;
}

export type CreateResult =
  | { ok: true; memberIds: string[]; groceryListId: string }
  | { ok: false; error: 'already_set_up' | 'deleted' }
  | { ok: false; error: 'invalid'; issues: SetupIssue[] };

const CREATED_AT = 'created_at';
const LAST_NIGHTLY = 'last_nightly';

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'unknown');

const unavailable = () => Response.json({ error: 'household_unavailable' }, { status: 503 });
/** A deleted household answers this for every request, and nothing is written to it again. */
const deleted = () => Response.json({ error: 'household_deleted', message: 'This household was deleted.' }, { status: 410 });

/** A request this object refuses without reading its body: the body is cancelled first (lib/discard-body.ts). */
async function refused(request: Request, res: Response): Promise<Response> {
  await discardBody(request);
  return res;
}

/** Stands in for a household that is not set up: no members. */
const EMPTY: HouseholdConfig = { name: '', timezone: 'UTC', primaryMember: '', location: { name: '', lat: 0, lon: 0 }, groceryList: '', choresList: null, members: [] };

function getMeta(storage: DurableObjectStorage, key: string): string | null {
  const row = storage.sql.exec<{ value: string }>('SELECT value FROM _fd_meta WHERE key = ?', key).toArray()[0];
  return row ? row.value : null;
}

function setMeta(storage: DurableObjectStorage, key: string, value: string): void {
  storage.sql.exec('INSERT INTO _fd_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
}

/** Deletes every object under a prefix, a page of 1000 keys at a time: each page is deleted before the next is listed. */
async function deletePrefix(bucket: R2Bucket, prefix: string): Promise<number> {
  let cursor: string | undefined;
  let deleted = 0;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    if (page.objects.length) await bucket.delete(page.objects.map((o) => o.key));
    deleted += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
}

export function makeHouseholdDO(options: HouseholdDOOptions): HouseholdDOClass {
  const migrations = options.migrations ?? MIGRATIONS;
  const defaults = options.defaultEntitlements;
  const notice = options.noticeCategory;

  return class HouseholdDO extends DurableObject<HostEnv> {
    readonly #householdId: string;
    readonly #db: Db;
    readonly #syncDb: SyncDb;
    readonly #scoped: Env;
    readonly #app: Hono<AppEnv>;
    readonly #directory: Directory;
    /** The plan until one is pushed (the entry's default). */
    readonly #defaults: Entitlements = defaults;
    /** The migrations failed: the object refuses requests, and the next start retries them (one transaction per migration). */
    #failed = false;
    /**
     * The household was deleted: its tombstone is in the lobby (checked when the object starts), or destroy() ran here. Its storage
     * is gone and every request answers 410.
     */
    #gone = false;
    /** The demo marker, null for every real household. */
    #demo: DemoInfo | null = null;
    /** Notices being sent now, by idempotency key (push/notice.ts). */
    readonly #noticeSends = new Map<string, Promise<SendNoticeResult>>();

    constructor(ctx: DurableObjectState, env: HostEnv) {
      super(ctx, env);
      const id = ctx.id.name;
      if (!id) throw new Error('a household object is addressed by name');
      this.#householdId = id;
      this.#db = openDb(ctx.storage);
      this.#syncDb = openSyncDb(ctx.storage);
      this.#scoped = scopedEnv(env, id, ctx.storage);
      this.#directory =
        options.directory?.(env) ??
        new SingleDirectory(async (email) => {
          const target = await this.#placementOf(email);
          return target ? { household_id: id, member_id: target.member_id } : null;
        });
      this.#app = createHouseholdApp({
        db: this.#db,
        householdId: id,
        afterChange: () => this.#reschedule(),
        demo: () => this.#demo,
        notice,
        directory: this.#directory,
        lobby: lobbyOf(env),
        defaults,
      });
      // blockConcurrencyWhile: no request runs before the schema is current. A household deleted earlier (its tombstone is in the
      // lobby) is not brought back: its storage is wiped again and nothing is migrated. A lobby call that fails resets the object.
      ctx.blockConcurrencyWhile(async () => {
        if (await lobbyOf(env).isTombstoned(id)) {
          this.#gone = true;
          await ctx.storage.deleteAll();
          return;
        }
        try {
          migrate(ctx.storage, migrations);
          const demo = getMeta(ctx.storage, DEMO_META);
          this.#demo = demo === null ? null : (JSON.parse(demo) as DemoInfo);
        } catch (err) {
          this.#failed = true;
          // the name and the error type only: a message can carry data
          console.error(`[household] ${err instanceof MigrationError ? err.migration : 'startup'} failed: ${errorName(err)}`);
        }
      });
    }

    override async fetch(request: Request): Promise<Response> {
      if (this.#gone) return refused(request, deleted());
      if (!this.#available()) return refused(request, unavailable());
      // the front routed this request here by its household id; anything else is not ours to answer
      if (request.headers.get(HOUSEHOLD_HEADER) !== this.#householdId) {
        return refused(request, Response.json({ error: 'wrong_household' }, { status: 400 }));
      }
      // a demo reaches no model (list aisles are the only use outside the refused routes)
      const res = await this.#app.fetch(request, this.#demo ? { ...this.#scoped, AI: undefined } : this.#scoped);
      // the app refuses some requests before reading them (not set up, the gate, CSRF, the size limit): their bodies are cancelled
      await discardBody(request);
      return res;
    }

    /** RPC: this household's state. */
    async status(): Promise<HouseholdStatus> {
      const available = this.#available();
      const setUp = available && (await loadHousehold(this.#db)) !== null;
      return { householdId: this.#householdId, setUp, available };
    }

    /**
     * RPC: sets the household up in one transaction: settings, members and a starter Groceries list. Refused when settings
     * already exist. The input is checked before anything is written (household/create.ts).
     */
    async create(input: unknown): Promise<CreateResult> {
      // a deleted household is never set up again under its id (its tombstone outlives the object)
      if (this.#gone) return { ok: false, error: 'deleted' };
      this.#requireAvailable();
      const planned = planSetup(input);
      if (!planned.ok) return { ok: false, error: 'invalid', issues: planned.issues };
      const now = Date.now();
      const result = this.ctx.storage.transactionSync((): CreateResult => {
        if (this.ctx.storage.sql.exec('SELECT 1 FROM household_settings WHERE id = 1').toArray().length > 0) {
          return { ok: false, error: 'already_set_up' };
        }
        const { groceryListId } = writeSetup(this.#syncDb, planned.plan, now);
        setMeta(this.ctx.storage, CREATED_AT, String(now));
        // the first nightly run is at the next 03:00, not straight after set-up
        setMeta(this.ctx.storage, LAST_NIGHTLY, String(now));
        return { ok: true, memberIds: planned.plan.members.map((m) => m.id), groceryListId };
      });
      if (result.ok) await this.#reschedule();
      return result;
    }

    /** RPC: see HouseholdRpc.createDemo. */
    async createDemo(input: unknown): Promise<CreateDemoResult> {
      if (this.#gone) return { ok: false, error: 'deleted' };
      this.#requireAvailable();
      const parsed = DemoInput.safeParse(input);
      if (!parsed.success) return { ok: false, error: 'invalid' };
      const { timezone, expires_at, link } = parsed.data;
      const token = randomToken(32);
      const sessionId = await hashToken(token, this.#scoped.SESSION_KEY);
      // the household's own clock decides the demo's "today" (fixed in local development); sessions and expiry are real time
      const today = getProviders(this.#scoped, this.#db, { ...EMPTY, timezone }).clock.now();
      const now = Date.now();
      const demo: DemoInfo = { expires_at, link };
      const result = this.ctx.storage.transactionSync((): CreateDemoResult => {
        if (this.ctx.storage.sql.exec('SELECT 1 FROM household_settings').toArray().length > 0 || getMeta(this.ctx.storage, DEMO_META) !== null) {
          return { ok: false, error: 'already_set_up' };
        }
        for (const statement of demoHouseholdSql(timezone, now)) this.ctx.storage.sql.exec(statement).toArray();
        writeDemoContent(this.#syncDb, timezone, today);
        this.#syncDb
          .insert(sessions)
          .values({ id: sessionId, kind: 'phone', member_id: DEMO_MEMBER.id, device_name: 'Demo', user_agent: null, created_at: now, last_seen_at: now, expires_at })
          .run();
        setMeta(this.ctx.storage, CREATED_AT, String(now));
        setMeta(this.ctx.storage, DEMO_META, JSON.stringify(demo));
        return { ok: true, token, member_id: DEMO_MEMBER.id };
      });
      if (result.ok) {
        this.#demo = demo;
        await this.#reschedule();
      }
      return result;
    }

    /**
     * RPC: deletes the household, once. Its sign-in addresses are released in the directory, its objects in the shared bucket go
     * page by page, the lobby records the tombstone (so the household stays deleted after its object is evicted: see the
     * constructor), then the object's storage goes, which also cancels the alarm. Every request answers 410 afterwards. A failure
     * before the tombstone can be retried: call again. A failure after it is finished by the object's next start.
     */
    async destroy(): Promise<{ photosDeleted: number }> {
      if (this.#gone) return { photosDeleted: 0 };
      await this.#directory.releaseAll(this.#householdId);
      const photosDeleted = await deletePrefix(this.env.PHOTOS, householdPrefix(this.#householdId));
      await lobbyOf(this.env).tombstone(this.#householdId, Date.now());
      await this.ctx.storage.deleteAll();
      this.#gone = true;
      return { photosDeleted };
    }

    /** RPC: the session a token is in this household, or null (unknown, expired, or the household is not available). */
    async session(token: string): Promise<Session | null> {
      if (!this.#available()) return null;
      return sessionOf(this.#db, this.#scoped.SESSION_KEY, token);
    }

    async oauthGrant(input: GrantInput): Promise<IssuedTokens | null> {
      if (!this.#available() || !(await this.signInMember(input.member_id))) return null;
      return issueGrant(this.#db, input, await this.#clockNow());
    }

    async oauthRefresh(input: RefreshInput): Promise<IssuedTokens | null> {
      if (!this.#available() || this.#demo) return null;
      return refreshGrant(this.#db, input, await this.#clockNow());
    }

    async oauthRevoke(grantId: string): Promise<void> {
      if (!this.#available()) return;
      await revokeGrant(this.#db, grantId);
    }

    /** The household's own time, for what a person reads (token expiry uses real time). */
    async #clockNow(): Promise<number> {
      return getProviders(this.#scoped, this.#db, (await loadHousehold(this.#db)) ?? EMPTY).clock.now();
    }

    /** RPC: a session row for a phone (its member must be able to sign in) or a frame. The token is returned once; only its hash is stored. */
    async createSession(opts: NewSession): Promise<string | null> {
      // a deleted household refuses every sign-in (null), as it refuses every other request
      // a demo has the one session it was made with: no other way in
      if (this.#gone || this.#demo) return null;
      this.#requireAvailable();
      let deviceName = opts.device_name;
      if (opts.kind === 'phone') {
        const household = await loadHousehold(this.#db);
        const member = memberById(household ?? EMPTY, opts.member_id);
        if (!member || member.kid || !member.email) return null;
        deviceName ??= phoneDeviceName(member.name, opts.user_agent);
      } else if (opts.member_id !== null) {
        return null;
      }
      const { token } = await insertSession(this.#db, this.#scoped.SESSION_KEY, {
        kind: opts.kind,
        member_id: opts.member_id,
        device_name: deviceName ?? (opts.kind === 'frame' ? 'Frame' : 'Device'),
        user_agent: opts.user_agent,
      });
      return token;
    }

    /** RPC: the member an address signs in to in this household, or null. */
    async memberByEmail(email: string): Promise<SignInTarget | null> {
      if (!this.#available() || this.#demo) return null;
      return this.#placementOf(email);
    }

    /** RPC: the member with this id, if they may sign in (a link or the operator names one). */
    async signInMember(memberId: string): Promise<SignInTarget | null> {
      if (!this.#available() || this.#demo) return null;
      const household = await loadHousehold(this.#db);
      const member = memberById(household ?? EMPTY, memberId);
      return member && !member.kid && member.email ? { member_id: member.id, name: member.name } : null;
    }

    /** RPC: the members who may sign in (the local development buttons). */
    async signInMembers(): Promise<Member[]> {
      if (!this.#available() || this.#demo) return [];
      const household = await loadHousehold(this.#db);
      return household ? signInMembers(household) : [];
    }

    /**
     * RPC: an invitation accepted by a verified address. An existing member gets the address (it must have none yet); a
     * new one is created with the id the invitation reserved. Refused, with nothing written, when the member has gone or the
     * address is already in this household.
     */
    async acceptInvite(input: AcceptInput): Promise<AcceptResult> {
      this.#requireAvailable();
      if (this.#demo) return { ok: false, error: 'member_gone' };
      const db = this.#db;
      const taken = await db.select({ id: membersTable.id }).from(membersTable).where(eq(membersTable.email, input.email)).get();
      if (taken && taken.id !== input.member_id) return { ok: false, error: 'email_in_use' };
      const row = await db.select().from(membersTable).where(eq(membersTable.id, input.member_id)).get();
      if (input.new_member) {
        if (row) return { ok: false, error: 'member_gone' };
        // the plan's member cap, checked right before the insert (entitlements/guard.ts: no await between them)
        if (roomFull(await loadEntitlements(db, this.#defaults), 'members', await countMembers(db))) return { ok: false, error: 'plan_limit' };
        const all = await db.select({ position: membersTable.position }).from(membersTable).all();
        const color = MEMBER_COLOURS.find((c) => c === input.color) ?? MEMBER_COLOURS[all.length % MEMBER_COLOURS.length]!;
        await db.insert(membersTable).values({
          id: input.member_id,
          name: input.name ?? 'Member',
          color,
          email: input.email,
          kid: false,
          stars: false,
          calendar: null,
          calendar_owner: null,
          birthday: null,
          position: Math.max(-1, ...all.map((m) => m.position)) + 1,
          archived_at: null,
        });
      } else {
        if (!row || row.archived_at !== null || row.kid) return { ok: false, error: 'member_gone' };
        if (row.email && row.email !== input.email) return { ok: false, error: 'has_email' };
        if (!row.email) await db.update(membersTable).set({ email: input.email }).where(eq(membersTable.id, input.member_id));
      }
      await db.insert(householdLog).values({ at: Date.now(), by: input.member_id, action: 'member.invite', detail: { id: input.member_id, new: input.new_member } });
      await this.#reschedule();
      return { ok: true, member_id: input.member_id };
    }

    /**
     * RPC: the control plane's plan for this household (apps/cloud billing). The entitlements are validated and stored whole;
     * the change is logged. Nothing is deleted or hidden when a plan shrinks: only adding is refused.
     */
    async setEntitlements(input: unknown): Promise<SetEntitlementsResult> {
      this.#requireAvailable();
      const parsed = entitlementsSchema.safeParse(input);
      if (!parsed.success) return { ok: false, error: 'invalid' };
      const at = Date.now();
      if (await storeEntitlements(this.#db, parsed.data, at)) {
        await this.#db.insert(householdLog).values({ at, by: 'billing', action: 'plan.set', detail: { plan: parsed.data.plan, status: parsed.data.status } });
      }
      return { ok: true };
    }

    /** RPC: what the household uses now, on the object's clock (a fixed clock in local dev). */
    async usage(): Promise<Usage> {
      this.#requireAvailable();
      const household = await loadHousehold(this.#db);
      const now = getProviders(this.#scoped, this.#db, household ?? EMPTY).clock.now();
      return usageOf(this.#db, now, household?.timezone ?? EMPTY.timezone);
    }

    /** RPC: see HouseholdRpc.sendNotice. */
    async sendNotice(input: unknown): Promise<SendNoticeResult> {
      this.#requireAvailable();
      if (!notice) return { ok: false, error: 'no_category' };
      const parsed = NoticeInput.safeParse(input);
      if (!parsed.success) return { ok: false, error: 'invalid' };
      // a demo notifies nobody
      if (this.#demo) return { ok: false, error: 'not_a_recipient' };
      const ctx = { env: this.#scoped, db: this.#db, kv: new KvStore(this.ctx.storage.sql), inFlight: this.#noticeSends };
      return sendNotice(ctx, notice, (await loadHousehold(this.#db)) ?? EMPTY, parsed.data);
    }

    /** RPC: see HouseholdRpc.noticePreference. */
    async noticePreference(memberId: string): Promise<NoticePreferenceResult> {
      this.#requireAvailable();
      if (!notice) return { ok: false, error: 'no_category' };
      const household = (await loadHousehold(this.#db)) ?? EMPTY;
      if (this.#demo || !seesNotice(notice, household, memberId)) return { ok: false, error: 'not_a_recipient' };
      return { ok: true, channel: await loadNoticeChannel(this.#db, memberId) };
    }

    /** RPC, local only: loads a fixture's statements and images into this household (household/seed.ts). */
    async seed(input: unknown): Promise<SeedResult> {
      this.#requireAvailable();
      return seedHousehold(this.ctx.storage, this.#scoped, input);
    }

    /**
     * RPC: loads a household file (household/file.ts) in one transaction. Refused when the household is set up, unless
     * `overwrite` is given: an import is an upsert, and it would clobber settings made in the app.
     */
    async importFile(input: ImportInput): Promise<ImportResult> {
      this.#requireAvailable();
      if (this.#demo) return { ok: false, error: 'already_set_up' };
      let file: HouseholdFile;
      try {
        file = checkHouseholdFile(input.file as HouseholdFile);
      } catch (err) {
        return { ok: false, error: 'invalid', message: err instanceof Error ? err.message : 'invalid household file' };
      }
      if (!input.overwrite && this.ctx.storage.sql.exec('SELECT 1 FROM household_settings WHERE id = 1').toArray().length > 0) {
        return { ok: false, error: 'already_set_up' };
      }
      const statements = householdSql(file, { at: Date.now(), by: input.by, log: true });
      this.ctx.storage.transactionSync(() => {
        for (const statement of statements) this.ctx.storage.sql.exec(statement).toArray();
      });
      await this.#reschedule();
      return { ok: true, members: file.members.length };
    }

    /** RPC: runs a job now, as the alarm would. Local tests use this; ENV=local schedules nothing. */
    async runJob(name: JobName): Promise<JobReport> {
      this.#requireAvailable();
      // a demo syncs, backs up, fetches and notifies nothing
      if (this.#demo) return { job: name, skipped: 'demo', parts: [] };
      const report = await this.#execute(name);
      await this.#reschedule();
      return report;
    }

    /**
     * The alarm: the 5-minute sync while an adult has a Google connection, the nightly run when it is due, and the ICS feeds
     * when one is due. They run side by side and each is isolated, so one failing does not stop the others. The next alarm
     * is always set, last.
     */
    override async alarm(): Promise<void> {
      try {
        if (!this.#available()) return;
        if (this.#demo) {
          // the one thing a demo's alarm does: throw it away once it has expired
          if (Date.now() >= this.#demo.expires_at) await this.destroy();
          return;
        }
        const state = await this.#alarmState();
        if (!state) return;
        const now = Date.now();
        const due: JobName[] = [];
        if (state.googleConnected) due.push('sync');
        if (nightlyDue(state, now)) due.push('nightly');
        if (icsDue(state, now)) due.push('ics');
        const results = await Promise.allSettled(due.map((job) => this.#execute(job)));
        results.forEach((r, i) => {
          if (r.status === 'rejected') console.error(`[alarm] ${due[i]} failed: ${errorName(r.reason)}`);
        });
      } catch (err) {
        console.error(`[alarm] failed: ${errorName(err)}`);
      } finally {
        await this.#reschedule();
      }
    }

    async #execute(name: JobName): Promise<JobReport> {
      const plan = await loadEntitlements(this.#db, this.#defaults);
      const ctx = { db: this.#db, env: this.#scoped, kv: new KvStore(this.ctx.storage.sql), now: () => Date.now(), plan };
      let report: JobReport;
      if (name === 'sync') report = await runSync(ctx);
      else if (name === 'ics') report = await runFeeds(ctx);
      else report = await runNightly(ctx);
      // a nightly run that had failing parts still happened: the next one is tomorrow's
      if (name === 'nightly' && !report.skipped) setMeta(this.ctx.storage, LAST_NIGHTLY, String(Date.now()));
      return report;
    }

    /** Sets the next alarm from the household's state, or clears it when the household is not set up. Never throws. */
    async #reschedule(): Promise<void> {
      if (!this.#available() || (this.env.ENV === 'local' && !this.#demo)) return;
      try {
        if (this.#demo) {
          // at expiry; after it (a failed destroy), again in a few minutes
          await this.ctx.storage.setAlarm(this.#demo.expires_at > Date.now() ? this.#demo.expires_at : Date.now() + FIVE_MINUTES);
          return;
        }
        const state = await this.#alarmState();
        if (state) await this.ctx.storage.setAlarm(nextAlarm(state, Date.now()));
        else await this.ctx.storage.deleteAlarm();
      } catch (err) {
        console.error(`[alarm] could not schedule: ${errorName(err)}`);
      }
    }

    async #alarmState(): Promise<AlarmState | null> {
      const household = await loadHousehold(this.#db);
      if (!household) return null;
      const last = getMeta(this.ctx.storage, LAST_NIGHTLY);
      return {
        timezone: household.timezone,
        googleConnected: await anyAdultConnected(household, this.#scoped.CACHE),
        lastNightly: last === null ? null : Number(last),
        icsNextAt: await nextFeedSync(this.#db),
      };
    }

    /** The sign-in member an address names in this household (adults who can sign in only). */
    async #placementOf(email: string): Promise<SignInTarget | null> {
      const household = await loadHousehold(this.#db);
      const member = household ? memberByEmail(household, email) : undefined;
      return member && !member.kid && member.email ? { member_id: member.id, name: member.name } : null;
    }

    #available(): boolean {
      return !this.#failed && !this.#gone;
    }

    #requireAvailable(): void {
      if (!this.#available()) throw new Error('household_unavailable');
    }
  };
}
