/**
 * In-page measurement probe, injected with page.addInitScript before any app code runs. It exposes window.__q:
 *
 *   layout shifts   PerformanceObserver('layout-shift') where supported (Chromium). WebKit has no such entry type, so a
 *                   proxy runs on every frame: elements (outermost mover only) whose page position moves without a scroll, summed as
 *                   (moved area / viewport area) x (distance / viewport side), like the real metric. `clsKind` says which.
 *   long tasks      PerformanceObserver('longtask') (Chromium). Both engines also record the longest gap between animation
 *                   frames (`maxFrameGap`) while the probe is armed, which is what a person sees as a stutter.
 *   tap -> response `arm(predicateSource)` records the next click's timeStamp, then polls frames until the predicate holds
 *                   and one more frame has painted (double rAF). `tapToPaint` = click -> first frame after it,
 *                   `tapToResult` = click -> frame showing the predicate.
 *   settle          `settled()` is true when no skeleton/spinner/progress is shown and no non-decorative animation runs.
 *
 * Everything is in plain JS inside one function so it can be stringified.
 */
export function probeSource(): string {
  return `(${probe.toString()})()`;
}

function probe() {
  const w = window as unknown as { __q?: unknown };
  if (w.__q) return;
  const now = () => performance.now();
  const q = {
    shifts: [] as Array<{ v: number; t: number; where: string }>,
    clsProxy: 0,
    clsKind: 'none' as 'layout-shift' | 'proxy' | 'none',
    longTasks: [] as Array<{ d: number; t: number }>,
    maxFrameGap: 0,
    armed: true,
    paints: {} as Record<string, number>,
    lcp: 0,
    events: [] as Array<{ name: string; d: number; t: number }>,
    taps: [] as Array<{ t0: number; paint: number; result: number | null; ok: boolean }>,
    usable: 0,
    rendered: 0,
    pending: null as null | { pred: () => boolean },
    reset() {
      q.shifts = [];
      q.clsProxy = 0;
      q.longTasks = [];
      q.maxFrameGap = 0;
      q.events = [];
      q.taps = [];
      q.armed = true;
    },
    snapshot() {
      const clsReal = q.shifts.reduce((a, s) => a + s.v, 0);
      return {
        cls: q.clsKind === 'layout-shift' ? clsReal : q.clsProxy,
        clsKind: q.clsKind,
        topShifts: q.shifts.slice().sort((a, b) => b.v - a.v).slice(0, 3),
        proxyShifts: proxyLog.slice(0, 5),
        longTask: q.longTasks.reduce((m, t) => Math.max(m, t.d), 0),
        longTaskCount: q.longTasks.length,
        hasLongTaskApi: hasLongTask,
        maxFrameGap: q.maxFrameGap,
        slowEvents: q.events.slice().sort((a, b) => b.d - a.d).slice(0, 3),
        taps: q.taps,
        paints: q.paints,
        lcp: q.lcp,
        usable: q.usable,
        rendered: q.rendered,
      };
    },
    /** Arms the next click/Enter: after it, polls until pred() is true and painted. (A function, not source: the app's CSP forbids eval.) */
    arm(pred: () => boolean) {
      q.pending = { pred };
    },
    /** True when nothing is loading or animating (decorative shimmer on a ::after is ignored). */
    settled() {
      if (document.querySelector('.fd-skel,[aria-busy="true"],[role="progressbar"],.fd-spinner')) return false;
      return !document.getAnimations().some((a) => {
        if (a.playState !== 'running') return false;
        const eff = a.effect as KeyframeEffect | null;
        if (eff && eff.pseudoElement) return false;
        const t = eff && (eff.target as Element | null);
        // infinite animations are decoration (spinner, shimmer)
        const timing = eff && eff.getComputedTiming();
        if (timing && timing.iterations === Infinity) return false;
        return !!t;
      });
    },
  };
  w.__q = q;

  // ---- observers -------------------------------------------------------------------------------------
  const supported = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] }).supportedEntryTypes ?? [];
  const hasLongTask = supported.includes('longtask');
  const observe = (type: string, cb: (e: PerformanceEntry[]) => void, extra: Record<string, unknown> = {}) => {
    try {
      if (!supported.includes(type)) return false;
      new PerformanceObserver((l) => cb(l.getEntries())).observe({ type, buffered: true, ...extra } as PerformanceObserverInit);
      return true;
    } catch {
      return false;
    }
  };
  if (observe('layout-shift', (es) => {
    for (const e of es as unknown as Array<{ hadRecentInput: boolean; value: number; startTime: number; sources?: Array<{ node?: Node }> }>) {
      if (e.hadRecentInput || !q.armed) continue;
      const n = e.sources && e.sources[0] && (e.sources[0].node as Element | undefined);
      q.shifts.push({ v: e.value, t: e.startTime, where: n && n.nodeType === 1 ? (n.tagName.toLowerCase() + (n.className && typeof n.className === 'string' ? '.' + n.className.split(' ')[0] : '')) : '?' });
    }
  })) q.clsKind = 'layout-shift';
  else q.clsKind = 'proxy';
  observe('longtask', (es) => {
    for (const e of es) if (q.armed) q.longTasks.push({ d: e.duration, t: e.startTime });
  });
  observe('paint', (es) => {
    for (const e of es) q.paints[e.name] = e.startTime;
  });
  observe('largest-contentful-paint', (es) => {
    for (const e of es) q.lcp = e.startTime;
  });
  observe(
    'event',
    (es) => {
      for (const e of es) if (e.duration >= 50 && q.armed) q.events.push({ name: e.name, d: e.duration, t: e.startTime });
    },
    { durationThreshold: 40 },
  );

  // ---- tap -> response -------------------------------------------------------------------------------
  const onTap = (ev: Event) => {
      if (ev.type === 'keydown' && (ev as KeyboardEvent).key !== 'Enter') return;
      const p = q.pending;
      if (!p) return;
      q.pending = null;
      const rec = { t0: (ev as Event).timeStamp, paint: 0, result: null as number | null, ok: false };
      q.taps.push(rec);
      const pred = p.pred;
      const check = () => {
        let ok = false;
        try {
          ok = !!pred();
        } catch {
          ok = false;
        }
        return ok;
      };
      let first = true;
      const tick = () => {
        // runs before the next paint; the frame after this callback is when the DOM we see here is on screen
        requestAnimationFrame(() => {
          const t = now();
          if (first) {
            rec.paint = t - rec.t0;
            first = false;
          }
          if (rec.result == null && check()) {
            rec.result = t - rec.t0;
            rec.ok = true;
          }
          if (rec.result == null && t - rec.t0 < 8000) tick();
        });
      };
      // the handler's synchronous work and microtasks have run by the time this fires
      tick();
  };
  document.addEventListener('click', onTap, true);
  document.addEventListener('keydown', onTap, true);

  // ---- per-frame: gaps and (WebKit) layout-stability proxy -------------------------------------------
  const proxyLog: Array<{ v: number; where: string }> = [];
  let last = 0;
  let lastInput = -1e9;
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'click']) document.addEventListener(type, () => { lastInput = now(); }, true);
  let prevScroll = window.scrollY;
  let prevPos = new Map<Element, number>();
  const useProxy = q.clsKind === 'proxy';
  const vw = () => window.innerWidth;
  const vh = () => window.innerHeight;
  const sample = (): Map<Element, number> => {
    const m = new Map<Element, number>();
    const root = document.getElementById('main');
    if (!root) return m;
    const els = root.querySelectorAll('*');
    let n = 0;
    for (let i = 0; i < els.length && n < 700; i++) {
      const el = els[i]!;
      if (el.closest('dialog')) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > vh() || r.right < 0 || r.left > vw()) continue;
      // pack x,y into one number (rounded to px) for cheap comparison
      m.set(el, Math.round(r.top) * 100000 + Math.round(r.left));
      n++;
    }
    return m;
  };
  const frame = (t: number) => {
    if (last && q.armed) q.maxFrameGap = Math.max(q.maxFrameGap, t - last);
    last = t;
    if (useProxy && q.armed) {
      const sy = window.scrollY;
      const cur = sample();
      if (sy === prevScroll && prevPos.size && now() - lastInput > 500) {
        let score = 0;
        let worst = '';
        let worstV = 0;
        cur.forEach((pos, el) => {
          const before = prevPos.get(el);
          if (before == null || before === pos) return;
          const dy = Math.abs(Math.floor(pos / 100000) - Math.floor(before / 100000));
          const dx = Math.abs((pos % 100000) - (before % 100000));
          if (dy + dx < 3) return;
          // count the outermost mover only: a child that moved with its parent is the same shift
          const par = el.parentElement;
          const pp = par ? prevPos.get(par) : undefined;
          const pc = par ? cur.get(par) : undefined;
          if (pp != null && pc != null && pp !== pc && pc - pp === pos - before) return;
          const r = el.getBoundingClientRect();
          const area = (Math.min(r.width, vw()) * Math.min(r.height, vh())) / (vw() * vh());
          const v = area * (Math.max(dx / vw(), dy / vh()));
          score += v;
          if (v > worstV) {
            worstV = v;
            worst = el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ')[0] : '');
          }
        });
        if (score > 0) {
          // a shift in the frame right after a tap is a response, not a surprise
          q.clsProxy += score;
          proxyLog.push({ v: score, where: worst });
        }
      }
      prevScroll = sy;
      prevPos = cur;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // ---- "usable": shell mounted, content in, nothing loading, stable for 2 frames ----------------------
  let stable = 0;
  const usableLoop = () => {
    const appEl = document.getElementById('app');
    if (!q.rendered && appEl && appEl.childElementCount > 0) q.rendered = now();
    const main = document.getElementById('main');
    const ok = !!main && (main.textContent ?? '').trim().length > 40 && q.settled();
    stable = ok ? stable + 1 : 0;
    if (stable >= 2 && !q.usable) {
      q.usable = now();
      return;
    }
    requestAnimationFrame(usableLoop);
  };
  requestAnimationFrame(usableLoop);
}
