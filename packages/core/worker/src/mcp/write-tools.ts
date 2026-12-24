// The tools a read_write token gets: add and change, never delete or clear.
import type {
  BulkAddItemsResponse,
  CalendarEventView,
  ChoresResponse,
  GroceryAddResponse,
  GroceryPreviewResponse,
  ListResponse,
  MealEntry,
  NoteResponse,
  PatchItemResponse,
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
      description: "Plan a day's breakfast, lunch or dinner: a recipe (title or id) or free text. Replaces the first dish in that slot; other dishes stay.",
      input: z.object({
        date: dayInput,
        meal: z.enum(['breakfast', 'lunch', 'dinner']),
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

  tool(
    'add_recipe_to_groceries',
    {
      description: "Put a recipe's ingredients on the grocery list. Pantry staples and items already on the list are left out.",
      input: z.object({ recipe: nameInput, servings: z.number().int().min(1).max(100).optional() }),
      annotations: { ...SET, destructiveHint: false },
    },
    async (args) => {
      const found = await recipe(args.recipe);
      const preview = await api<GroceryPreviewResponse>('POST', '/api/groceries/preview', { recipe_id: found.id, servings: args.servings });
      const lines = preview.lines.filter((l) => l.checked).map((l) => ({ title: l.title, for: l.for }));
      const res = lines.length ? await api<GroceryAddResponse>('POST', '/api/groceries/add', { lines }) : { added: 0, skipped: 0 };
      return {
        recipe: found.title,
        added: res.added,
        items: lines.map((l) => l.title),
        left_out: preview.lines.filter((l) => !l.checked).map((l) => ({ title: l.title, why: l.on_list ? 'on_list' : 'pantry' })),
      };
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
