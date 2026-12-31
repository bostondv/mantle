// The tools a read_write token gets: add and change, never delete or clear.
import { PLAN_SLOTS } from '../meals/settings.ts';
import type {
  BulkAddItemsResponse,
  CalendarEventView,
  ChoreResponse,
  ChoresResponse,
  Draft,
  GroceryAddResponse,
  GroceryPreviewResponse,
  ListResponse,
  MealEntry,
  NoteResponse,
  PatchItemResponse,
  Recipe,
} from '@fd/shared';
import { z } from 'zod';
import { addDays, isDay, toIsoWithOffset } from '../lib/time.ts';
import { ADD, dayInput, nameInput, pick, refuse, SET, type Toolkit } from './toolkit.ts';

const HOUR = 3_600_000;
const TIME_HELP = "A date (YYYY-MM-DD) makes an all-day event; a timed one is YYYY-MM-DDTHH:MM on the household's clock.";

export function registerWriteTools({ api, tool, timezone, today, member, members, memberName, list, recipe, when, event }: Toolkit) {
  const memberIds = (names: string[]) => names.map((n) => member(n).id);
  const timeInput = z.string().min(1).max(40);
  const eventText = {
    location: z.string().max(200).optional(),
    notes: z.string().max(2000).optional(),
    repeat: z.string().max(300).optional().describe('RRULE with FREQ=DAILY, WEEKLY, MONTHLY or YEARLY'),
  };

  /** start and end as the calendar takes them: an all-day end given as the last day becomes the day after it. */
  function times(start: string, end: string | undefined) {
    const from = when(start);
    const all_day = isDay(from);
    if (all_day) {
      const last = end ?? from;
      if (!isDay(last)) throw refuse('invalid_times', 'An all-day event starts and ends on dates.');
      return { start: from, end: addDays(last, 1), all_day };
    }
    const at = Date.parse(from);
    if (end === undefined && Number.isNaN(at)) throw refuse('invalid_times', TIME_HELP);
    return { start: from, end: end === undefined ? toIsoWithOffset(at + HOUR, timezone) : when(end), all_day };
  }

  // a field left out stays as it is; no empty lists or strings, so nothing can be cleared
  const line = (max: number) => z.string().trim().min(1).max(max);
  const recipeFields = {
    ingredients: z.array(line(400)).min(1).max(150).optional().describe('One line each, amount first: "2 cups flour"'),
    steps: z.array(line(2000)).min(1).max(80).optional(),
    servings: z.number().int().min(1).max(100).optional(),
    prep_minutes: z.number().int().min(0).max(100000).optional(),
    cook_minutes: z.number().int().min(0).max(100000).optional(),
    tags: z.array(line(40)).min(1).max(20).optional(),
    notes: line(5000).optional(),
    source_url: z.url({ protocol: /^https?$/ }).max(2000).optional(),
    emoji: line(16).optional(),
    favourite: z.boolean().optional(),
  };

  function recipeBody({ ingredients, source_url, ...rest }: z.infer<z.ZodObject<typeof recipeFields>> & { title?: string }) {
    return {
      ...rest,
      ingredients: ingredients?.map((raw) => ({ raw })),
      source_url,
      source_site: source_url ? new URL(source_url).hostname.replace(/^www\./, '') : undefined,
    };
  }

  tool(
    'create_recipe',
    {
      description: 'Save a new recipe to the household library. Search first so it is not saved twice. Give source_url when it came from a web page.',
      input: z.object({ title: line(200), ...recipeFields, ingredients: recipeFields.ingredients.unwrap(), steps: recipeFields.steps.unwrap() }),
      annotations: ADD,
    },
    async (args) => {
      const made = await api<Recipe>('POST', '/api/recipes', recipeBody(args));
      return { recipe: { id: made.id, title: made.title } };
    },
  );

  tool(
    'import_recipe',
    {
      description:
        'Save the recipe on a web page or social post to the library, with its photo. Prefer this to create_recipe when there is a link. Search first so it is not saved twice. Check the result with get_recipe.',
      input: z.object({ url: z.url({ protocol: /^https?$/ }).max(2000) }),
      annotations: { ...ADD, openWorldHint: true },
    },
    async ({ url }) => {
      const draft = await api<Draft>('POST', '/api/import/url', { url });
      const saved = await api<Recipe>('POST', `/api/drafts/${encodeURIComponent(draft.id)}/save`);
      // amounts the import had to guess or could not find, for the assistant to check
      const { guessed, missing, unparsed } = draft.counts;
      return { recipe: { id: saved.id, title: saved.title }, to_check: { guessed, missing, unparsed } };
    },
  );

  tool(
    'update_recipe',
    {
      description: 'Change a recipe (title or id); only the fields given change. ingredients, steps and tags each replace the whole list, so read it with get_recipe first.',
      input: z.object({ recipe: nameInput, title: line(200).optional(), ...recipeFields }),
      annotations: SET,
    },
    async ({ recipe: query, ...fields }) => {
      if (Object.values(fields).every((v) => v === undefined)) throw refuse('nothing_to_change', 'Give a field to change.');
      const found = await recipe(query);
      const saved = await api<Recipe>('PATCH', `/api/recipes/${encodeURIComponent(found.id)}`, recipeBody(fields));
      return { recipe: { id: saved.id, title: saved.title } };
    },
  );

  tool(
    'create_chore',
    {
      description: 'Add a chore or routine. Give members who do it, or up_for_grabs for anyone. Without repeat it happens once, on start_date (default today).',
      input: z.object({
        title: line(120),
        type: z.enum(['chore', 'routine']).optional(),
        members: z.array(nameInput).max(16).optional(),
        up_for_grabs: z.boolean().optional(),
        repeat: eventText.repeat,
        start_date: dayInput.optional(),
        time: z.string().regex(/^\d{2}:\d{2}$/, 'expected HH:MM').optional(),
        daypart: z.enum(['morning', 'afternoon', 'evening']).optional(),
        stars: z.number().int().min(0).max(100).optional(),
        emoji: line(16).optional(),
        notes: line(2000).optional(),
      }),
      annotations: ADD,
    },
    async ({ members: who, repeat, type, ...rest }) => {
      const { chore } = await api<ChoreResponse>('POST', '/api/chores', {
        ...rest,
        type: type ?? 'chore',
        profile_ids: who ? memberIds(who) : undefined,
        rrule: repeat,
      });
      return { chore: { id: chore.id, title: chore.title } };
    },
  );

  tool(
    'create_event',
    {
      description: `Add a calendar event. ${TIME_HELP} end defaults to one hour later, or the same day; an all-day end is the last day. No members means the whole family.`,
      input: z.object({ title: nameInput, start: timeInput, end: timeInput.optional(), members: z.array(nameInput).max(10).optional(), ...eventText }),
      annotations: ADD,
    },
    async ({ title, start, end, members: who, repeat, location, notes }) => {
      const created = await api<CalendarEventView>('POST', '/api/calendar/events', {
        title,
        ...times(start, end),
        member_ids: memberIds(who ?? []),
        location,
        notes,
        rrule: repeat,
      });
      return { event: event(created) };
    },
  );

  tool(
    'update_event',
    {
      description: `Change an event (id from list_events); only the fields given change. To move it give both start and end. ${TIME_HELP} For a repeating event, scope says which ones (default all); this and following need the occurrence's date.`,
      input: z.object({
        event_id: z.string().min(1).max(400),
        title: nameInput.optional(),
        start: timeInput.optional(),
        end: timeInput.optional(),
        members: z.array(nameInput).max(10).optional(),
        ...eventText,
        scope: z.enum(['this', 'following', 'all']).optional(),
        date: dayInput.optional(),
      }),
      annotations: SET,
    },
    async ({ event_id, title, start, end, members: who, repeat, location, notes, scope, date }) => {
      if ((start === undefined) !== (end === undefined)) throw refuse('invalid_times', 'Give both start and end to move an event.');
      const query = new URLSearchParams({ scope: scope ?? 'all', ...(date ? { date } : {}) });
      const updated = await api<CalendarEventView>('PATCH', `/api/calendar/events/${encodeURIComponent(event_id)}?${query}`, {
        title,
        ...(start === undefined ? {} : times(start, end)),
        member_ids: who ? memberIds(who) : undefined,
        location,
        notes,
        rrule: repeat,
      });
      return { event: event(updated) };
    },
  );

  tool(
    'add_list_items',
    { description: 'Add items to a list (name or id).', input: z.object({ list: nameInput, items: z.array(nameInput).min(1).max(100) }), annotations: ADD },
    async (args) => {
      const target = await list(args.list);
      const res = await api<BulkAddItemsResponse>('POST', `/api/lists/${encodeURIComponent(target.id)}/items/bulk`, { titles: args.items });
      return { list: target.title, added: res.items.map((i) => ({ id: i.id, title: i.title })) };
    },
  );

  tool(
    'update_list_item',
    {
      description: 'Check, uncheck or rename an item on a list. The list and item are names or ids.',
      input: z.object({ list: nameInput, item: nameInput, checked: z.boolean().optional(), title: nameInput.optional() }),
      annotations: SET,
    },
    async (args) => {
      if (args.checked === undefined && args.title === undefined) throw refuse('nothing_to_change', 'Give checked or title.');
      const target = await list(args.list);
      const path = `/api/lists/${encodeURIComponent(target.id)}`;
      const { items } = await api<ListResponse>('GET', path);
      const rows = items.map((i) => ({ id: i.id, name: i.title, completed: i.completed }));
      // "check milk" means the milk that is not yet checked, when an old ticked one is there too
      const wanted = rows.filter((r) => r.id === args.item || args.checked === undefined || r.completed !== args.checked);
      const q = args.item.trim().toLowerCase();
      const found = pick('item', args.item, wanted.some((r) => r.id === args.item || r.name.toLowerCase().includes(q)) ? wanted : rows);
      const saved = await api<PatchItemResponse>('PATCH', `${path}/items/${encodeURIComponent(found.id)}`, { completed: args.checked, title: args.title });
      return { list: target.title, item: { id: saved.id, title: saved.title, checked: saved.completed } };
    },
  );

  tool(
    'complete_chore',
    {
      description: 'Tick a chore off for a day (default today), or set undo to take the tick back. chore is a name or id; give member when several people have it.',
      input: z.object({ chore: nameInput, date: dayInput.optional(), member: nameInput.optional(), undo: z.boolean().optional() }),
      annotations: SET,
    },
    async (args) => {
      const who = args.member ? member(args.member).id : null;
      const res = await api<ChoresResponse>('GET', `/api/chores?date=${args.date ?? today()}`);
      const mine = res.occurrences.filter((o) => !who || o.up_for_grabs || o.profile_id === who);
      const chores = new Map(mine.map((o) => [o.chore_id, { id: o.chore_id, name: o.title }]));
      const chore = pick('chore', args.chore, [...chores.values()]);
      const rows = mine.filter((o) => o.chore_id === chore.id);
      const holders = [...new Set(rows.filter((o) => !o.up_for_grabs).map((o) => o.profile_id!))];
      if (holders.length > 1) {
        throw refuse('ambiguous_member', 'Several people have this chore. Say whose.', members.filter((m) => holders.includes(m.id)));
      }
      const undo = args.undo ?? false;
      // the copy in the other state, oldest first (a late one before today's); none: the same call again changes nothing
      const open = rows.filter((o) => o.done === undo).sort((a, b) => a.date.localeCompare(b.date));
      const target = open[0] ?? rows[0]!;
      await api(undo ? 'DELETE' : 'POST', `/api/chores/${encodeURIComponent(chore.id)}/complete`, {
        date: target.date,
        profile_id: target.up_for_grabs ? null : target.profile_id,
        completed_by: target.up_for_grabs ? who : null,
      });
      return { chore: chore.name, date: target.date, member: memberName(target.up_for_grabs ? who : target.profile_id) ?? undefined, done: !undo };
    },
  );

  tool(
    'set_meal',
    {
      description: "Plan a day's breakfast, lunch, dinner or other (tied to no meal, e.g. baking): a recipe (title or id) or free text. Replaces the first dish in that slot; other dishes stay.",
      input: z.object({
        date: dayInput,
        meal: z.enum(PLAN_SLOTS),
        recipe: nameInput.optional(),
        text: nameInput.optional(),
        servings: z.number().int().min(1).max(100).optional(),
      }),
      annotations: SET,
    },
    async (args) => {
      if ((args.recipe === undefined) === (args.text === undefined)) throw refuse('invalid_request', 'Give either recipe or text.');
      const recipe_id = args.recipe === undefined ? undefined : (await recipe(args.recipe)).id;
      const entry = await api<MealEntry>('PUT', `/api/meals/${args.date}/${args.meal}`, { recipe_id, free_text: args.text, servings: args.servings });
      return { date: entry.date, meal: entry.meal, title: entry.title, servings: entry.servings ?? undefined };
    },
  );

  /** Adds what a preview ticks: pantry staples and items already on the list stay off. */
  async function addToGroceries(source: { recipe_id: string; servings?: number } | { week: string }) {
    const preview = await api<GroceryPreviewResponse>('POST', '/api/groceries/preview', source);
    const lines = preview.lines.filter((l) => l.checked).map((l) => ({ title: l.title, for: l.for }));
    const res = lines.length ? await api<GroceryAddResponse>('POST', '/api/groceries/add', { lines }) : { added: 0, skipped: 0 };
    return {
      meals: preview.meals,
      added: res.added,
      items: lines.map((l) => l.title),
      left_out: preview.lines.filter((l) => !l.checked).map((l) => ({ title: l.title, why: l.on_list ? 'on_list' : 'pantry' })),
    };
  }

  tool(
    'add_recipe_to_groceries',
    {
      description: "Put a recipe's ingredients on the grocery list. Pantry staples and items already on the list are left out.",
      input: z.object({ recipe: nameInput, servings: z.number().int().min(1).max(100).optional() }),
      annotations: { ...SET, destructiveHint: false },
    },
    async (args) => {
      const found = await recipe(args.recipe);
      const { meals: _, ...res } = await addToGroceries({ recipe_id: found.id, servings: args.servings });
      return { recipe: found.title, ...res };
    },
  );

  tool(
    'add_week_to_groceries',
    {
      description:
        'Put the ingredients of every planned recipe in a week (Monday to Sunday) on the grocery list, merged. date is any day of that week (default today). Meals typed as free text have no ingredients.',
      input: z.object({ date: dayInput.optional() }),
      annotations: { ...SET, destructiveHint: false },
    },
    async (args) => {
      const { meals, ...res } = await addToGroceries({ week: args.date ?? today() });
      return { recipes: meals.map((m) => ({ date: m.date, meal: m.meal, title: m.title })), ...res };
    },
  );

  tool(
    'add_note',
    {
      description: 'Add a household note that everyone can see.',
      input: z.object({ title: z.string().max(200).optional(), body: z.string().max(20_000).optional(), pinned: z.boolean().optional() }),
      annotations: ADD,
    },
    async (args) => {
      if (!args.title?.trim() && !args.body?.trim()) throw refuse('invalid_request', 'Give a title or a body.');
      const { note } = await api<NoteResponse>('POST', '/api/notes', args);
      return { note: { id: note.id, title: note.title } };
    },
  );
}
