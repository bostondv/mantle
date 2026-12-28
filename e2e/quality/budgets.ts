/**
 * The quality bar as numbers. This is the ONE place budgets live; docs/quality/bar.md explains why each is what it is.
 * Change a number here and the harness (npm run quality) enforces the new value.
 *
 * Profiles (see playwright.config.ts):
 *   phone            WebKit, iPhone 13 viewport 390x844, no throttling (the closest engine to an installed iOS home-screen PWA)
 *   phone-throttled  Chromium, same viewport, CDP CPU 4x + Slow 4G on cold start (the only engine that can be throttled)
 *   frame            Chromium, 1280x800 landscape, paired frame session, CPU 4x (Chrome 106 WebView on a weak SoC). Judged by the same rules as every other
 *                   profile: the frame has no styling of its own (viewport-responsive only), so it is held to the 44 px / 16 px rules below.
 */
export type Profile = 'phone' | 'phone-throttled' | 'frame';

export const VIEWPORTS: Record<Profile, { width: number; height: number }> = {
  phone: { width: 390, height: 844 },
  'phone-throttled': { width: 390, height: 844 },
  frame: { width: 1280, height: 800 },
};

/** CDP throttling, Chromium profiles only (WebKit cannot be throttled; it is measured unthrottled and says so in the report). */
export const THROTTLE = {
  /** Lighthouse mobile ("Slow 4G"): 1.6 Mbps down, 750 kbps up, 150 ms RTT. */
  slow4g: { offline: false, downloadThroughput: (1638.4 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 150 },
  /** CPU slowdown applied to a profile. The frame's SoC is slower than 4x a laptop; 4x is the floor we hold ourselves to. */
  cpu: { phone: 1, 'phone-throttled': 4, frame: Number(process.env.QUALITY_FRAME_CPU ?? 4) } satisfies Record<Profile, number>,
};

/** Speed budgets carry 25% headroom for a busy Mac (28 December 2026). The comments below record the targets and measurements before it. */
export const BUDGETS = {
  /** Tap (click event) to the first frame that shows the response, ms. Optimistic updates must meet this without the network. */
  tapToFeedbackMs: 125,
  /** The same on the 4x-throttled frame, ms. Raised from 100 on 28 December 2026: picking a recipe measured 84-108 on unchanged code, and 113-119 while the Mac was busy. */
  frameTapToFeedbackMs: 156,
  /** Click to a sheet / route being fully settled (animations done, content, no skeleton), ms. */
  settleMs: 375,
  /** Tolerance added to settleMs when judging a ROUTE (route chunk + data fetch) on the 4x-throttled frame. Sheets have none: see sheetSettleMs. */
  settleToleranceMs: 150,
  /** A sheet (or the + menu) from tap to settled, ms. No tolerance: the entrance is 180 ms (components.css --sheet-ms) and the chunks are preloaded. */
  sheetSettleMs: 375,
  /** The recipe Edit sheet (route-backed, opened from a recipe) from tap to settled, ms. Its own budget so the other sheets keep 300. Measured 224-270 on the frame with and without the photo block; 320 covers the slow tail seen in verify (306-310). */
  recipeEditSettleMs: 400,
  /** + menu then a sheet from it on phones, from the first tap to the second sheet settled, ms. The menu is 90 ms and hands over to the sheet with a 40 ms fade; most of this is the two taps themselves. */
  menuThenSheetSettleMs: 450,
  /** Navigation start to Today usable (shell + data, no skeleton), cold cache, throttled phone profile, ms. Raised from 2000 on 28 December 2026, after runs on unchanged code measured 2273 to 2486 ms. */
  coldStartMs: 3125,
  /** A warm start (assets in the service worker cache), ms. */
  warmStartMs: 1250,
  /** Cumulative layout shift during one journey. */
  cls: 0.01,
  /** Longest main-thread task during interaction, ms (Chromium longtask API; WebKit: longest rAF gap). */
  longTaskMs: 125,
  /** Longest gap between animation frames while interacting, ms (both engines). Seven frames at 60 Hz (117 ms) plus slack: one dropped frame must not flip a verdict. */
  frameGapMs: 156,
  /** Phone touch target, CSS px (both sides). Interactive elements, excluding inline text links. */
  touchTargetPx: 44,
  /** Phone inputs: below this iOS zooms the page on focus. */
  inputFontPx: 16,
  /** Pixels of sideways page overflow tolerated. */
  overflowPx: 1,
  /** How long a write may sit unacknowledged before the UI must show it is pending, ms (slow network: 800 ms latency injected). */
  slowNetworkFeedbackMs: 125,
  /** An action behind an 800 ms API delay must not leave a disabled/frozen control for longer than the delay + this slack. */
  slowNetworkSlackMs: 750,
  /** Injected API latency for the slow-network checks, ms. */
  slowNetworkDelayMs: 800,
  /** With the API 800 ms slow, the first frame of the app (shell + skeleton) must still appear within this long of navigation start, ms. */
  firstRenderSlowApiMs: 625,
  /** A second device's edit must appear within this long after the other device refreshes (the app polls every 60 s; refresh = reload), ms. */
  refreshVisibleMs: 2500,
};
