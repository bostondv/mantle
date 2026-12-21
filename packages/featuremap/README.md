# featuremap

A rough, portable standard for describing **what a web app does** as data, then driving tests, selective runs, quality scans and visual checks
from it. The map is checked against the code (routes, sheets, file ownership), so it cannot quietly go stale.

- **Core** (this package): format, selection, op runner, Playwright suite generator, CLI. No app imports. Needs `@playwright/test` from the host
  project (deliberately not a declared dependency, so a workspace install keeps it a dev dependency).
- **Adapter** (per project): a small object that says how to reach and drive that app (`src/types.ts`, `Adapter`).
- **Features** (per project): plain data, `Feature[]` (+ optional `Journey[]`). One source of truth: functional e2e, the quality harness and
  screenshots all read it. There are no hand-written per-area specs.

It is not an agent skill; agents (and people) read this file and run the CLI. Project instructions only point here.
The authoritative spec of the vocabulary is `src/types.ts` (every op and check has a doc comment); how each runs is `src/run.ts`.

## Format (`FEATUREMAP_VERSION = 1`)

A `Feature` is JSON-serialisable data (a TypeScript module may build it with helpers, but what it produces is data):

| field | meaning |
|---|---|
| `id` | `meals`, `meals.add-menu`: lower-case words joined by `-`, levels by `.`. The parent must exist. Unique. |
| `title`, `description` | what it is and does (1-2 lines) |
| `routes` | router patterns it covers, exactly as `adapter.routes()` lists them (`/lists/:id`) |
| `sheets` | sheet/dialog keys it covers, as `adapter.sheets()` lists them |
| `layouts` | adapter device names it exists on (default all) |
| `owns` | repo-relative globs of its source; a change to a matching file selects it under `--changed` |
| `reach` | ops from a signed-in start to the feature; the first is a `goto` |
| `states` | `Record<name, StateSpec>`; at least `default`. A state is a situation: `clock`, `scenario`, `session`, plus its own `reach`/`checks` |
| `checks` | assertions that hold in every state |
| `flows` | behaviours: named multi-step sequences of ops and checks (what hand-written specs used to be) |
| `scan` | `false` = the quality scans skip it (it only repeats its parent's surface) |

A `Flow` is `{ name, ops, state?, layouts?, cleanup?, timeout?, perf? }` (without `state` it runs in its feature's `default` state; `session` overrides the state's session). A state with `functional: false` gets no generated test of its own: it only sets up flows and, when `scan` allows, the quality scan. `ops` mixes steps and checks (their keys never collide). A flow with `perf`
is a **quality flow**: run by the quality harness, whose ops carry `perf` annotations (timings, budgets); the functional suite skips it.
A `Journey` is a top-level flow that composes other features' flows (`{ flow: 'meals.detail#remove' }`) and reach steps (`{ reach: 'lists' }`).

### Ops

**Target** (find an element, role/name based): one of `role | label | text | testId | css` (css is the last resort), plus `name` (substring, or `"/re/i"`),
`exact`, `nth` (-1 = last), `in` (scope), `has`, `hasNot`, `hasText` (content; use it for toasts/status regions, which have no name), `up` (go up N parents),
`visible`, `level`, `checked`, `pressed`, `expanded`, `selected`.

**Steps** (one key each): `goto`, `reload`, `back`, `tap`, `fill`, `select`, `focus`, `hover`, `press` (key or chord, optional `on`, `repeat`), `wait`, `sleep`,
`drag` (mouse or touch, `hold`, `end`), `pointer` (low-level down/move/up for exotic gestures), `scroll`, `viewport`, `offline`, `network` (delay, abort,
fulfil with a status, optionally until the next navigation, `off`), `upload`, `event` (DOM events such as a visualViewport resize), `api` (a call as the signed-in
session, response kept in a variable), `repeat` (over values), `read` / `measure` (a number or text from the screen into a variable, optionally polled),
`open` + `on` (a second browser page, its own session), `group` (several ops as one step), `flow` / `reach` (run another feature's flow or reach), `do` (an adapter-defined action).

**Checks:** `visible`, `notVisible`, `count` (`n` or `min`), `text`, `notText`, `url` (glob or `/re/`), `checked`, `unchecked`, `focused`, `enabled`, `inViewport`,
`attr`, `value`, `order`, `style`, `box` (size/font rules, `every`), `compare` (numbers with +/-, or text), `topmost`, `anyOf` (ops), `pageErrors`, `api` (poll an API response).

Every op may also carry `layouts: [...]` (run only on those devices), `timeout`, `undo: [ops]` (registered when the op succeeds, run in reverse when the flow ends,
errors ignored) and `perf`. Variables: `{tag}` (unique per run), `{device}`, the adapter's `vars(device)`, anything captured with `as`; `{x.field}`, `{n+1}`, `{day+3d}`.

## Selection (`src/select.ts`)

- Patterns are comma-separated ids. A pattern matches an id when its dot-segments match the first segments of the id: `meals` selects `meals` and every `meals.*`;
  `meals.add-*` selects `meals.add-menu` and its children; `*` inside a segment is a wildcard for that segment. No separate "area" concept; the dot hierarchy is it.
- `--changed`: files changed since the merge-base with `origin/main` (else `main`), plus staged, unstaged and untracked files. Features whose `owns` match are selected.
  A changed file matching the adapter's `sharedGlobs` (shell, UI package, data layer...) selects **all** features. Journeys follow the features they compose.
- Patterns and `--changed` together = the intersection. Neither = all.

## Adapter contract

```ts
{ name, devices, rootDir, routes(), sheets(), sharedGlobs, specGlobs?, defaultURL(), signIn(page, session, ctx), setState(page, spec, ctx),
  open(device, { baseURL }), validateState?(spec), vars?(device), actions?: Record<string, fn>, openPeer?() }
```

`devices` are layout names; in the generated suite the Playwright **project names must equal them** (share one device table). `setState(page, {})` must restore defaults
(called after every test). `actions` hold app-specific things (a DOM computation, an in-page probe, a cleanup helper) that the generic vocabulary should not learn:
`{ do: { name: 'area.thing', args, as } }`; an action returns a value (stored with `as`) or throws (an assertion).

## Generated suite (`src/suite.ts`)

`featureSuite({ test, features, journeys, adapter })` in a spec declares one test per selected feature state (reach + checks), one per flow (`<id> › <flow>`) and one per
journey, tagged `@feat:<id>` (+ `@journey:<id>`, and the `@feat` of every feature a journey composes). Selection comes from env: `FEATURE_IDS` (exact ids), or `FEATURES`
(patterns) / `FEATURES_CHANGED=1` + `FEATURES_CHANGED_FILES`. Errors read `[meals.add-menu#plan · phone] op 3/9 {"tap":{...}}: <why>`.

## Quality (the harness lives in the project, driven by the map)

`perf` annotations (`Perf`, interpreted by the project's runner through the `aroundOp` hook): kinds such as `tap` (time to the response on screen), `settle`, `usable`,
`bool` (a judged outcome, never throws), `window-begin/end` (layout shift, long tasks), `mark`/`elapsed`. Budgets are named, never inlined. Scans visit every feature's scanned
state. This repo: `e2e/quality/map.quality.ts`, `e2e/quality/lib/perf.ts`, quality flows in `e2e/features/perf.ts`.

## CLI (`src/bin.ts`, run with tsx; `--config <file>` or `FEATUREMAP_CONFIG`, a module default-exporting `{ adapter, features, journeys?, lint? }`)

```
featuremap list   [--feature meals,lists.*] [--changed] [--json]
featuremap select [--feature ..] [--changed]        selected ids, one per line
featuremap check                                    coverage and hygiene (exit 1 on any problem)
featuremap shot   <ids> [--state s,..] [--device d,..] [--out dir] [--url http://localhost:5173] [--steps]
```

`check` fails when: an id is malformed/duplicate/orphaned; a feature has no `default` state, no `owns` match, a `reach` not starting with `goto`, a bad op/layout/state, no flow
and no check beyond presence (visible/text/url only says it is on screen), or is tagged `todo`; a flow asserts nothing, uses an undefined variable, or references a flow,
feature, state or adapter action that does not exist; a route or sheet from the adapter is in no feature (or a feature names one that no longer exists); a project `lint` finds
something. `shot` opens the running app (never starts it), applies each state, runs the reach steps and saves `<out>/<id>--<state>--<device>.png` (`--steps` adds one per step).

## Using it in another project

1. Copy `packages/featuremap/`. 2. Write an adapter (about 100 lines: devices, sign-in, state hook, routes, sheets, shared globs, a few actions).
3. Write `Feature[]` data and a `featuremap.config.ts`. 4. Add `featureSuite` to a spec file and `featuremap check` to your fast checks.
