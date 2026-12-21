// What the frame's settings do on every screen (mounted once by App.tsx): the brightness dim, the sleep schedule and the
// idle stages (dim, screensaver, screen off). Phones and laptops get none of it (their screens are theirs).
//
// Idle stages, counted from the last touch / pointer / key (minutes in the device settings, 0 = never; defaults
// screensaver 1, dim 5, off 10). Cook mode (/recipes/:id/cook) holds them all off: hands are busy, the screen stays up.
//   screensaver  navigates to /screensaver (and back to where it was on the first touch)
//   dim        the brightness setting's own overlay, at most 25% (DIM_PERCENT), over the screensaver
//   off        FrameKiosk.sleepScreen() when the app has it (kiosk 1.1+: a real sleep, backlight off; a tap wakes it and
//              the app sends 'framewake'). Otherwise FrameKiosk.setBrightness(0) plus a black overlay. The window keeps FLAG_KEEP_SCREEN_ON, so Android never
//              sleeps and the touch screen stays live; a touch wakes it.
// While any stage is on, a full-screen overlay catches the first touch: it only wakes, it never clicks through.
import { useEffect, useRef, useState } from 'preact/hooks';
import { isFrame } from '../layout.ts';
import { current, navigate } from '../router.ts';
import { now, timezone } from '../clock.ts';
import { asleep, asleepAt, awakeUntil, deviceSettings, idle, idleAny, loadDeviceSettings, nextClockTime, scheduleAsleep } from './settings.ts';
import styles from './DeviceEffects.module.css';

/** A tap wakes a sleeping screen for this long. */
const WAKE_MS = 60_000;
/** How often the idle timer looks. */
const IDLE_CHECK_MS = 5_000;
/** The wake overlay stays this long after the waking touch, so its click does not land on the screen underneath. */
const GUARD_MS = 450;
/** The brightness setting (percent) while dimmed: the same overlay as the Settings slider. */
const DIM_PERCENT = 25;
const DEFAULTS = { saver: 1, dim: 5, off: 10 };
/** Screens that keep the frame awake while open. */
const HOLDS_AWAKE = /^\/recipes\/[^/]+\/cook$/;
const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel'] as const;

interface Kiosk {
  setBrightness(level: number): void;
  /** kiosk 1.1+: a real screen sleep; false when the app can't (its accessibility service is off) */
  sleepScreen?(): boolean;
  /** kiosk 1.1+: wakes the screen at this epoch ms (an alarm), e.g. when the sleep schedule ends */
  scheduleWake?(atMs: number): void;
}
/** The bridge of the frame app (apps/frame), when this page runs inside it. */
const kiosk = (): Kiosk | undefined => (window as Window & { FrameKiosk?: Kiosk }).FrameKiosk;

export function DeviceEffects() {
  const frame = isFrame();
  const settings = deviceSettings.value;
  const wakeUntil = awakeUntil.value;
  const state = idle.value;
  const away = idleAny.value;
  const sleeping = frame && scheduleAsleep.value;
  const [guard, setGuard] = useState(false);
  const last = useRef(Date.now());
  // where the screensaver took over from, so the first touch goes back there
  const returnTo = useRef<string | null>(null);

  useEffect(() => {
    if (!frame) return;
    loadDeviceSettings().catch(() => {
      /* the frame keeps its defaults until the next load */
    });
  }, [frame]);

  useEffect(() => {
    if (wakeUntil === 0) return;
    const t = setTimeout(() => {
      awakeUntil.value = 0;
    }, Math.max(0, wakeUntil - Date.now()));
    return () => clearTimeout(t);
  }, [wakeUntil]);

  const wake = () => {
    last.current = Date.now();
    if (idleAny.peek()) {
      idle.value = { dim: false, saver: false, off: false };
      if (returnTo.current !== null && current.peek().path === '/screensaver') navigate(returnTo.current, { replace: true });
      returnTo.current = null;
    }
    setGuard(true);
  };
  const wakeRef = useRef(wake);
  wakeRef.current = wake;

  useEffect(() => {
    if (!guard) return;
    const t = setTimeout(() => setGuard(false), GUARD_MS);
    return () => clearTimeout(t);
  }, [guard]);

  const dimMin = frame ? (settings?.dim_minutes ?? DEFAULTS.dim) : 0;
  const saverMin = frame ? (settings?.screensaver_minutes ?? DEFAULTS.saver) : 0;
  const offMin = frame ? (settings?.off_minutes ?? DEFAULTS.off) : 0;
  useEffect(() => {
    if (!frame) return;
    last.current = Date.now();
    const bump = (e: Event) => {
      if (idleAny.peek()) {
        // the overlay takes pointer touches; a key wakes here and goes no further
        if (e.type === 'keydown') {
          e.preventDefault();
          e.stopPropagation();
          wakeRef.current();
        }
        return;
      }
      last.current = Date.now();
    };
    for (const e of ACTIVITY) window.addEventListener(e, bump, { passive: false, capture: true });
    const check = () => {
      if (HOLDS_AWAKE.test(current.peek().path)) last.current = Date.now();
      const idleMs = Date.now() - last.current;
      const over = (min: number) => min > 0 && idleMs >= min * 60_000;
      const next = { dim: over(dimMin), saver: over(saverMin), off: over(offMin) };
      const prev = idle.peek();
      if (next.dim === prev.dim && next.saver === prev.saver && next.off === prev.off) return;
      idle.value = next;
      if (next.saver && !prev.saver && current.peek().path !== '/screensaver') {
        const m = current.peek();
        returnTo.current = m.path + (m.query.size > 0 ? `?${m.query}` : '');
        navigate('/screensaver');
      }
    };
    const t = setInterval(check, IDLE_CHECK_MS);
    return () => {
      clearInterval(t);
      for (const e of ACTIVITY) window.removeEventListener(e, bump, { capture: true });
      idle.value = { dim: false, saver: false, off: false };
    };
  }, [frame, dimMin, saverMin, offMin]);

  // Screen off and the sleep schedule: a real sleep when the app can (the black overlays below stay as the fallback).
  // For the schedule the app also sets an alarm that wakes the screen when the schedule ends.
  const wantSleep = sleeping || state.off;
  useEffect(() => {
    if (!frame || !wantSleep) return;
    try {
      const k = kiosk();
      if (sleeping && settings?.sleep_to) k?.scheduleWake?.(nextClockTime(now(), settings.sleep_to, timezone.peek()));
      k?.sleepScreen?.();
    } catch {
      /* older app: brightness 0 and the overlay */
    }
  }, [frame, wantSleep]);
  // The app says the screen woke (a tap, or the end-of-schedule alarm; the waking tap never reaches the page): leave
  // the idle stages, and inside the schedule stay up for WAKE_MS before sleeping again.
  useEffect(() => {
    if (!frame) return;
    const onWake = () => {
      if (asleepAt(now(), deviceSettings.peek(), timezone.peek())) awakeUntil.value = Date.now() + WAKE_MS;
      wakeRef.current();
    };
    window.addEventListener('framewake', onWake);
    return () => window.removeEventListener('framewake', onWake);
  }, [frame]);

  // The window brightness: dark when the schedule or the off stage says so, else the system level (dim is the overlay below).
  const level = sleeping || state.off ? 0 : -1;
  useEffect(() => {
    if (!frame) return;
    try {
      kiosk()?.setBrightness(level);
    } catch {
      /* no bridge: the overlays below stand in */
    }
  }, [frame, level]);

  const set = frame ? (settings?.brightness ?? 100) : 100;
  const brightness = state.dim && !state.off ? Math.min(set, DIM_PERCENT) : set;
  return (
    <>
      {brightness < 100 ? <div class={styles.dim} style={{ background: `rgba(30, 27, 24, ${(1 - brightness / 100).toFixed(2)})` }} aria-hidden="true" /> : null}
      {sleeping ? (
        <div
          class={styles.sleep}
          role="presentation"
          onPointerDown={() => {
            awakeUntil.value = Date.now() + WAKE_MS;
          }}
        />
      ) : null}
      {frame && (away || guard) ? (
        <div
          class={state.off ? `${styles.wake} ${styles.wakeOff}` : styles.wake}
          role="presentation"
          onPointerDown={(e) => {
            e.preventDefault();
            wake();
          }}
          onClick={(e) => e.stopPropagation()}
        />
      ) : null}
    </>
  );
}
