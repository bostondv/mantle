/**
 * Data-shape fixtures for the quality audit (docs/quality/findings.md): big data, long names, empty data, another time zone.
 * Talks to a running LOCAL server over its API (npm run dev, or the quality harness's preview), signed in with the dev sign-in
 * (local mode only), so it can never touch production: it refuses any host but localhost.
 *
 *   npx tsx scripts/quality-seed.ts large [--port 5192]     300 list items, 200 recipes, 40 events today, long names
 *   npx tsx scripts/quality-seed.ts clear [--port 5192]     removes what `large` added (everything tagged "QL ")
 *   npx tsx scripts/quality-seed.ts zone Pacific/Auckland   changes the household time zone (and back: America/Toronto)
 *   npx tsx scripts/quality-seed.ts empty                   empties lists, recipes, meals, events, chores, photos in the demo household
 *                                                           of the running server (keeps the household); `npm run db:reset` brings the sample data back
 */
import { SEEDED_TABLES } from './seed-sql.ts';
import { postSeed } from './seed.ts';

const args = process.argv.slice(2);
const portIx = args.indexOf('--port');
const PORT = portIx >= 0 ? Number(args[portIx + 1]) : 5192;
const BASE = `http://localhost:${PORT}`;
const mode = args[0];
const TAG = 'QL ';
const TODAY = '2026-10-12';

let cookie = '';
async function signIn() {
  const res = await fetch(`${BASE}/api/auth/dev-signin`, { method: 'POST', headers: { origin: BASE, 'content-type': 'application/json' }, body: JSON.stringify({ member_id: 'morgan' }) });
  if (!res.ok) throw new Error(`dev sign-in failed (${res.status}); is the local server up on ${PORT}?`);
  cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
}
async function call<T = unknown>(method: string, p: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + p, { method, headers: { origin: BASE, cookie, accept: 'application/json', 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 160)}`);
  return (text ? JSON.parse(text) : undefined) as T;
}
const pool = async <T>(items: T[], n: number, fn: (x: T, i: number) => Promise<unknown>) => {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { for (let k = i++; k < items.length; k = i++) await fn(items[k]!, k); }));
};
const LONG = 'Slow-roasted heirloom tomato, caramelised onion and smoked paprika flatbread with whipped feta, torn basil and a very long name that keeps going';

async function large() {
  await signIn();
  // 300 grocery items (a few with long names / notes)
  await pool(Array.from({ length: 300 }, (_, i) => i), 6, (i) => call('POST', '/api/lists/groceries/items', { title: i % 50 === 0 ? `${TAG}${LONG}`.slice(0, 190) : `${TAG}Item ${String(i + 1).padStart(3, '0')} ${['oats', 'milk', 'limes', 'tahini', 'basil'][i % 5]}`, notes: i % 20 === 0 ? 'Brand matters: the green one, not the blue one' : undefined }));
  console.log('300 list items');
  // 200 recipes
  await pool(Array.from({ length: 200 }, (_, i) => i), 4, (i) =>
    call('POST', '/api/recipes', {
      title: i % 40 === 0 ? `${TAG}${LONG}`.slice(0, 120) : `${TAG}Recipe ${String(i + 1).padStart(3, '0')} ${['curry', 'pasta', 'salad', 'stew', 'tacos'][i % 5]}`,
      servings: 4,
      ingredients: Array.from({ length: 8 }, (_, k) => ({ raw: `${k + 1} cup ingredient ${k + 1}` })),
      steps: ['Chop everything.', 'Cook it for a while.', 'Season and serve.'],
    }),
  );
  console.log('200 recipes');
  // 40 events today
  const at = (min: number) => `${TODAY}T${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}:00-04:00`;
  await pool(Array.from({ length: 40 }, (_, i) => i), 4, (i) => {
    const start = 6 * 60 + i * 20; // every 20 minutes from 06:00, 45 minutes long: they overlap like a real busy day
    return call('POST', '/api/calendar/events', {
      title: i % 8 === 0 ? `${TAG}${LONG}` : `${TAG}Event ${i + 1}`,
      all_day: false,
      start: at(start),
      end: at(start + 45),
      member_ids: [],
      location: i % 5 === 0 ? 'The community centre on the corner of a street with a long name' : null,
      notes: null,
      rrule: null,
      added_by: 'morgan',
    });
  });
  console.log('40 events on', TODAY);
}

async function clear() {
  await signIn();
  const list = await call<{ items: Array<{ id: string; title: string }> }>('GET', '/api/lists/groceries');
  await pool(list.items.filter((i) => i.title.startsWith(TAG)), 6, (i) => call('DELETE', `/api/lists/groceries/items/${encodeURIComponent(i.id)}`));
  const recipes = await call<{ recipes: Array<{ id: string; title: string }> }>('GET', '/api/recipes');
  await pool(recipes.recipes.filter((r) => r.title.startsWith(TAG)), 4, (r) => call('DELETE', `/api/recipes/${r.id}`));
  const ev = await call<{ events: Array<{ id: string; title: string }> }>('GET', `/api/calendar/events?from=${TODAY}&to=${TODAY}`);
  await pool(ev.events.filter((e) => e.title.startsWith(TAG)), 4, (e) => call('DELETE', `/api/calendar/events/${encodeURIComponent(e.id)}?scope=all`));
  console.log('cleared');
}

async function zone(tz: string) {
  await signIn();
  await call('PATCH', '/api/household', { timezone: tz });
  console.log('household time zone is now', tz);
}

/** The seed's own deletes, minus the household's settings and members: the same statements the seed starts with. */
async function empty() {
  const keep = new Set(['members', 'household_settings']);
  const statements = SEEDED_TABLES.filter((t) => !keep.has(t)).map((t) => `DELETE FROM "${t}";`);
  const reply = await postSeed(BASE, 'demo', statements, []);
  console.log(`demo emptied on ${BASE} (${reply.statements} tables, household kept). \`npm run db:reset\` restores the sample data.`);
}

if (mode === 'large') await large();
else if (mode === 'clear') await clear();
else if (mode === 'zone' && args[1]) await zone(args[1]);
else if (mode === 'empty') await empty();
else {
  console.error('usage: quality-seed.ts large|clear|empty|zone <IANA zone> [--port N]');
  process.exit(1);
}
