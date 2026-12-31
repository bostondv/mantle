import { describe, expect, it } from 'vitest';
import type { CalendarEventView, MealEntry, TodayChoreMember, TodayHeadsUp, TodayWeather, WeatherHour } from '@fd/shared';
import { selectToday, type NowInput } from '../src/today/now.ts';
import { zonedToInstant } from '../src/lib/time.ts';

// The pure Now / Tonight selector (src/today/now.ts) with injected clocks and data. Monday 2026-10-12, America/Toronto (EDT, -04:00).
const tz = 'America/Toronto';
const DAY = '2026-10-12';
const at = (hh: number, mm = 0, day = DAY) => zonedToInstant(day, hh, mm, tz);
const iso = (hh: number, mm = 0, day = DAY) => `${day}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00-04:00`;
const FELIX = { id: 'felix', name: 'Felix', color: '#F0A01A' };
const MORGAN = { id: 'morgan', name: 'Morgan', color: '#3D74F2' };

let n = 0;
function ev(title: string, from: [number, number], to: [number, number], o: Partial<CalendarEventView> = {}, day = DAY): CalendarEventView {
  return { id: `e${++n}`, calendar_id: 'c', title, start: iso(...from, day), end: iso(...to, day), all_day: false, member_ids: [], members: [], ...o };
}
const allDay = (title: string, day = DAY, end = '2026-10-13'): CalendarEventView => ({ id: `a${++n}`, calendar_id: 'c', title, start: day, end, all_day: true, member_ids: [], members: [] });

const hour = (h: number, temp: number, condition: WeatherHour['condition'] = 'cloud', precip = 0): WeatherHour => ({ time: iso(h), condition, temp_c: temp, precip_pct: precip, wind_kmh: 5, is_day: h < 19 });
function weather(o: Partial<TodayWeather> = {}, hours: WeatherHour[] = []): TodayWeather {
  return {
    current: { time: iso(15), condition: 'partly', condition_text: 'Partly cloudy', is_day: true, temp_c: 14, feels_like_c: 12, humidity_pct: 50, wind_kmh: 5, wind_gust_kmh: 8, wind_dir_deg: 0, precip_pct: 0, pressure_hpa: 1010, uv_index: 1, uv_label: 'Low', cloud_cover_pct: 40 },
    headline: 'Partly cloudy', rain_window: null, hours: hours.slice(0, 6), day_hours: hours, ...o,
  };
}
const meal = (o: Partial<MealEntry> = {}): MealEntry => ({
  id: 'm1', date: DAY, meal: 'dinner', position: 0, recipe_id: 'rcp-fajitas', free_text: null, title: 'Sheet-pan chicken fajitas', photo_url: null, emoji: '🌮', servings: 4,
  note: null, cooked_at: null, added_by: 'morgan', total_minutes: 35, recipe_servings: 4, tags: [], favourite: false, ...o,
});
const prep = (o: Partial<TodayHeadsUp> = {}): TodayHeadsUp => ({
  entry_id: 'p1', recipe_id: 'rcp-glazed', recipe_title: 'Glazed chicken', date: '2026-10-13', meal: 'dinner', text: 'Marinate the chicken for 24 hours', kind: 'marinate', lead_minutes: 1440, start_at: at(17, 30), ...o,
});
const chores: TodayChoreMember[] = [{ id: 'felix', name: 'Felix', color: '#F0A01A', done: 5, total: 9, balance: 57 }];

function run(clock: [number, number], o: Partial<NowInput> = {}) {
  return selectToday({
    now: at(...clock), tz, date: DAY, events: [], tomorrow: [], weather: null, dinnerToday: null, dinnerTomorrow: null, headsUp: [], chores: [], memory: null,
    name: 'Morgan', connected: true, ...o,
  });
}

const piano = () => ev('Piano lesson', [15, 45], [16, 30], { location: "Piano lessons", notes: 'Bring theory book', members: [FELIX] });
const rainy = [hour(16, 15, 'rain', 80), hour(17, 14, 'rain', 80), hour(18, 13, 'rain', 70), hour(19, 12), hour(20, 12), hour(21, 11)];
const rainWindow = { start: iso(16), end: iso(19), peak_precip_pct: 80 };

describe('Now: priority 1, leave soon', () => {
  it('features the next event with a place within 45 minutes, with the countdown target, who and what to bring', () => {
    const r = run([15, 20], { events: [piano(), ev('Soccer', [16, 30], [18, 0], { location: 'Fields' })] });
    expect(r.now).toMatchObject({
      kind: 'leave', label: 'Now', title: 'Piano lesson', subtitle: "3:45 PM at Piano lessons",
      who: { names: 'Felix', color: '#F0A01A' }, count: { at: at(15, 45), note: 'Bring theory book' }, cook: null,
    });
    // de-dupe: the timeline drops the featured event
    expect(r.events.map((e) => e.title)).toEqual(['Soccer']);
  });

  it('ignores events further than 45 minutes out, without a place, at home or online, and meal events', () => {
    const far = ev('Dentist', [16, 30], [17, 0], { location: 'Clinic' });
    expect(run([15, 20], { events: [far] }).now.kind).toBe('quiet');
    expect(run([15, 20], { events: [ev('Call', [15, 45], [16, 0])] }).now.kind).toBe('quiet');
    expect(run([15, 20], { events: [ev('Dinner with Grandma', [15, 45], [16, 30], { location: 'Home' })] }).now.kind).toBe('quiet');
    expect(run([15, 20], { events: [ev('Parent call', [15, 45], [16, 0], { location: 'Zoom' })] }).now.kind).toBe('quiet');
    expect(run([15, 20], { events: [ev('Pasta', [15, 45], [16, 0], { location: 'Somewhere', kind: 'meal' })] }).now.kind).toBe('quiet');
  });

  it('says "everyone" to a frame and the member name to a phone', () => {
    expect(run([10, 0], { name: null }).now.title).toBe('A free Monday');
    expect(run([15, 20], { name: null, events: [ev('Gym', [8, 0], [9, 0])], tomorrow: [] }).now.title).toBe('Good afternoon, everyone');
    expect(run([15, 20], { events: [ev('Gym', [8, 0], [9, 0])] }).now.title).toBe('Good afternoon, Morgan');
  });
});

describe('Now: start cooking (priority 1)', () => {
  const dinner = ev('Dinner with Grandma', [18, 30], [19, 30], { location: 'Home' });
  const base = { events: [dinner], dinnerToday: meal() };

  it('shows from 15 minutes before the start time (dinner minus the recipe minutes) with a Start cooking action', () => {
    expect(run([17, 39], base).now.kind).not.toBe('cook');
    const r = run([17, 40], base);
    expect(r.now).toMatchObject({
      kind: 'cook', title: 'Time to start cooking', cook: { recipe_id: 'rcp-fajitas', servings: 4 }, count: { at: at(17, 55) },
    });
    expect(r.now.subtitle).toBe('Sheet-pan chicken fajitas · 35 min, ready for Grandma at 6:30 PM');
    // Tonight collapses to a slim row, and the dinner event stays in the timeline as a plain event
    expect(r.tonight).toMatchObject({ collapsed: true, event: true, with: 'Grandma', start_by: at(17, 55) });
    expect(r.events.map((e) => e.title)).toEqual(['Dinner with Grandma']);
  });

  it('keeps showing once the start time has passed, until dinner is over, and not when it is cooked, not a recipe, or there is none', () => {
    expect(run([18, 10], base).now.kind).toBe('cook');
    expect(run([19, 14], base).now.kind).toBe('cook');
    expect(run([19, 16], base).now.kind).not.toBe('cook');
    expect(run([18, 10], { ...base, dinnerToday: meal({ cooked_at: 1 }) }).now.kind).not.toBe('cook');
    expect(run([18, 10], { ...base, dinnerToday: meal({ recipe_id: null, free_text: 'Eat out', title: 'Eat out' }) }).now.kind).not.toBe('cook');
    expect(run([18, 10], { events: [dinner] }).now.kind).not.toBe('cook');
    expect(run([18, 10], { ...base, dinnerToday: meal() }).tonight.collapsed).toBe(true);
    expect(run([18, 10], { events: [dinner] }).tonight.collapsed).toBe(false);
  });

  it('uses the household dinner time when there is no dinner event', () => {
    const r = run([17, 0], { dinnerToday: meal(), dinnerTime: '17:30' });
    expect(r.tonight).toMatchObject({ event: false, with: null, at: at(17, 30), start_by: at(16, 55) });
    expect(r.now.kind).toBe('cook');
  });
});

describe('Now: priority 2, prep due today', () => {
  it('features prep that starts today and drops it from the heads-up list', () => {
    const r = run([15, 20], { events: [ev('Gym', [8, 0], [9, 0])], headsUp: [prep()] });
    expect(r.now).toMatchObject({ kind: 'prep', title: 'Marinate the chicken for 24 hours', subtitle: 'Start by 5:30 PM for tomorrow (Glazed chicken)', count: { at: at(17, 30) } });
    expect(r.heads_up).toEqual([]);
  });

  it('is a heads-up line under a higher priority; the rest stays for the timeline', () => {
    const a = prep();
    const b = prep({ entry_id: 'p2', text: 'Defrost the mince', start_at: at(17, 45) });
    const c = prep({ entry_id: 'p3', text: 'Soak the beans', start_at: at(20, 0) });
    const r = run([15, 20], { events: [piano()], headsUp: [a, b, c] });
    expect(r.now.kind).toBe('leave');
    expect(r.now.lines).toHaveLength(2);
    expect(r.now.lines[0]).toMatchObject({ tone: 'prep', text: 'Marinate the chicken for 24 hours · start by 5:30 PM for tomorrow', href: '/recipes/rcp-glazed' });
    expect(r.heads_up.map((h) => h.text)).toEqual(['Soak the beans']);
  });

  it("ignores prep that starts tomorrow (that is for tonight's heads-up) and prep already due", () => {
    const tomorrowPrep = prep({ start_at: at(7, 0, '2026-10-13') });
    expect(run([15, 20], { events: [ev('Gym', [8, 0], [9, 0])], headsUp: [tomorrowPrep] }).now.kind).toBe('quiet');
  });
});

describe('Now: priority 3, weather that changes plans', () => {
  const soccer = ev('Soccer practice', [16, 30], [18, 0], { location: 'Soccer fields', members: [MORGAN] });

  it('features rain over a timed event with a place', () => {
    const r = run([14, 0], { events: [soccer], weather: weather({ rain_window: rainWindow }, rainy) });
    expect(r.now).toMatchObject({ kind: 'weather', title: 'Rain from 4 PM to 7 PM', subtitle: 'Soccer practice will be wet · Soccer fields' });
  });

  it('says "until" when it is already raining and "Snow" for snow', () => {
    const snowy = rainy.map((h) => ({ ...h, condition: 'snow' as const }));
    const r = run([16, 40], { events: [soccer], weather: weather({ rain_window: rainWindow }, snowy) });
    expect(r.now.title).toBe('Snow until 7 PM');
  });

  it('is a heads-up line under a leave-soon event, and only when an outdoor event gets wet', () => {
    const w = weather({ rain_window: rainWindow }, rainy);
    const r = run([15, 20], { events: [piano(), soccer], weather: w });
    expect(r.now.kind).toBe('leave');
    expect(r.now.lines).toEqual([expect.objectContaining({ tone: 'rain', text: 'Rain from 4 PM to 7 PM: Soccer practice and 1 more will be wet' })]);
    // nothing outdoors is wet: no rain line anywhere (the weather card has no banner either)
    const dry = run([15, 20], { events: [ev('Zoom call', [16, 30], [17, 0], { location: 'Zoom' })], weather: w });
    expect(dry.now.kind).toBe('quiet');
    expect(dry.now.lines).toEqual([]);
  });

  it('features a big temperature swing', () => {
    const cold = [hour(16, 12), hour(17, 9), hour(18, 6), hour(19, 4), hour(20, 3), hour(21, 2)];
    const r = run([15, 20], { events: [ev('Gym', [8, 0], [9, 0])], weather: weather({}, cold) });
    expect(r.now).toMatchObject({ kind: 'weather', title: 'Cooling down to 2° tonight', subtitle: 'Take a jacket.' });
  });
});

describe('Now: priority 4, evening heads-up', () => {
  const bins = allDay('Garbage + recycling');
  const binsTomorrow = () => allDay('Garbage + recycling', '2026-10-13', '2026-10-14');

  it('features an early start tomorrow with tomorrow’s bins as a line, and empties the tomorrow strip', () => {
    const early = [ev('Gym', [7, 0], [7, 45], { members: [{ id: 'jamie', name: 'Jamie', color: '#E2508F' }] }, '2026-10-13'), ev('Vet', [10, 30], [11, 0], {}, '2026-10-13')];
    const r = run([20, 30], { events: [ev('Bath', [20, 0], [21, 30])], tomorrow: [binsTomorrow(), ...early] });
    expect(r.now).toMatchObject({ kind: 'evening', label: 'Now', title: 'Tomorrow starts early', subtitle: 'Gym at 7:00 AM (Jamie)' });
    expect(r.now.lines).toEqual([expect.objectContaining({ text: 'Garbage + recycling tomorrow' })]);
    expect(r.tomorrow).toEqual([]);
    expect(r.later_day).toBe('today');
  });

  it('garbage day today, in the morning: a headline when nothing is more important, never "tonight"', () => {
    const r = run([8, 0], { events: [bins, ev('Dentist', [14, 0], [15, 0])] });
    expect(r.now).toMatchObject({ kind: 'evening', title: 'Garbage + recycling today', subtitle: null });
    const busy = run([15, 20], { events: [allDay('Garbage + recycling'), piano()] });
    expect(busy.now.kind).toBe('leave');
  });

  it('garbage day today, from noon: just a line all day', () => {
    for (const clock of [[12, 0], [15, 0], [20, 30]] as [number, number][]) {
      const r = run(clock, { events: [bins, ev('Bath', [21, 0], [22, 0])] });
      expect(r.now.kind).toBe('quiet');
      expect(r.now.lines).toEqual([expect.objectContaining({ icon: '🗑️', text: 'Garbage + recycling today' })]);
    }
    const morning = run([8, 0], { events: [bins, ev('Dentist', [14, 0], [15, 0])] });
    expect(morning.now.lines).toEqual([]);
  });

  it('garbage day tomorrow, during the day: a line', () => {
    const r = run([15, 0], { events: [ev('Bath', [20, 0], [21, 30])], tomorrow: [binsTomorrow()] });
    expect(r.now.kind).toBe('quiet');
    expect(r.now.lines).toEqual([expect.objectContaining({ icon: '🗑️', text: 'Garbage + recycling tomorrow' })]);
  });

  it('garbage day tomorrow, from 7 PM: the headline', () => {
    const r = run([19, 30], { events: [ev('Bath', [20, 0], [21, 30])], tomorrow: [binsTomorrow()] });
    expect(r.now).toMatchObject({ kind: 'evening', title: 'Garbage + recycling tomorrow' });
    expect(r.now.lines).toEqual([]);
  });

  it('announces a trip that starts tomorrow', () => {
    const trip = allDay('Morgan in Montréal', '2026-10-13', '2026-10-16');
    const r = run([19, 30], { events: [ev('Bath', [20, 0], [21, 30])], tomorrow: [trip] });
    expect(r.now).toMatchObject({ kind: 'evening', title: 'Morgan in Montréal starts tomorrow' });
  });
});

describe('Now: dated to-dos', () => {
  it('adds a low-rank line, never a headline', () => {
    const r = run([14, 0], { events: [ev('Gym', [8, 0], [9, 0])], todos: { overdue: 1, today: 2 } });
    expect(r.now.kind).toBe('quiet');
    expect(r.now.lines).toEqual([expect.objectContaining({ icon: '✅', text: '2 to-dos due today, 1 overdue', href: '/lists' })]);
    expect(run([14, 0], { events: [ev('Gym', [8, 0], [9, 0])], todos: { overdue: 0, today: 1 } }).now.lines[0]!.text).toBe('1 to-do due today');
    expect(run([14, 0], { events: [ev('Gym', [8, 0], [9, 0])], todos: { overdue: 0, today: 0 } }).now.lines).toEqual([]);
  });

  it('never outranks leaving soon', () => {
    const r = run([15, 20], { events: [piano()], todos: { overdue: 0, today: 3 } });
    expect(r.now).toMatchObject({ kind: 'leave', title: 'Piano lesson' });
  });
});

describe('Now: quiet states', () => {
  it('greets, with what is left today: nothing else, or nothing until the next event', () => {
    const gym = ev('Gym', [8, 0], [9, 0]);
    const w = weather();
    const a = run([14, 0], { events: [gym], weather: w, chores });
    expect(a.now).toMatchObject({ kind: 'quiet', label: 'Today', title: 'Good afternoon, Morgan', subtitle: 'Nothing else on the calendar today. Partly cloudy, 14°.' });
    expect(a.now.lines).toEqual([expect.objectContaining({ icon: '⭐', text: 'Felix has 4 chores left (5 of 9)', href: '/chores' })]);
    const b = run([10, 0], { events: [ev('Dentist', [16, 0], [17, 0], { location: 'Clinic' })], weather: w });
    expect(b.now.subtitle).toBe('Nothing on the calendar until 4:00 PM. Partly cloudy, 14°.');
    expect(run([9, 0], { name: null, events: [ev('Dentist', [16, 0], [17, 0])] }).now.title).toBe('Good morning, everyone');
  });

  it('is "All done for today" after the last event, with first thing tomorrow and tonight’s reminders, and lists tomorrow', () => {
    const r = run([21, 15], {
      events: [allDay('Garbage + recycling'), ev('Bath', [20, 0], [20, 30])],
      tomorrow: [ev('Flight', [10, 0], [12, 0], {}, '2026-10-13')],
    });
    expect(r.now).toMatchObject({ kind: 'done', title: 'All done for today', subtitle: 'First thing tomorrow: Flight at 10:00 AM.' });
    expect(r.now.lines[0]).toMatchObject({ text: 'Garbage + recycling today' });
    expect(r.later_day).toBe('tomorrow');
    expect(r.tomorrow).toHaveLength(1);
    expect(run([21, 15], { events: [ev('Bath', [20, 0], [20, 30])] }).now.subtitle).toBe('Nothing on tomorrow’s calendar yet.');
  });

  it('is "A free Monday" for an empty day, with a chore nudge and the photo memory', () => {
    const memory = { year: 2025, fallback: false, photo: { caption: 'Closing up the cottage' } } as NowInput['memory'];
    const r = run([9, 0], { weather: weather(), chores, memory });
    expect(r.now).toMatchObject({ kind: 'free', title: 'A free Monday', subtitle: 'Nothing planned. Partly cloudy, 14°.' });
    expect(r.now.lines.map((l) => l.text)).toEqual(['Felix has 4 chores left (5 of 9)', 'On this day: Closing up the cottage, 2025']);
  });

  it('is setup tips for a household with no calendar connected and nothing to show', () => {
    const r = run([9, 0], { connected: false });
    expect(r.now).toMatchObject({ kind: 'setup', title: 'Welcome, Morgan', subtitle: 'Connect Google Calendar to see the family’s day here.' });
    expect(r.now.lines.map((l) => l.href)).toEqual(['/settings/sync', '/meals']);
    expect(run([9, 0], { connected: false, events: [ev('Gym', [10, 0], [11, 0])] }).now.kind).toBe('quiet');
  });
});

describe('Tonight card', () => {
  it('shows tonight’s planned recipe, nothing planned, or a note', () => {
    expect(run([15, 0], { dinnerToday: meal() }).tonight).toMatchObject({ day: 'today', entry: { title: 'Sheet-pan chicken fajitas' }, start_by: at(18, 0) - 35 * 60_000 });
    expect(run([15, 0]).tonight).toMatchObject({ day: 'today', entry: null, start_by: null });
    const note = run([15, 0], { dinnerToday: meal({ recipe_id: null, free_text: 'Dad’s mystery plan', title: 'Dad’s mystery plan' }) }).tonight;
    expect(note).toMatchObject({ entry: { free_text: 'Dad’s mystery plan' }, start_by: null });
  });

  it('shows tomorrow’s dinner from 8 PM', () => {
    const tomorrow = meal({ date: '2026-10-13', title: 'Golden glazed chicken bake', recipe_id: 'rcp-glazed' });
    const args = { dinnerToday: meal(), dinnerTomorrow: tomorrow };
    expect(run([19, 59], args).tonight).toMatchObject({ day: 'today', entry: { title: 'Sheet-pan chicken fajitas' } });
    expect(run([20, 0], args).tonight).toMatchObject({ day: 'tomorrow', entry: { title: 'Golden glazed chicken bake' }, at: null, start_by: null });
    expect(run([20, 0]).tonight).toMatchObject({ day: 'tomorrow', entry: null });
  });
});
