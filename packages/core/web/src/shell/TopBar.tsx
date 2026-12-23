import { Icon, IconButton, Wordmark } from '@fd/ui';
import { useEffect, useRef } from 'preact/hooks';
import type { WeatherCondition, WeatherResponse } from '@fd/shared';
import { tick } from '../clock.ts';
import { useQuery } from '../data.ts';
import { booted, useLayout } from '../layout.ts';
import { current } from '../router.ts';
import { clockParts, longDate } from './format.ts';
import { pageHeader, quietScroll, type PhoneAction } from './header.ts';
import { TITLES } from './nav.ts';
import styles from './shell.module.css';

/** The icon's colour is a system token (tokens.css), so the weather reads the same on every screen. */
const WX_ICON: Record<WeatherCondition, [string, string]> = {
  sun: ['sun', 'var(--warn)'], partly: ['cloud-sun', 'var(--warn)'], cloud: ['cloud', 'var(--mute)'], rain: ['cloud-rain', 'var(--rain)'],
  night: ['moon-star', 'var(--plum)'], storm: ['cloud-lightning', 'var(--plum)'], snow: ['snowflake', 'var(--rain)'], fog: ['cloud-fog', 'var(--mute)'],
};

/** Weather condition icon (Lucide) tinted per condition. Used by the top bar chip; reuse on Today/Weather. */
export function weatherIcon(c: WeatherCondition): { name: string; color: string } {
  const [name, color] = WX_ICON[c] ?? WX_ICON.cloud;
  return { name, color };
}

/**
 * Temperature chip linking to /weather. Renders nothing until /api/weather answers (and nothing if it errors). `compact` is the
 * phone's home pill: icon and temperature only.
 */
function WeatherChip({ compact }: { compact?: boolean }) {
  const q = useQuery<WeatherResponse>('/api/weather');
  const w = q.data.value;
  if (!w) return null;
  const { name, color } = weatherIcon(w.current.condition);
  const today = w.daily[0];
  return (
    <a class={compact ? styles.wxPill : styles.wxChip} href="/weather" aria-label={`Weather: ${Math.round(w.current.temp_c)} degrees, ${w.current.condition_text}`}>
      <Icon name={name} style={{ color }} />
      {Math.round(w.current.temp_c)}°
      {!compact && today ? <span>H {Math.round(today.high_c)} · L {Math.round(today.low_c)}</span> : null}
    </a>
  );
}

/** App clock (server-adjusted), updates with the 30 s tick. A terracotta dot marks it as live. */
function Clock() {
  void tick.value;
  const { time, period } = clockParts();
  // hidden (but laid out) until the app clock is known, so the bar does not shift when it appears
  return (
    <div class={styles.clock} style={booted.value ? undefined : { visibility: 'hidden' }}>
      <i class={styles.clockDot} aria-hidden="true" />
      {time}
      <span>{period}</span>
    </div>
  );
}

/**
 * Phone only: scrolling down past the bar collapses it to its leading button (`data-collapsed`, styled in
 * shell.module.css); scrolling up a little, or reaching the top, brings it back. scrollY is clamped to the document so
 * iOS rubber-banding never counts, and nothing changes while the keyboard is up.
 */
function useCollapsingBar(ref: { current: HTMLElement | null }, enabled: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    let last = 0;
    let run = 0; // signed distance travelled in the current direction
    let frame = 0;
    const set = (collapsed: boolean) => {
      if (collapsed) el.setAttribute('data-collapsed', '');
      else el.removeAttribute('data-collapsed');
    };
    const read = () => {
      frame = 0;
      if (document.documentElement.classList.contains('kb-open')) return;
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      const y = Math.min(Math.max(window.scrollY, 0), max);
      const dy = y - last;
      last = y;
      if (performance.now() < quietScroll.until) {
        run = 0;
        set(false); // a jump the screen made (arrival, a Today button) shows the bar, it does not hide it
        return;
      }
      if (y <= 8) {
        run = 0;
        set(false);
        return;
      }
      if (dy === 0) return;
      run = Math.sign(run) === Math.sign(dy) ? run + dy : dy;
      if (run > 0 && y > el.offsetHeight && run > 4) set(true);
      else if (run < -8) set(false);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    last = window.scrollY;
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) cancelAnimationFrame(frame);
      set(false);
    };
  }, [enabled]);
}

/** A trailing icon button of the phone top bar, with an optional "filter active" dot. */
function PhoneActionButton({ a }: { a: PhoneAction }) {
  return (
    <span class={styles.act}>
      <IconButton
        icon={a.icon}
        size="sm"
        aria-label={a.badge ? `${a.label} (active)` : a.label}
        aria-haspopup={a.haspopup}
        href={a.href}
        loading={a.loading}
        onClick={a.onClick}
      />
      {a.badge ? <i class={styles.actDot} aria-hidden="true" /> : null}
    </span>
  );
}

/**
 * Top bar. Wide: title, screen actions, weather chip, clock; on Today the date is followed by the wordmark. Phone: menu or
 * back button, then the title (Today: the wordmark), and the trailing actions: on Today the weather pill, else up to two
 * icon buttons from `phoneActions`.
 */
export function TopBar() {
  const layout = useLayout();
  const wide = layout === 'wide';
  const m = current.value;
  const h = pageHeader.value;
  const bar = useRef<HTMLElement>(null);
  useCollapsingBar(bar, !wide);
  const nav = m.route?.nav;
  const title = !booted.value && h.title === undefined ? '' : h.title ?? (nav === 'today' ? longDate() : m.path === '/menu' ? 'Menu' : nav ? (TITLES[nav] ?? '') : '');
  const brand = h.brand === true;
  // the phone home header is the wordmark; its h1 keeps the screen's name for screen readers only
  const phoneBrand = brand && !wide;
  return (
    <header class={styles.topbar} ref={bar}>
      {!wide ? (
        h.back ? (
          <IconButton icon="chevron-left" aria-label="Back" size="sm" href={h.back} />
        ) : (
          <IconButton icon="menu" aria-label="Menu" size="sm" href="/menu" />
        )
      ) : null}
      <h1 class={phoneBrand ? styles.srTitle : undefined}>
        {phoneBrand ? (TITLES[nav ?? ''] ?? title) : title}
        {h.sub && !phoneBrand ? <small>{h.sub}</small> : null}
      </h1>
      {phoneBrand ? <Wordmark class={styles.brandMark} height={22} /> : null}
      {brand && wide ? (
        <>
          <span class={styles.sep} aria-hidden="true" />
          <Wordmark class={styles.mark} height={21} />
        </>
      ) : null}
      {wide ? h.actions : null}
      <div class={styles.grow} />
      {!wide && (brand || h.phoneActions?.length) ? (
        <div class={styles.phoneActs}>
          {brand ? <WeatherChip compact /> : null}
          {h.phoneActions?.slice(0, 2).map((a) => (
            <PhoneActionButton key={a.icon + a.label} a={a} />
          ))}
        </div>
      ) : null}
      {wide && nav !== 'today' ? <WeatherChip /> : null}
      {wide ? <Clock /> : null}
    </header>
  );
}
