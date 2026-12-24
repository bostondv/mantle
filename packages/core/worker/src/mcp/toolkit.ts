// What the tools share: how one is registered and answered, names to ids, and times in the household zone.
import type { McpServer } from '@modelcontextprotocol/server';
import type { CalendarEventView, HouseholdConfig, ListsResponse, Recipe, RecipesResponse, TaskListInfo } from '@fd/shared';
import { z } from 'zod';
import type { AppEnv } from '../env.ts';
import { addDays, dayOf, isDay, toIsoWithOffset, zonedToInstant } from '../lib/time.ts';
import { RouteRefused, type Api } from './internal.ts';

const MAX_CHOICES = 20;

export interface Choice {
  id: string;
  name: string;
}

/** A tool's own refusal: the assistant gets the reason and, for a name, what it can pick from. */
class ToolRefused extends Error {
  constructor(readonly body: Record<string, unknown>) {
    super('tool_refused');
  }
}

export const refuse = (error: string, message: string, choices?: Choice[]) =>
  new ToolRefused({ error, message, ...(choices ? { choices: choices.slice(0, MAX_CHOICES) } : {}) });

/** An id, else a name (exact, then part of it), ignoring case. More than one match returns the choices. */
export function pick<T extends Choice>(kind: string, query: string, all: T[]): T {
  const byId = all.find((x) => x.id === query);
  if (byId) return byId;
  const q = query.trim().toLowerCase();
  const exact = all.filter((x) => x.name.toLowerCase() === q);
  const hits = exact.length ? exact : q ? all.filter((x) => x.name.toLowerCase().includes(q)) : [];
  if (hits.length === 1) return hits[0]!;
  const choices = (hits.length ? hits : all).map(({ id, name }) => ({ id, name }));
  if (hits.length) throw refuse(`ambiguous_${kind}`, `More than one ${kind} matches. Use one of these ids.`, choices);
  throw refuse(`unknown_${kind}`, `No ${kind} matches.`, choices);
}

export const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);

/** The first `max` rows, saying so when there were more. */
export function capped<T>(key: string, rows: T[], max: number): Record<string, unknown> {
  return { [key]: rows.slice(0, max), ...(rows.length > max ? { truncated: true, total: rows.length } : {}) };
}

type Annotations = { readOnlyHint: boolean; idempotentHint: boolean; destructiveHint?: boolean; openWorldHint: boolean };

export const READ = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;
/** adds something new each time it is called */
export const ADD = { readOnlyHint: false, idempotentHint: false, destructiveHint: false, openWorldHint: false } as const;
/** changes something to a stated value: calling it again changes nothing */
export const SET = { readOnlyHint: false, idempotentHint: true, destructiveHint: true, openWorldHint: false } as const;

export const dayInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
export const nameInput = z.string().min(1).max(200);

export type Toolkit = ReturnType<typeof toolkit>;

export function toolkit(server: McpServer, vars: AppEnv['Variables'], api: Api) {
  const household: HouseholdConfig = vars.household;
  const { clock } = vars.providers;
  const timezone = clock.timezone;
  const today = () => dayOf(clock.now(), timezone);

  const answer = (body: Record<string, unknown>, isError?: true) => ({
    content: [{ type: 'text' as const, text: JSON.stringify({ timezone, ...body }) }],
    ...(isError ? { isError } : {}),
  });

  function tool<S extends z.ZodObject>(
    name: string,
    config: { description: string; input: S; annotations: Annotations },
    run: (args: z.infer<S>) => Promise<Record<string, unknown>> | Record<string, unknown>,
  ) {
    server.registerTool(name, { description: config.description, inputSchema: config.input as z.ZodObject, annotations: config.annotations }, async (args) => {
      try {
        return answer(await run(args as z.infer<S>));
      } catch (err) {
        if (err instanceof ToolRefused) return answer(err.body, true);
        if (err instanceof RouteRefused) return answer(err.body, true);
        // never the message: it may hold what someone wrote
        console.error('[mcp] tool failed', name, err instanceof Error ? err.name : 'unknown');
        return answer({ error: 'internal_error' }, true);
      }
    });
  }

  const members: Choice[] = household.members.map((m) => ({ id: m.id, name: m.name }));
  const memberName = (id: string | null | undefined) => (id ? (members.find((m) => m.id === id)?.name ?? id) : null);
  const member = (query: string) => pick('member', query, members);

  async function list(query: string): Promise<TaskListInfo> {
    const { lists } = await api<ListsResponse>('GET', '/api/lists');
    const found = pick('list', query, lists.map((l) => ({ id: l.id, name: l.title })));
    return lists.find((l) => l.id === found.id)!;
  }

  async function recipe(query: string, servings?: number): Promise<Recipe> {
    const get = (id: string) => api<Recipe>('GET', `/api/recipes/${encodeURIComponent(id)}${servings ? `?servings=${servings}` : ''}`);
    if (/^[\w-]{1,60}$/.test(query)) {
      try {
        return await get(query);
      } catch (err) {
        if (!(err instanceof RouteRefused) || err.status !== 404) throw err;
      }
    }
    const { recipes } = await api<RecipesResponse>('GET', `/api/recipes?limit=500&q=${encodeURIComponent(query.slice(0, 100))}`);
    const byTitle = recipes.filter((r) => r.title.toLowerCase().includes(query.trim().toLowerCase()));
    return get(pick('recipe', query, byTitle.map((r) => ({ id: r.id, name: r.title }))).id);
  }

  /**
   * What an assistant typed for a time: a date (all day), 'YYYY-MM-DDTHH:MM' on the household's clock, or ISO 8601 with
   * an offset (left for the route to check).
   */
  function when(value: string): string {
    if (isDay(value)) return value;
    const local = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2})?$/.exec(value);
    if (!local) return value;
    return toIsoWithOffset(zonedToInstant(local[1]!, Number(local[2]), Number(local[3]), timezone), timezone);
  }

  /** An event's fields for an assistant: household-zone times; an all-day end is the last day, not the day after. */
  function event(e: CalendarEventView) {
    const local = (s: string) => (e.all_day || Number.isNaN(Date.parse(s)) ? s : toIsoWithOffset(Date.parse(s), timezone));
    return {
      id: e.id,
      title: e.title,
      start: local(e.start),
      end: e.all_day ? addDays(e.end, -1) : local(e.end),
      all_day: e.all_day || undefined,
      members: e.members.length ? e.members.map((m) => m.name) : undefined,
      location: e.location || undefined,
      notes: e.notes ? clip(e.notes, 500) : undefined,
      repeats: e.rrule || undefined,
      series_id: e.series_id || undefined,
      read_only: e.read_only || e.kind !== undefined || undefined,
      kind: e.kind,
      source: e.source_name ?? e.source,
    };
  }

  return { api, tool, household, timezone, today, member, members, memberName, list, recipe, when, event };
}
