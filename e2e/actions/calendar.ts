import type { Page } from '@playwright/test';
import type { AdapterAction } from 'featuremap';

/**
 * Events on a day in the Month view. Phone: the selected day's list lists them all. Tablet: the grid shows a few bars a day
 * and a "+N more" link for the rest, so count both.
 */
async function monthTotal(page: Page, day: string): Promise<number> {
  const label = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  if ((page.viewportSize()?.width ?? 0) < 700) return page.getByRole('region', { name: label, exact: true }).getByRole('button').count();
  // Tablet: a week is one grid; each event bar spans its columns (style gridColumn "start / span n"), and a "+N" sits in the column of a full day.
  // A finger taps the day cell (bars are spans, "+N" a span); a mouse clicks bars (buttons) and "+N more" (a link).
  return page.getByRole('link', { name: label, exact: true }).evaluate((a) => {
    const week = a.closest('[style*="grid-template-rows"]')!;
    let cell: Element = a;
    while (cell.parentElement !== week) cell = cell.parentElement!;
    const col = Array.from(week.children).indexOf(cell) + 1;
    let n = 0;
    for (const el of Array.from(week.children)) {
      if (!(el as HTMLElement).style.gridRow) continue; // the day cells span every row; bars and "+N" sit in a lane's row
      const [start, span] = (el as HTMLElement).style.gridColumn.split('/').map((x) => parseInt(x.replace('span', ''), 10));
      const text = el.textContent ?? '';
      if (/^\+\d+/.test(text)) {
        if (start === col) n += parseInt(text.replace(/\D/g, ''), 10);
      } else if (start! <= col && col < start! + (span ?? 1)) n++;
    }
    return n;
  });
}

/**
 * `calendar.monthTotal` { day, equals?, min? }: the number of events on `day` in the open Month view (DOM maths, see above).
 * With `equals` (or `min`) it polls up to 10 s until the total is that (at least that) and fails otherwise. Returns the total.
 */
const monthTotalAction: AdapterAction = async ({ page, args }) => {
  const day = String(args.day);
  const equals = args.equals === undefined ? undefined : Number(args.equals);
  const min = args.min === undefined ? undefined : Number(args.min);
  const end = Date.now() + 10_000;
  let n = await monthTotal(page, day).catch(() => NaN);
  while ((equals !== undefined && n !== equals) || (min !== undefined && !(n >= min))) {
    if (Date.now() > end) throw new Error(`month total for ${day} is ${n}, wanted ${equals !== undefined ? `== ${equals}` : `>= ${min}`}`);
    await page.waitForTimeout(150);
    n = await monthTotal(page, day).catch(() => NaN);
  }
  return n;
};

/** `calendar.deleteTitled` { title, from?, to? }: deletes (every repeat of) the events with this exact title in the range (default: the week of the pinned today). For cleanup of events a flow made through the UI. */
const deleteTitledAction: AdapterAction = async ({ page, args, ctx }) => {
  const origin = new URL(ctx.baseURL).origin;
  const call = (method: string, path: string) => page.context().request.fetch(`${origin}${path}`, { method, headers: { origin, accept: 'application/json', 'content-type': 'application/json' }, data: method === 'GET' ? undefined : {} });
  const from = String(args.from ?? '2026-10-12');
  const to = String(args.to ?? '2026-10-18');
  const list = (await (await call('GET', `/api/calendar/events?from=${from}&to=${to}`)).json()) as { events: Array<{ id: string; title: string }> };
  for (const e of list.events.filter((x) => x.title === args.title)) await call('DELETE', `/api/calendar/events/${encodeURIComponent(e.id)}?scope=all`);
};

/** App-specific actions and assertions for the `calendar` area, used from feature data as { do: { name: 'calendar.<name>', args, as } }. Names must start with "calendar.". */
export const actions: Record<string, AdapterAction> = { 'calendar.monthTotal': monthTotalAction, 'calendar.deleteTitled': deleteTitledAction };
