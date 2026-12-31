# The quality bar

Fast, native and dependable on two targets: an iPhone with the app installed to the home screen (WebKit), and the wall frame (Chrome 106 WebView, 1280x800 landscape, weak SoC). Go deeper, not bigger: this document defines "good" in numbers, `npm run quality` measures it, and `e2e/quality/budgets.ts` is the only place a number changes.

## How the bar is enforced

The bar holds itself in four layers, so a new feature cannot quietly skip it.

| Layer | What | Where |
|---|---|---|
| 1. Budgets | Every number in this document | `e2e/quality/budgets.ts` (the only place a number changes) |
| 2. Feature map | What the harness scans and times: every feature's surface (`reach` + states) and the quality flows (journeys, resilience) in the feature map; `featuremap check` fails when a route or sheet is in no feature | `e2e/features/*.ts` (surfaces), `e2e/features/perf.ts` (quality flows), `npm run features -- check` |
| 3. Harness | Scans and quality flows, selected like e2e (`npm run quality -- --feature lists`, `--changed`) | `e2e/quality/map.quality.ts`, `e2e/quality/lib/perf.ts`; `npm run quality` exits non-zero when a hard budget is missed |
| 4. Gate | One command, run before every push to `main` | `npm run verify`, `.githooks/pre-push` |

**`npm run verify`** runs, in order and stopping at the first failure with a summary: typecheck, lint, features (the feature map check: routes and sheets vs features), boundary (`check:boundary -- --full`: the self-hosted typecheck, tests and build without apps/cloud), test, test:cloud, build-local, e2e (ports 5197 phone, 5196 tablet), quality (port 5198), build, size, check:dist, `npm audit --omit=dev --audit-level=high`. `-- --only e2e,quality` runs part of it; `-- --keep-going` runs every step for a full report. The tablet e2e project runs only wide-only and smoke tests, and timed journeys run on the frame profile only (phone-only journeys on the phone profiles). e2e is left out when no app code changed since the last deploy (version bumps, native shells, docs, unit tests), quality when no UI or speed-affecting code did (`scripts/lib/speed.ts`). When they run, both cover only the features affected by the files changed since the last deploy (`scripts/lib/select.ts`: feature `owns` plus importers; hand-written tests with no `@feat` tag always run; shared or unowned files run everything). `VERIFY_ALL=1` forces a full run.

**The push hook** (`.githooks/pre-push`, enabled by `npm install` through the `prepare` script, which sets `core.hooksPath`) runs the fast checks when the push updates `main` (typecheck, lint, features, `check:boundary`); the full `npm run verify` is run by hand before pushing runtime changes. Other branches and tags are not gated. `SKIP_VERIFY=1 git push` bypasses it and is for emergencies only (say why in the commit). Workers Builds cannot run browsers, so `ci:build` stays typecheck, test, test:cloud, build, size, check:dist: the hand-run `npm run verify` is the gate for everything a browser measures.

**Coverage is enforced, not remembered.** `npm run features -- check` (in `verify` and the pre-push hook) parses the route table in `packages/core/web/src/router.ts` and the keys of `sheetRegistry` in `packages/core/web/src/sheets.ts`. A route or sheet that is in no feature of `e2e/features/`, or a feature that names one that no longer exists, fails the check. A scanned feature is reached by its own `reach` steps, so a new screen or sheet is scanned the moment it has a feature.

**Flake policy.** The server is warmed before any test (`e2e/warm.ts`: the Worker must answer `/api/auth/me`, then the main API routes and pages are fetched), which removes the cold-start "fetch failed" on the first e2e test, and Playwright's `webServer` waits on `/api/auth/me` (a 401 only once workerd is serving) instead of the static `/signin`.
- Functional e2e: `retries: 0`. A flake is a bug to fix.
- Quality gate: `retries: 1` (override with `QUALITY_RETRIES`). Timings on a shared machine miss by a frame now and then (a 110 ms WebKit frame gap, a background task); a miss that does not repeat is noise, a miss that repeats fails. The budgets carry 25% headroom for it (raised 28 December 2026). Every retry is recorded: the console lists "Passed only on retry" with the first attempt's miss, and the results markdown has the same section, so a metric that keeps needing its retry is visible and gets fixed. Where one timing is known to be noisy it is sampled three times inside the test and judged on the median (`checkWindow` in `lib/steps.ts`; used by R1e, the slow-network skeleton checks). Every R1e sample is cold: a fresh browser context each time (empty HTTP cache, no service worker, CPU throttle re-applied), so the median is of first-open timings, not of warm reloads. `npm run quality:runs` measures with retries off (it reports, it does not gate).

Other places:

| What | Where |
|---|---|
| Baseline / trend with 3 runs, medians and ranges | `npm run quality:runs -- <label> 3` writes `docs/quality/results/<date>-<label>.{md,json}` |
| Latest audit | `docs/quality/results/` (baseline, large-data and time-zone runs; `*.details.json` lists every offending element) |
| Checklist for a new screen or feature | `.claude/skills/quality-pass/SKILL.md` |

Rules for keeping it true as the app evolves:

1. Changing a budget needs a sentence in the commit explaining why. Loosening a budget is a product decision, not a test fix.
2. A new screen or sheet gets a feature in `e2e/features/<area>.ts` in the same change (the check enforces it; set `scan: false` only when it just repeats its parent's surface); a new core journey is a flow with `perf` annotations in `e2e/features/perf.ts` (a `J<n>`) with its budgets named in `budgets.ts`.
3. Run `npm run verify` before pushing to `main` (the hook does). While iterating, run one profile or test: `npm run quality -- --feature meals --project phone`.
4. Every finding fixed gets its check promoted from "recorded" to "hard" if it was only recorded, and its row in `findings.md` updated.

## Profiles

| Profile | Engine | Viewport | Throttling | Stands in for |
|---|---|---|---|---|
| `phone` | WebKit (Playwright) | 390x844, touch, iPhone 13 UA | none (WebKit cannot be throttled) | installed iOS PWA |
| `phone-throttled` | Chromium | 390x844, mobile emulation | CPU 4x; Slow 4G (1.6 Mbps, 150 ms RTT) on cold start | a mid-range phone on mobile data |
| `frame` | Chromium, paired frame session | 1280x800 landscape | CPU 4x (`QUALITY_FRAME_CPU`) | the frame: Chrome 106 WebView on an RK312x |

The target is the production build of the local environment (`vite preview`: minified, split, hashed, service worker on). The dev server is not comparable (unbundled modules). The Worker is warmed before any timing.

What each engine can measure:

| Signal | Chromium | WebKit |
|---|---|---|
| Layout shift | `layout-shift` entries (the real CLS) | not available: per-frame position tracking proxy (outermost moving element, area x distance, shifts within 500 ms of an input excluded). Flagged "WebKit proxy" in results |
| Long tasks | `longtask` API | not available: longest gap between animation frames stands in |
| Longest frame gap | yes | yes |
| Tap to response | in-page: click/Enter event timestamp to the first frame that shows the expected change (double rAF) | same |
| Settle | in-page: expected element present, no skeleton / spinner / progress, no entrance animation running (+2 frames) | same |
| FCP / LCP | yes | FCP, LCP (recent Safari) |
| CPU / network throttling | CDP | no: WebKit is unthrottled, so it flatters slow devices |
| Service worker requests through `page.route` | yes | no: deploy checks run with the service worker blocked |

## Universal targets

| Target | Budget | Applies to |
|---|---|---|
| Tap to visual response | < 125 ms, < 156 ms on `frame` (from the click/Enter event to the frame that shows the result) | every journey step; optimistic writes must meet it without the network |
| Tap to next frame | < 125 ms | main thread is free after any tap |
| Route settled (chunk + data) | < 375 ms (+ 150 ms tolerance) | routes |
| Sheet or menu settled | < 375 ms, no tolerance (entrance 180 ms, chunks preloaded); the + menu then a sheet on phones < 450 ms | sheets, menus |
| Cold start to Today usable | < 3.125 s on `phone-throttled` (empty cache, Slow 4G, CPU 4x); same number on `frame` (CPU 4x) | Today |
| Warm start (service worker cache) | < 1.25 s | Today |
| CLS | <= 0.01 per journey | all |
| Longest long task / frame gap | <= 125 ms / <= 156 ms | all |
| Sideways page overflow | <= 1 px | every main screen, every profile |
| Touch targets (every profile, frame included) | >= 44x44 CSS px, effective hit area (the one `::after` rule in `components.css` counts: every button, `[role=button]`, `.fd-btn`, `.fd-ibtn` and `.fd-hit` is at least `--hit` square), inline text links excluded. Rows packed closer than `--hit` need real height (`min-height: var(--hit)`); compact controls side by side need `--hit` minus their size between them | every interactive element on every screen and sheet |
| Inputs (touch) | font-size >= 16 px (iOS zooms the page on focus below that): one rule in `components.css` (`--input-fs`, `!important`, phones and coarse pointers) guarantees it, so a module cannot undercut it | every text field |
| Uncaught page errors | 0 | every test |

## One styling for every device

The wall frame (1280x800) gets no type scale or touch styling of its own: styling follows the viewport only, so the frame looks and behaves like a tablet or laptop of the same size. `html[data-device='frame']` exists for behaviour only (idle stages, update reloads, "Who's adding?", the recipe QR code, the kiosk bridge) and no CSS may select it. Type is one scale (`--fs-*` in `packages/ui/src/tokens.css`). Touch targets are one standard minimum everywhere: **44 x 44 CSS px** (WCAG 2.5.5, Apple HIG) through the one `::after` mechanism (`--hit-min` 44, `--hit-lg` 48 for primary controls). Where a layout packs controls too tightly for 44 px each (Month's 18 px event bars), a finger (`pointer: coarse`: phone, tablet, frame alike) taps the whole day cell and the bars are display only; a mouse still clicks each bar. Compact chips are 44 px tall at 701 px and wider. The `frame` quality profile stays (it is a real device) and is judged by the same rules as the others.

## Journeys

Each journey runs on `phone`, `phone-throttled` and `frame`, drives the real UI as a person does, and records the metrics named. "Window" = layout shift, longest task and frame gap over the whole journey.

### J1 Check Today
1. Cold open `/` (empty cache). 2. Today usable. 3. Reload (warm). 4. Go Today > Calendar > Today via the tab bar / rail. 5. Scroll down and back.
Targets: cold start < 3.125 s, warm < 1.25 s, route settle < 375 ms, window clean. Also records FCP and LCP.

### J2 Add and tick a list item
1. Today > Lists. 2. Type "item" in the add field, Enter. 3. Tick it. 4. Clear checked.
Targets: route settle < 375 ms; add, tick and clear each show their result in < 125 ms (optimistic); window clean (the real row replacing the optimistic row must not jump).

### J3 Plan a meal and move it
1. Today > Meals. 2. Add… on an empty day, for dinner (popover on wide, bottom sheet on phone: Recipe, Note, Leftovers, Eat out). 3. Recipe opens Recipes in pick mode; search, pick a recipe; back on Meals with the slot filled. 4. Drag it to Tuesday. 5. Remove it.
Targets: menu settle < 375 ms; picking and removing respond < 125 ms (slot fills, slot empties); the drop's time is recorded; window clean (the menu must not resize when it opens).

### J4 Import a recipe from a link
1. Today > Recipes. 2. + > Recipe (Add a recipe sheet). 3. Paste a link, Import (overlay). 4. Review screen, fix title, Save recipe. 5. Recipe page.
Targets: sheet settle < 375 ms, Import shows the overlay < 125 ms, save lands on the recipe < 1.5 s, window clean. The import's own server time is recorded, not budgeted (it depends on the target site).

### J5 Add a calendar event
1. + menu. 2. Event. 3. Title and times. 4. Save. 5. Event on Today. 6. Calendar week shows it.
Targets: menu and sheet settle < 375 ms, Save closes the sheet < 125 ms, window clean.

### J6 Edit a recipe
1. Recipes, search, open it. 2. Edit (full sheet). 3. Change the title. 4. Save.
Targets: recipe and Edit settle < 375 ms, Save closes the sheet and shows the new title < 125 ms, window clean.

### J7 Indent a task by drag
1. A to-do list with subtasks. 2. Lift Stamps over Wrapping paper and slide right. 3. Let go.
Targets: the drop shows the task as a subtask ("0 of 1" on the parent) in < 125 ms (optimistic, before the server answers); window clean. Measured medians on the first run: 10-19 ms.

### J8 Add a subtask from the task
1. Open Mom (sheet on phone, docked pane on wide). 2. Type a subtask, Enter. 3. Type a second one, Enter (the field stays focused).
Targets: each add shows its row and the new count in < 125 ms; window clean. First run: 11-26 ms.

## Scans (every screen and sheet)

One scan test per area (`S <area>: every surface`) reaches every feature's scanned states (the `default` state of each feature unless `scan: false`, plus states marked `scan: true`) with the feature's own `reach` steps (a sheet is scanned open, a screen loaded). Rows are labelled `Scan: <feature id>` with the state as the step. Each is checked for touch targets, input font size (phone), sideways overflow and, as information, sideways scrollers.

## Survives (resilience)

| Check | Pass condition |
|---|---|
| R1 slow network (API +800 ms) | optimistic adds still < 125 ms and the field stays usable for a second add; Save shows it is working (sheet closes or a busy button) and finishes within one round trip + 750 ms; a screen opened for the first time shows a skeleton (not blank) with CLS <= 0.01 as it fills; cold start paints the shell (first frame) within 625 ms even when the first API calls take 800 ms |
| R2 offline | a failed add says so and keeps what was typed; opening the app with no connection shows the app with an offline message (not the browser's error page) |
| R3 deploy mid-session (hard in Chromium; WebKit is informational: Playwright WebKit keeps a failed module fetch across a same-URL reload) | a lazy screen chunk that 404s (or answers with HTML) recovers without the person doing anything, or shows a clear Reload that works; a sheet chunk that fails says so and leaves no stuck progress bar (R3c runs on its own fresh page: the app preloads sheet code, and a chunk the page already holds is served from cache and never reaches the test's 404 route) |
| R4 two devices | an edit on device A shows on B within 2.5 s of B returning to the app; B acting on something A deleted does not crash and settles after refresh; simultaneous adds both survive; simultaneous edits converge (last write wins) |
