import type {
  CalendarEventsResponse,
  ChoresResponse,
  ListResponse,
  ListsResponse,
  MealsResponse,
  NotesResponse,
  RecipesResponse,
  TodayResponse,
} from '@fd/shared';
import { z } from 'zod';
import { addDays, toIsoWithOffset } from '../lib/time.ts';
import { capped, clip, dayInput, nameInput, READ, type Toolkit } from './toolkit.ts';

const MAX_EVENTS = 100;
const MAX_ITEMS = 200;
const MAX_CHORES = 100;
const MAX_MEALS = 200;
const MAX_NOTES = 50;

export function registerReadTools({ api, tool, household, timezone, today, member, members, memberName, list, recipe, event }: Toolkit) {
  tool(
    'get_today',
    { description: "Today at a glance: date, events, tomorrow, tonight's dinner, weather, chore progress, due to-dos and birthdays.", input: z.object({}), annotations: READ },
    async () => {
      const t = await api<TodayResponse>('GET', '/api/today');
      return {
        date: t.date,
        // the web app's Now card features one event and leaves it out of `events`; list_events has the whole day
        events: t.events.slice(0, 30).map(event),
        tomorrow: t.tomorrow.slice(0, 30).map(event),
        now: { title: t.now.title, subtitle: t.now.subtitle ?? undefined },
        tonight: t.tonight.entry ? { day: t.tonight.day, meal: t.tonight.entry.title, recipe_id: t.tonight.entry.recipe_id ?? undefined } : null,
        weather: t.weather ? { temp_c: t.weather.current.temp_c, headline: t.weather.headline } : null,
        chores: t.chores.members.map((m) => ({ member: m.name, done: m.done, total: m.total })),
        todos: t.todos.slice(0, 30).map((i) => ({ id: i.id, title: i.title, list: i.list_title, due: i.due })),
        birthdays: t.birthdays.map((b) => ({ name: b.name, date: b.date, age: b.age })),
        prep_soon: t.heads_up.map((h) => ({ recipe: h.recipe_title, text: h.text, start_at: toIsoWithOffset(h.start_at, timezone) })),
      };
    },
  );

  tool(
    'list_events',
    {
      description: 'Calendar events from one day to another, inclusive (default: the next 7 days). Optionally for one member (name or id), including whole-family events.',
      input: z.object({ from: dayInput.optional(), to: dayInput.optional(), member: nameInput.optional() }),
      annotations: READ,
    },
    async (args) => {
      const from = args.from ?? today();
      const to = args.to ?? addDays(from, 6);
      const who = args.member ? member(args.member).id : null;
      const res = await api<CalendarEventsResponse>('GET', `/api/calendar/events?from=${from}&to=${to}`);
      const events = res.events.filter((e) => !who || !e.member_ids.length || e.member_ids.includes(who)).map(event);
      return { from, to, ...capped('events', events, MAX_EVENTS), ...(res.warnings.length ? { warnings: res.warnings.map((w) => w.message) } : {}) };
    },
  );

  tool('list_lists', { description: 'The shopping and to-do lists, with how many items are open on each.', input: z.object({}), annotations: READ }, async () => {
    const { lists } = await api<ListsResponse>('GET', '/api/lists');
    return { lists: lists.map((l) => ({ id: l.id, title: l.title, kind: l.kind, open: l.open_count })) };
  });

  tool(
    'get_list',
    {
      description: 'The items on one list (name or id). Ticked items are left out unless include_completed.',
      input: z.object({ list: nameInput, include_completed: z.boolean().optional() }),
      annotations: READ,
    },
    async (args) => {
      const { id } = await list(args.list);
      const res = await api<ListResponse>('GET', `/api/lists/${encodeURIComponent(id)}`);
      const items = res.items
        .filter((i) => args.include_completed || !i.completed)
        .map((i) => ({
          id: i.id,
          title: i.title,
          completed: i.completed || undefined,
          due: i.due || undefined,
          notes: i.notes ? clip(i.notes, 200) : undefined,
          subtask_of: i.parent_id || undefined,
        }));
      return { list: { id, title: res.list.title, kind: res.list.kind }, ...capped('items', items, MAX_ITEMS) };
    },
  );

  tool(
    'list_chores',
    {
      description: 'Chores and routines for one day (default today), with who has each and whether it is done. Optionally for one member.',
      input: z.object({ date: dayInput.optional(), member: nameInput.optional() }),
      annotations: READ,
    },
    async (args) => {
      const who = args.member ? member(args.member).id : null;
      const res = await api<ChoresResponse>('GET', `/api/chores?date=${args.date ?? today()}`);
      const chores = res.occurrences
        .filter((o) => !who || o.profile_id === who || (o.up_for_grabs && !o.done))
        .map((o) => ({
          chore_id: o.chore_id,
          title: o.title,
          type: o.type,
          member: memberName(o.profile_id) ?? undefined,
          up_for_grabs: o.up_for_grabs || undefined,
          date: o.date,
          time: o.time ?? undefined,
          done: o.done,
          stars: o.stars || undefined,
          days_late: o.late_days || undefined,
          notes: o.notes ? clip(o.notes, 200) : undefined,
        }));
      return { date: res.date, ...capped('chores', chores, MAX_CHORES) };
    },
  );

  tool(
    'get_meal_plan',
    {
      description: 'Planned meals from one day to another, inclusive (default: the next 7 days; at most 62).',
      input: z.object({ from: dayInput.optional(), to: dayInput.optional() }),
      annotations: READ,
    },
    async (args) => {
      const from = args.from ?? today();
      const res = await api<MealsResponse>('GET', `/api/meals?from=${from}&to=${args.to ?? addDays(from, 6)}`);
      const meals = res.entries.map((e) => ({
        date: e.date,
        meal: e.meal,
        title: e.title,
        recipe_id: e.recipe_id ?? undefined,
        servings: e.servings ?? undefined,
        note: e.note ?? undefined,
        cooked: e.cooked_at ? true : undefined,
      }));
      return { from: res.from, to: res.to, ...capped('meals', meals, MAX_MEALS) };
    },
  );

  tool(
    'search_recipes',
    {
      description: 'Find recipes by title, tag, site or ingredient (empty query: the newest ones).',
      input: z.object({ query: z.string().max(100).optional(), limit: z.number().int().min(1).max(50).optional() }),
      annotations: READ,
    },
    async (args) => {
      const q = args.query ? `&q=${encodeURIComponent(args.query)}` : '';
      const res = await api<RecipesResponse>('GET', `/api/recipes?limit=${args.limit ?? 20}${q}`);
      return {
        total: res.total,
        recipes: res.recipes.map((r) => ({
          id: r.id,
          title: r.title,
          tags: r.tags.length ? r.tags : undefined,
          minutes: r.total_minutes ?? undefined,
          favourite: r.favourite || undefined,
          last_cooked: r.last_cooked ?? undefined,
        })),
      };
    },
  );

  tool(
    'get_recipe',
    {
      description: "One recipe (title or id) with ingredients and steps, optionally scaled to a number of servings.",
      input: z.object({ recipe: nameInput, servings: z.number().int().min(1).max(100).optional() }),
      annotations: READ,
    },
    async (args) => {
      const r = await recipe(args.recipe, args.servings);
      const scaled = r.scale !== 1;
      return {
        id: r.id,
        title: r.title,
        servings: scaled ? args.servings : (r.servings ?? undefined),
        minutes: r.total_minutes ?? undefined,
        tags: r.tags,
        source_url: r.source_url ?? undefined,
        notes: r.notes ? clip(r.notes, 1000) : undefined,
        // scaled: the written line has the old amounts, so it is put together from the parts
        ingredients: r.ingredients.slice(0, 100).map((i) => (!scaled || i.unparsed ? i.raw : [i.qty_text, i.item, i.note].filter(Boolean).join(' '))),
        steps: r.steps.slice(0, 100).map((s) => clip(s.text, 1000)),
      };
    },
  );

  tool(
    'list_notes',
    { description: 'The household notes, pinned first. Optionally only those containing some text.', input: z.object({ query: z.string().max(100).optional() }), annotations: READ },
    async (args) => {
      const q = args.query?.toLowerCase();
      const { notes } = await api<NotesResponse>('GET', '/api/notes');
      const rows = notes
        .filter((n) => !q || `${n.title}\n${n.body}`.toLowerCase().includes(q))
        .map((n) => ({ id: n.id, title: n.title, body: clip(n.body, 1000), pinned: n.pinned || undefined, updated_at: toIsoWithOffset(n.updated_at, timezone) }));
      return capped('notes', rows, MAX_NOTES);
    },
  );

  tool('list_members', { description: 'The people in the household, with the ids and names other tools accept.', input: z.object({}), annotations: READ }, () => ({
    today: today(),
    members: members.map((m) => ({ ...m, kid: household.members.find((x) => x.id === m.id)?.kid || undefined })),
  }));
}
