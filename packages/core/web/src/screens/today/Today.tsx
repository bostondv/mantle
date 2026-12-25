// Today (design/mocks/home-options.html, option B): Now / Tonight / Later today, then weather, chores and the photo.
// One GET /api/today, polled through data.ts. The Worker picks what the Now and Tonight cards feature (so the phone,
// the tablet and the frame agree) and drops it from the timeline; times that move ("in 25 min", the now-line) come
// from the app clock (now()) and tick every 30 s. Columns follow the viewport: 3 from 1000 px, 2 on a portrait tablet, 1 on a phone.
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import type {
  CalendarEventView, DueTask, HouseholdResponse, TodayChoreMember, TodayHeadsUp, TodayNow, TodayNowLine, TodayResponse, WeatherCondition, WeatherHour,
} from '@fd/shared';
import { Avatar, AvatarStack, Button, Card, Check, Icon, IconButton, Skeleton, personStyle } from '@fd/ui';
import { api } from '../../api.ts';
import { dayOf, now, tick, timezone } from '../../clock.ts';
import { mutate, refreshPrefix, useQuery } from '../../data.ts';
import { CalWarnings, UpdatedNote } from '../calendar/Freshness.tsx';
import { useColumns } from '../../layout.ts';
import { usePageHeader } from '../../shell/header.ts';
import { clockParts } from '../../shell/format.ts';
import { openSheet } from '../../sheets.ts';
import { weatherIcon } from '../../shell/TopBar.tsx';
import { mealArt } from '../meals/weeks.ts';
import styles from './Today.module.css';

const FAMILY = '#6E52D9';
const RING = 2 * Math.PI * 28;
const HOUR_MS = 3_600_000;

const startMs = (e: CalendarEventView) => Date.parse(e.start);
const endMs = (e: CalendarEventView) => Date.parse(e.end);
/** The ISO strings carry the household offset, so the wall time is just in the text. */
const wall = (iso: string): [number, number] => [Number(iso.slice(11, 13)), Number(iso.slice(14, 16))];

function clock12(h: number, m: number, period = true): string {
  const t = `${h % 12 || 12}:${String(m).padStart(2, '0')}`;
  return period ? `${t} ${h < 12 ? 'AM' : 'PM'}` : t;
}
const timeOf = (iso: string, period = true) => clock12(...wall(iso), period);
/** "4 PM" */
const hourOf = (iso: string) => clock12(wall(iso)[0], 0).replace(':00', '');
/** "5:55 PM" in the household zone, from an instant. */
const timeAt = (ts: number) => new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, hour: 'numeric', minute: '2-digit' }).format(ts);

function duration(e: CalendarEventView): string {
  const min = Math.round((endMs(e) - startMs(e)) / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.round((min / 60) * 10) / 10;
  return `${h} hr`;
}
/** "25 min", "1 hr 5 min" */
function span(mins: number): string {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  return `${h} hr${mins % 60 ? ` ${mins % 60} min` : ''}`;
}

/** "Nora · Soccer fields": who, where, and the notes. */
const evSub = (e: CalendarEventView) => [e.members.map((m) => m.name).join(' + '), e.location, e.notes].filter(Boolean).join(' · ');
const colorOf = (e: CalendarEventView) => e.members[0]?.color ?? FAMILY;

/** Night icon after dark, except for rain, cloud and the rest. */
const iconFor = (condition: WeatherCondition, isDay: boolean) => weatherIcon(isDay || condition !== 'sun' ? condition : 'night');

/** The hour's forecast for an instant, if the forecast has it. */
const hourAt = (hours: WeatherHour[], ts: number) => hours.find((h) => Date.parse(h.time) <= ts && ts < Date.parse(h.time) + HOUR_MS);

/** "in 25 min" / "start in 10 min" / "start now": the Now card's chip, from the app clock. */
function countText(kind: TodayNow['kind'], at: number, t: number): string {
  const mins = Math.max(0, Math.round((at - t) / 60_000));
  if (kind === 'leave') return mins > 0 ? `in ${span(mins)}` : 'now';
  return mins > 0 ? `start in ${span(mins)}` : 'start now';
}

/** The heads-up icon by kind: a stroke icon, never an emoji (DESIGN.md). */
const LINE_ICON: Record<TodayNowLine['tone'], string> = { rain: 'cloud-rain', prep: 'clock', family: 'users' };

function Line({ l }: { l: TodayNowLine }) {
  const body = (
    <>
      <Icon name={LINE_ICON[l.tone]} class={styles.lineIc} />
      <span>{l.text}</span>
    </>
  );
  const c = `${styles.line} ${styles[l.tone]}`;
  return l.href ? (
    <a class={c} href={l.href}>
      {body}
    </a>
  ) : (
    <div class={c}>{body}</div>
  );
}

function NowCard({ t, at, grow }: { t: TodayResponse; at: number; grow: boolean }) {
  const n = t.now;
  // nothing planned yet: a calm welcome with the one thing to do (the Worker's copy for this state talks about Google only)
  if (n.kind === 'setup') return <SetupCard title={n.title} grow={grow} />;
  const quiet = n.kind === 'quiet' || n.kind === 'done' || n.kind === 'free';
  const art = n.cook && t.tonight.entry ? mealArt(t.tonight.entry) : null;
  return (
    <Card as="section" pad={false} class={`${styles.band} ${styles.nowCard}${grow ? ` ${styles.grow1}` : ''}`} aria-label="Now">
      <header class={styles.nowHead}>
        <span class={styles.nowStatus}>
          <i aria-hidden="true" />
          {n.label}
        </span>
        {n.count && n.kind !== 'cook' ? <time class={styles.nowAt}>{timeAt(n.count.at)}</time> : null}
      </header>
      <div class={styles.nowBody}>
        <h2 class={quiet ? styles.quietTitle : styles.nowTitle}>{n.title}</h2>
        {n.who ? (
          <div class={styles.who} style={personStyle(n.who.color)}>
            <span class={styles.dot} />
            {n.who.names}
            {n.subtitle ? ` · ${n.subtitle}` : ''}
          </div>
        ) : n.subtitle ? (
          <p class={styles.sub}>{n.subtitle}</p>
        ) : null}
        {n.count && n.kind !== 'cook' ? (
          <span class={styles.count}>
            <Icon name="timer" />
            {countText(n.kind, n.count.at, at)}
            {n.count.note ? ` · ${n.count.note}` : ''}
          </span>
        ) : null}
        {art && t.tonight.entry ? (
          <div class={styles.cookArt} style={t.tonight.entry.photo_url ? { backgroundImage: `url("${t.tonight.entry.photo_url}")` } : { background: art.background }}>
            {t.tonight.entry.photo_url ? null : art.emoji}
          </div>
        ) : null}
        {n.cook ? (
          <div class={styles.acts}>
            <Button variant="primary" icon="play" class={styles.act} href={cookHref(n.cook.recipe_id, n.cook.servings)}>
              Start cooking
            </Button>
            <Button class={styles.act} href={`/recipes/${encodeURIComponent(n.cook.recipe_id)}`}>
              Recipe
            </Button>
          </div>
        ) : null}
        {n.lines.length ? (
          <div class={styles.heads}>
            {n.lines.map((l) => (
              <Line key={l.text} l={l} />
            ))}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

/** The Now card before anything is on today: the welcome line and one action. */
function SetupCard({ title, grow }: { title: string; grow: boolean }) {
  return (
    <Card as="section" pad={false} class={`${styles.band} ${styles.nowCard}${grow ? ` ${styles.grow1}` : ''}`} aria-label="Now">
      <header class={styles.nowHead}>
        <span class={styles.nowStatus}>
          <i aria-hidden="true" />
          Today
        </span>
      </header>
      <div class={styles.nowBody}>
        <h2 class={styles.quietTitle}>{title}</h2>
        <p class={styles.sub}>Nothing is on the calendar yet.</p>
        <div class={styles.acts}>
          <Button variant="primary" icon="plus" class={styles.act} onClick={() => openSheet('add-event')}>
            Add an event
          </Button>
        </div>
      </div>
    </Card>
  );
}

/** Where a new household starts (the first-run card): three things to do, dismissed once on this device. */
const TIP_KEY = 'fd.tip.today';
const tipDismissed = (): boolean => {
  try {
    return localStorage.getItem(TIP_KEY) === '1';
  } catch {
    return false;
  }
};
const rememberTipDismissed = (): void => {
  try {
    localStorage.setItem(TIP_KEY, '1');
  } catch {
    // no storage: it comes back next visit
  }
};

function FirstRunTip({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Card as="section" class={styles.tip} aria-labelledby="first-run-title">
      <div class={styles.tipHead}>
        <h2 class={styles.tipTitle} id="first-run-title">
          Getting started
        </h2>
        <IconButton icon="x" aria-label="Dismiss" onClick={onDismiss} />
      </div>
      <p class={styles.sub}>Start with what the family needs most. You can add the rest any time.</p>
      <div class={styles.tipActs}>
        <Button size="sm" icon="calendar-plus" onClick={() => openSheet('add-event')}>
          Add an event
        </Button>
        <Button size="sm" icon="check" onClick={() => openSheet('add-chore')}>
          Add a chore
        </Button>
        <Button size="sm" icon="user-plus" href="/settings/people">
          Invite someone
        </Button>
      </div>
    </Card>
  );
}

const cookHref = (id: string, servings: number | null) => `/recipes/${encodeURIComponent(id)}/cook${servings ? `?servings=${servings}` : ''}`;

function TonightCard({ t, household }: { t: TodayResponse; household?: HouseholdResponse }) {
  const o = t.tonight;
  const e = o.entry;
  const day = o.day === 'today' ? t.date : addOneDay(t.date);
  const planBy = e?.added_by ? household?.members.find((m) => m.id === e.added_by)?.name : undefined;
  const art = e ? mealArt(e) : null;
  const label = o.day === 'tomorrow' ? 'Tomorrow' : 'Tonight';
  const cap = o.day === 'tomorrow' ? 'Tomorrow' : o.event ? `Tonight · ${timeAt(o.at!)}${o.with ? ` with ${o.with}` : ''}` : 'Tonight';
  let detail: string;
  if (!e) detail = o.day === 'tomorrow' ? 'Nothing planned for tomorrow yet.' : 'Pick something, or say what’s happening.';
  else if (e.recipe_id) {
    const mins = e.total_minutes ? `${e.total_minutes} min` : '';
    const by = o.start_by && !e.cooked_at ? `start by ${timeAt(o.start_by)}` : e.cooked_at ? 'cooked' : '';
    detail = [mins, by].filter(Boolean).join(' · ') || 'From the meal plan';
  } else detail = planBy ? `Planned by ${planBy}` : 'From the meal plan';
  return (
    <Card as="section" pad={false} class={`${styles.band} ${styles.tonight}`} aria-label="Tonight">
      <div class={styles.artWrap}>
        <div
          class={`${styles.art}${e ? '' : ` ${styles.artEmpty}`}`}
          style={e ? (e.photo_url ? { backgroundImage: `url("${e.photo_url}")` } : { background: art!.background }) : undefined}
          aria-hidden="true"
        >
          {e ? (e.photo_url ? null : art!.emoji) : <Icon name="utensils" class={styles.artIc} />}
        </div>
        <span class={styles.badge}>
          <Icon name="clock" />
          {cap}
        </span>
      </div>
      <div class={styles.bd}>
        <span class={styles.cap}>{label}</span>
        <h3>{e ? e.title : 'No dinner planned'}</h3>
        <p>{detail}</p>
        <div class={styles.acts}>
          {!e ? (
            <>
              <Button variant="primary" icon="plus" class={styles.act} onClick={() => openSheet('add-meal', { date: day, meal: 'dinner' })}>
                Plan dinner
              </Button>
              <Button class={styles.act} onClick={() => openSheet('add-meal', { date: day, meal: 'dinner', step: 'leftovers' })}>
                Leftovers
              </Button>
              <Button class={styles.act} onClick={() => openSheet('add-meal', { date: day, meal: 'dinner', step: 'eatout' })}>
                Eat out
              </Button>
            </>
          ) : e.recipe_id ? (
            <>
              {o.day === 'today' && !e.cooked_at ? (
                <Button variant="primary" icon="play" class={styles.act} href={cookHref(e.recipe_id, e.servings ?? e.recipe_servings)}>
                  Start cooking
                </Button>
              ) : null}
              <Button class={styles.act} href={`/recipes/${encodeURIComponent(e.recipe_id)}`}>
                Recipe
              </Button>
            </>
          ) : art?.kind === 'note' ? (
            <Button class={styles.act} onClick={() => openSheet('add-meal', { date: day, meal: 'dinner', entryId: e.id })}>
              Edit note
            </Button>
          ) : (
            <Button class={styles.act} href="/meals">
              Meal plan
            </Button>
          )}
        </div>
      </div>
    </Card>
  );
}

function addOneDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Birthdays today and tomorrow as a party banner, above Now. Renders nothing when there are none. */
function BirthdayToday({ t }: { t: TodayResponse }) {
  const near = (t.birthdays ?? []).filter((b) => b.days_until <= 1);
  if (near.length === 0) return null;
  const anyToday = near.some((b) => b.days_until === 0);
  const title = anyToday ? (near.every((b) => b.days_until === 0) ? 'Birthday today' : 'Birthdays') : 'Birthday tomorrow';
  return (
    <Card as="section" pad={false} class={`${styles.band} ${styles.birthdayToday}`} aria-label={title}>
      <h2>
        <Icon name="cake" class={styles.bdayIcon} />
        {title}
      </h2>
      <ul class={styles.bdayList}>
        {near.map((b) => (
          <li key={b.member_id} style={personStyle(b.color)}>
            <Avatar member={b} size="lg" />
            <span class={styles.bdayText}>
              <strong>{b.days_until === 0 ? `Happy birthday, ${b.name}!` : `${b.name}'s birthday is tomorrow`}</strong>
              <small>{b.days_until === 0 ? `${b.name} is ${b.age} today` : `${b.name} turns ${b.age}`}</small>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const DAY_LABEL = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Birthdays 2 to 7 days out as a quiet line each, at the top of Later ("Jamie turns 39 · Tue, Oct 20"). */
function UpcomingBirthdays({ t }: { t: TodayResponse }) {
  const soon = (t.birthdays ?? []).filter((b) => b.days_until >= 2);
  if (soon.length === 0) return null;
  return (
    <ul class={styles.upcoming} aria-label="Upcoming birthdays">
      {soon.map((b) => (
        <li key={b.member_id} style={personStyle(b.color)}>
          <Icon name="cake" class={styles.upIcon} />
          <span>{`${b.name} turns ${b.age} · ${DAY_LABEL.format(new Date(`${b.date}T12:00:00Z`))}`}</span>
        </li>
      ))}
    </ul>
  );
}

interface TimelineRow {
  key: string;
  start: number;
  end: number;
  /** a prep task, not a calendar event */
  task?: TodayHeadsUp;
  ev?: CalendarEventView;
}

const TODO_NEUTRAL = '#635B51';
/** Dated to-dos listed under Later before the "+N more" link. */
const TODOS_SHOWN = 5;
const dayLabel = (day: string) => DAY_LABEL.format(new Date(`${day}T12:00:00Z`));

/** Ticks a to-do straight away (it leaves the list), then refreshes Today and every list view; a failed write brings it back. */
function tickTodo(td: DueTask): void {
  mutate<unknown, TodayResponse>({
    optimistic: { '/api/today': (cur) => (cur ? { ...cur, todos: cur.todos.filter((x) => x.id !== td.id) } : cur!) },
    request: () => api.patch(`/api/lists/${encodeURIComponent(td.list_id)}/items/${encodeURIComponent(td.id)}`, { completed: true }),
    invalidate: ['/api/today'],
  })
    .then(() => refreshPrefix('/api/lists'))
    .catch(() => undefined);
}

/**
 * Open dated to-dos: overdue ones first (red date), then today's, then (from the evening) tomorrow's. The check ticks it,
 * the title opens the task. Sits above the timeline in Later today, since a to-do has a day but no time.
 */
function Todos({ t }: { t: TodayResponse }) {
  const todos = t.todos ?? [];
  // The rows render a task after the first paint: on the wall frame, building them in the same task as the rest of Today pushed the cold
  // load's longest task past its budget. Their space is reserved meanwhile (rows are one --hit-min tall, 4 px apart), so nothing shifts.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setReady(true), 0);
    return () => clearTimeout(id);
  }, []);
  if (!todos.length) return null;
  const shown = todos.slice(0, TODOS_SHOWN);
  const more = todos.length - shown.length;
  return (
    <div class={styles.todos} role="group" aria-label="To-dos" style={ready ? undefined : { minHeight: `${shown.length * 48 - 4 + (more > 0 ? 48 : 0) + 24}px` }}>
      <span class={styles.tlabel}>To-dos</span>
      {(ready ? shown : []).map((td) => {
        const late = td.due! < t.date;
        const when = late ? `Overdue · ${dayLabel(td.due!)}` : td.due! > t.date ? `Tomorrow · ${td.list_title}` : td.list_title;
        return (
          <div key={td.id} class={`${styles.todo}${late ? ` ${styles.late}` : ''}`} style={personStyle(td.list_color ?? TODO_NEUTRAL)}>
            <Check checked={false} label={`Done: ${td.title}`} onChange={() => tickTodo(td)} />
            <button type="button" class={styles.todoText} onClick={() => openSheet('list-task', { listId: td.list_id, itemId: td.id })}>
              <b>
                {td.list_emoji ? <span class={styles.emo}>{td.list_emoji}</span> : null}
                {td.title}
              </b>
              <small>
                {late ? null : <i class={styles.dot} aria-hidden="true" />}
                {when}
              </small>
            </button>
          </div>
        );
      })}
      {ready && more > 0 ? (
        <a class={styles.more} href="/lists">
          +{more} more
        </a>
      ) : null}
    </div>
  );
}

function Later({ t, at }: { t: TodayResponse; at: number }) {
  const tomorrow = t.later_day === 'tomorrow';
  const evs = tomorrow ? t.tomorrow : t.events;
  // a birthday event that the banner or the upcoming line already says is left out, so no chip repeats it
  const covered = new Set((t.birthdays ?? []).map((b) => `${b.member_id}|${b.date}`));
  const listed = (e: CalendarEventView) => !(e.kind === 'birthday' && covered.has(`${e.members[0]?.id}|${e.start.slice(0, 10)}`));
  const allDay = evs.filter((e) => e.all_day && listed(e));
  const hours = t.weather?.day_hours ?? [];
  const rows: TimelineRow[] = evs
    .filter((e) => !e.all_day && (tomorrow || endMs(e) > at))
    .map((e) => ({ key: e.id, start: startMs(e), end: endMs(e), ev: e }));
  if (!tomorrow) {
    for (const h of t.heads_up) {
      if (h.start_at > at && dayOf(h.start_at) === t.date) rows.push({ key: `${h.entry_id}|${h.text}`, start: h.start_at, end: h.start_at, task: h });
    }
  }
  rows.sort((a, b) => a.start - b.start);
  const done = tomorrow ? 0 : t.events.filter((e) => !e.all_day && endMs(e) <= at).length;
  const lineAt = tomorrow ? -1 : rows.findIndex((r) => r.start > at);
  const nowRow = (
    <div class={styles.nowLine} key="now">
      <span>{clockParts(at).time}</span>
      <i />
    </div>
  );
  const body = rows.flatMap((r, i) => {
    const wx = hourAt(hours, r.start);
    const ic = wx ? iconFor(wx.condition, wx.is_day) : null;
    const gutter = (
      <time>
        {r.ev ? timeOf(r.ev.start) : timeAt(r.start)}
        <small>{r.ev ? duration(r.ev) : 'prep'}</small>
        {ic ? <Icon name={ic.name} class={styles.rowWx} style={{ color: ic.color }} /> : null}
      </time>
    );
    const row = r.ev ? (
      <div class={styles.row} key={r.key}>
        {gutter}
        <div class={styles.ev} style={personStyle(colorOf(r.ev))}>
          <i class={styles.evDot} aria-hidden="true" />
          <div class={styles.evText}>
            <b>{r.ev.title}</b>
            {evSub(r.ev) ? <small>{evSub(r.ev)}</small> : null}
          </div>
          {r.ev.members.length > 1 ? <AvatarStack members={r.ev.members} size="xs" /> : null}
        </div>
      </div>
    ) : (
      <div class={styles.row} key={r.key}>
        {gutter}
        <a class={`${styles.ev} ${styles.task}`} href={`/recipes/${encodeURIComponent(r.task!.recipe_id)}`}>
          <Icon name="clock" class={styles.evIc} />
          <div class={styles.evText}>
            <b>{r.task!.text}</b>
            <small>Prep for {r.task!.recipe_title}</small>
          </div>
        </a>
      </div>
    );
    return i === lineAt ? [nowRow, row] : [row];
  });
  if (!tomorrow && lineAt === -1 && rows.length > 0) body.push(nowRow);
  const tm = t.tomorrow.filter(listed);
  return (
    <Card as="section" pad={false} class={`${styles.band} ${styles.later}`} aria-label={tomorrow ? 'Tomorrow' : 'Later today'}>
      <header>
        <h2>{tomorrow ? 'Tomorrow' : 'Later today'}</h2>
        {done ? <span class={styles.donePill}>{done} done</span> : null}
      </header>
      <CalWarnings warnings={t.warnings} />
      <UpcomingBirthdays t={t} />
      {allDay.length ? (
        <div class={styles.alldays}>
          {allDay.map((e) => (
            <span key={e.id} class={styles.alldayChip} style={personStyle(colorOf(e))}>
              <i class={styles.dot} aria-hidden="true" />
              {e.title}
            </span>
          ))}
        </div>
      ) : null}
      <Todos t={t} />
      <div class={styles.rows}>{body.length ? body : <p class={styles.empty}>{tomorrow || t.events.length === 0 ? 'Nothing planned.' : 'Nothing else today.'}</p>}</div>
      {!tomorrow && tm.length ? (
        <div class={styles.tmrw}>
          <span class={styles.tlabel}>Tomorrow</span>
          {tm.slice(0, 2).map((e) => (
            <span class={styles.pill} key={e.id} style={personStyle(colorOf(e))}>
              {e.all_day ? '' : `${timeOf(e.start, false)} `}
              {e.title}
            </span>
          ))}
          {tm.length > 2 ? <span class={styles.more}>+{tm.length - 2} more</span> : null}
        </div>
      ) : null}
      <UpdatedNote cachedAt={t.cached_at} />
    </Card>
  );
}

function Weather({ t }: { t: TodayResponse }) {
  const w = t.weather;
  if (!w) return null;
  const c = w.current;
  const ic = iconFor(c.condition, c.is_day);
  return (
    <a class={`fd-card ${styles.wx}`} href="/weather" aria-label="Weather">
      <div class={styles.wxNow}>
        <Icon name={ic.name} class={styles.wxIcon} style={{ color: ic.color }} />
        <div class={styles.temp}>{Math.round(c.temp_c)}°</div>
        <div class={styles.wxText}>
          <b>{c.condition_text}</b>
          <br />
          Feels like {Math.round(c.feels_like_c)}°
        </div>
      </div>
      <div class={styles.hours}>
        {w.hours.map((h) => {
          const hi = iconFor(h.condition, h.is_day);
          return (
            <div key={h.time}>
              {hourOf(h.time)}
              <Icon name={hi.name} class={styles.hIcon} style={{ color: hi.color }} />
              <b>{Math.round(h.temp_c)}°</b>
            </div>
          );
        })}
      </div>
    </a>
  );
}

function Ring({ m }: { m: TodayChoreMember }) {
  const frac = m.total ? m.done / m.total : 0;
  return (
    <div style={personStyle(m.color)}>
      <div class={styles.ring}>
        <svg viewBox="0 0 62 62" aria-hidden="true">
          <circle class={styles.track} cx="31" cy="31" r="28" />
          <circle class={styles.arc} cx="31" cy="31" r="28" stroke-dasharray={RING} stroke-dashoffset={RING * (1 - frac)} />
        </svg>
        <Avatar member={m} class={styles.ringAv} />
      </div>
      <b>{m.name}</b>
      <small>
        {m.total ? `${m.done} of ${m.total}` : 'None today'}
        {m.balance !== null ? <span class={styles.bal}>★{m.balance}</span> : null}
      </small>
    </div>
  );
}

function Chores({ t }: { t: TodayResponse }) {
  return (
    <a class={`fd-card ${styles.chores}`} href="/chores">
      <h2>
        Chores <span>See all</span>
      </h2>
      <div class={styles.people}>
        {t.chores.members.map((m) => (
          <Ring key={m.id} m={m} />
        ))}
      </div>
    </a>
  );
}

function Memory({ t }: { t: TodayResponse }) {
  const m = t.on_this_day;
  if (!m) return null;
  return (
    <a class={`fd-card ${styles.memory}`} href="/photos" style={{ backgroundImage: `url("${m.photo.url}")` }}>
      <div>
        <div class={styles.mlabel}>{m.fallback ? 'Latest photo' : `On this day${m.year ? ` · ${m.year}` : ''}`}</div>
        {m.photo.caption ? <h3>{m.photo.caption}</h3> : null}
      </div>
    </a>
  );
}

function Loading({ cols }: { cols: 1 | 2 | 3 }) {
  const col = (cls: string, ...kids: ComponentChildren[]) => <div class={`${styles.col} ${cls}`}>{kids}</div>;
  const now = <Skeleton height={SKEL.now} radius={20} />;
  const tonight = <Skeleton class={styles.skelFill} height={SKEL.tonight} radius={20} />;
  const later = <Skeleton class={styles.skelFill} height={SKEL.later} radius={20} />;
  const chores = <Skeleton height={SKEL.chores} radius={20} />;
  const wx = <Skeleton height={SKEL.wx} radius={20} />;
  const photo = <Skeleton class={styles.skelFill} height={SKEL.photo} radius={20} />;
  return (
    <div class={`${styles.home} ${styles[`cols${cols}`]}`} aria-busy="true">
      {cols === 3 ? (
        <>
          {col(styles.colA, now, tonight)}
          {col(styles.colB, later)}
          {col(styles.colC, wx, chores, photo)}
        </>
      ) : cols === 2 ? (
        <>
          {col(styles.colA, now, tonight, chores)}
          {col(styles.colB, later, wx)}
        </>
      ) : (
        <>
          {now}
          {tonight}
          {later}
          {chores}
          {wx}
          {photo}
        </>
      )}
    </div>
  );
}
/** Skeleton heights = the loaded cards on the fixture day, so nothing jumps when data arrives. */
const SKEL = { now: 325, tonight: 310, later: 480, chores: 160, wx: 160, photo: 220 };

export default function Today() {
  void tick.value; // re-render every 30 s so "in 25 min" and the now-line move
  const cols = useColumns();
  const q = useQuery<TodayResponse>('/api/today');
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const t = q.data.value;
  const [tipGone, setTipGone] = useState(tipDismissed);
  // the home header: the wordmark (phones: in place of the title, with the weather pill; wide: beside the date, with the clock)
  usePageHeader({ fill: true, brand: true });
  if (!t) return q.error.value ? <p class={styles.empty}>Couldn’t load today. Retrying…</p> : <Loading cols={cols} />;
  const at = now();
  const hh = household.data.value;
  // a household with nothing planned yet sees the first-run card once (per device); it goes when dismissed
  const firstRun = t.now.kind === 'setup' && !tipGone;
  const now_ = (
    <>
      {firstRun ? (
        <FirstRunTip
          onDismiss={() => {
            rememberTipDismissed();
            setTipGone(true);
          }}
        />
      ) : null}
      <NowCard t={t} at={at} grow={t.tonight.collapsed} />
    </>
  );
  // when Now is "start cooking" it shows tonight's dish and Cook, so the Tonight card steps aside (no slim repeat)
  const tonight = t.tonight.collapsed ? null : <TonightCard t={t} household={hh} />;
  const later = <Later t={t} at={at} />;
  const chores = <Chores t={t} />;
  const wx = <Weather t={t} />;
  const photo = <Memory t={t} />;
  const birthday = <BirthdayToday t={t} />;
  return (
    <div class={`${styles.home} ${styles[`cols${cols}`]}`}>
      {cols === 3 ? (
        <>
          <div class={`${styles.col} ${styles.colA}`}>
            {birthday}
            {now_}
            {tonight}
          </div>
          <div class={`${styles.col} ${styles.colB}`}>{later}</div>
          <div class={`${styles.col} ${styles.colC}`}>
            {wx}
            {chores}
            {photo}
          </div>
        </>
      ) : cols === 2 ? (
        <>
          <div class={`${styles.col} ${styles.colA}`}>
            {birthday}
            {now_}
            {tonight}
            {chores}
          </div>
          <div class={`${styles.col} ${styles.colB}`}>
            {later}
            {wx}
          </div>
        </>
      ) : (
        <>
          {birthday}
          {now_}
          {tonight}
          {later}
          {chores}
          {wx}
          {photo}
        </>
      )}
    </div>
  );
}
