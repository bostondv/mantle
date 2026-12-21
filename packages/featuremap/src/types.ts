import type { Page } from '@playwright/test';

/** Bump when the data format changes incompatibly. Features files may state the version they were written for. */
export const FEATUREMAP_VERSION = 1;

/**
 * How to find an element, role/name based (the way a person or a screen reader finds it). One of
 * role | label | text | testId | css (css is the last resort: a data attribute, a canvas). `name` narrows a role/label/text match: a plain
 * string is a case-insensitive substring unless `exact`; "/re/flags" is a regular expression. `nth` picks the nth match (0 = first)
 * when one element is wanted; operations that act on many (`count`, `box` with `every`, `order`) use all matches.
 * Narrowing: `in` (inside another target), `has` (contains another target), `hasText`, `hasNot`, `up` (go up N parents, for
 * "the row this label is in"), `visible` (only visible matches).
 */
export interface Target {
  role?: string;
  label?: string;
  text?: string;
  testId?: string;
  css?: string;
  name?: string;
  exact?: boolean;
  nth?: number;
  in?: Target;
  has?: Target;
  hasNot?: Target;
  hasText?: string;
  up?: number;
  visible?: boolean;
  /** getByRole options: heading level, aria-checked / pressed / expanded / selected state */
  level?: number;
  checked?: boolean;
  pressed?: boolean;
  expanded?: boolean;
  selected?: boolean;
}

/** Every op may be limited to some layouts (adapter device names), and may register an `undo` that runs (in reverse) when the flow ends. */
export interface OpBase {
  layouts?: string[];
  /** ms this op waits for its target / assertion (default: the run's 10 s); for slow things like an offline failure giving up */
  timeout?: number;
  /**
   * A measurement for the quality harness (ignored by functional runs): how long this op takes to show its effect, whether it
   * worked, ... The core only carries it; a runner with an `aroundOp` hook (the quality harness) interprets `kind`.
   */
  perf?: Perf;
  /** ops to run at the end of the flow, in reverse order of registration, errors ignored: put back what this op changed */
  undo?: Op[];
}

export interface Perf {
  kind: string;
  /** the label of the measurement in a report */
  step?: string;
  /** the name of a budget (the project's budgets table) */
  budget?: string | number;
  metric?: string;
  /** true = hard budget row, false = information only, 'chromium' = hard only on Chromium */
  hard?: boolean | string;
  note?: string;
  [more: string]: unknown;
}

export interface ApiCall {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** keep the JSON response in a variable, e.g. as: 'list' then {list.id} */
  as?: string;
  /** default: any 2xx */
  status?: number;
}

export type PointerAction = { mode?: 'mouse' | 'touch'; action: 'down' | 'move' | 'up'; at?: Target; offset?: { x?: number; y?: number }; steps?: number };

/** One thing to do. Data only: no code, so maps stay portable. Keys are disjoint from checks, so a flow mixes both in one list. */
export type Step = OpBase &
  (
    | { goto: string }
    | { reload: true }
    | { back: true }
    | { tap: Target }
    | { fill: Target & { value: string } }
    | { select: Target & { value: string } }
    | { focus: Target }
    | { hover: Target }
    /** a key or chord ("Escape", "Alt+ArrowDown"); `on` focuses the target first */
    | { press: string | { key: string; on?: Target; repeat?: number } }
    | { wait: Target }
    | { sleep: number }
    /** drag from one element to another: mouse (default), or touch pointer events after `hold` ms; `end: 'hold'` leaves the pointer down */
    | { drag: { from: Target; to: Target; mode?: 'mouse' | 'touch'; hold?: number; end?: 'drop' | 'hold'; fromY?: number; toY?: number } }
    | { pointer: PointerAction }
    | { scroll: { to: 'top' | 'bottom' | number; target?: Target } }
    | { viewport: { width: number; height: number } }
    /** the browser goes offline / online */
    | { offline: boolean }
    /** intercept the app's requests: delay them, make them fail, or stop intercepting (`off`) */
    | { network: { match: string; delay?: number; abort?: boolean; fulfill?: { status: number; contentType?: string; body?: string }; /** stop answering this way once the page navigates (a deploy that is picked up by a reload) */ untilNavigation?: boolean; off?: boolean } }
    | { upload: { target: Target; files: string[] } }
    /** dispatch a DOM event on window or visualViewport (e.g. a keyboard-driven resize) */
    | { event: { on: 'window' | 'visualViewport' | 'document'; type: string } }
    | { api: ApiCall }
    /** run `ops` once per value, with {as} bound to it */
    | { repeat: { values: Array<string | number>; as: string; ops: Op[] } }
    /** read a number or text from the screen into a variable (optionally poll until it satisfies `until`) */
    | { read: { as: string; target: Target; attr?: string; regex?: string; number?: boolean; until?: Condition } }
    /** measure a layout metric into a variable */
    | { measure: { as: string; what: Metric; target?: Target; until?: Condition } }
    /** open a second browser (another page of the same device, its own session) under a name, then act on it with `on` */
    | { open: { as: string; session?: string; signedIn?: boolean; device?: string } }
    | { on: { page: string; ops: Op[] } }
    /** run the ops in order as one step (so a `perf` measurement can span several taps) */
    | { group: Op[] }
    /** run another feature's flow ("meals.detail#remove") or its reach steps ("meals.detail") inline */
    | { flow: string }
    | { reach: string; state?: string }
    /** an adapter-defined action or assertion by name (app-specific things the generic vocabulary should not know) */
    | { do: { name: string; args?: Record<string, unknown>; as?: string } }
  );

export type Metric = 'scrollY' | 'scrollMax' | 'innerHeight' | 'innerWidth' | 'scrollWidth' | 'clientWidth' | 'scrollHeight' | 'clientHeight' | 'top' | 'bottom' | 'left' | 'right' | 'width' | 'height' | 'styleTop' | 'count';

export interface Condition {
  op: '==' | '!=' | '>' | '>=' | '<' | '<=';
  /** a number or text, variables and +/- arithmetic allowed: "{before+1}" */
  value: string | number;
}

export interface BoxSpec {
  target: Target;
  /** judge every match, not just one */
  every?: boolean;
  minW?: number;
  maxW?: number;
  minH?: number;
  maxH?: number;
  /** computed font size, px */
  minFont?: number;
  /** skip elements with these tag names (e.g. 'TEXTAREA' for a height rule) when judging the height rules */
  exceptTags?: string[];
}

/** One assertion about what is on screen. All retry until the timeout, except `compare` and `style`/`box`, which judge the instant. */
export type Check = OpBase &
  (
    | { visible: Target }
    | { notVisible: Target }
    | { count: Target & { n?: number | string; min?: number } }
    | { text: string }
    | { notText: string }
    /** the url path+query matches a glob (`/lists/*`), or `/regex/` */
    | { url: string }
    | { checked: Target }
    | { unchecked: Target }
    | { focused: Target }
    | { enabled: Target }
    /** passes when at least one of the checks passes (each gets the op's timeout) */
    | { anyOf: Op[] }
    /** no uncaught page errors on a page (the main one, or a page opened with `open`), at most `max` (default 0) */
    | { pageErrors: { page?: string; max?: number } }
    | { inViewport: Target }
    | { attr: { target: Target; name: string; equals?: string; matches?: string } }
    | { value: { target: Target; equals?: string; matches?: string } }
    /** matches, in order, equal this list (texts, or an attribute); `filter` is a regex that keeps only some */
    | { order: { target: Target; attr?: string; filter?: string; equals: string[] } }
    | { style: { target: Target; prop: string; equals?: string; matches?: string; min?: number; max?: number } }
    | { box: BoxSpec }
    /** numbers (with +/-), or, when they are not numbers, text for == and != */
    | { compare: { a: string | number; op: Condition['op']; b: string | number } }
    /** the page at the centre of the viewport is inside this target (a modal really is on top) */
    | { topmost: Target }
    /** poll an API: pick a list from the JSON at `pick` (dotted path), keep items matching `where`, compare the count; or check the status / content-type */
    | { api: { path: string; pick?: string; where?: Record<string, string>; count?: number; min?: number; status?: number; contentType?: string } }
  );

export type Op = Step | Check;

/** A named behaviour of a feature: a sequence of steps and checks, run end to end like a short test. */
export interface Flow {
  name: string;
  about?: string;
  /** a state of the owning feature to put the app in first (clock, scenario, session); default: the feature's `default` state */
  state?: string;
  /** who is looking, overriding the state's session (adapter session names), so a flow needs no state just for a session */
  session?: string;
  layouts?: string[];
  ops: Op[];
  /** also run at the end, after the undo ops */
  cleanup?: Op[];
  /** longer than the default test timeout (ms) */
  timeout?: number;
  tags?: string[];
  /**
   * A quality flow: run by the quality harness (journey label, optional whole-flow window of layout shift / long tasks / frame gaps),
   * not by the functional suite. Its ops carry `perf` annotations.
   */
  perf?: {
    /** the journey's label in the report, e.g. "J2 List item" */
    journey: string;
    /** judge layout shift / long tasks / frame gaps over the whole flow */
    window?: boolean;
    windowStep?: string;
    /** run only on these quality profiles */
    profiles?: string[];
    /** service workers: 'block' for flows that route/delay requests (WebKit does not route a service worker's fetches), default 'allow' */
    sw?: 'allow' | 'block';
    /** run N times in fresh cold browser contexts and judge the window on the median */
    samples?: number;
  };
}

/**
 * A named situation to reach the feature in. `clock`, `scenario` and `session` are the vocabulary the core knows about and
 * hands to the adapter; an adapter may accept more keys. `reach` and `checks` here are added after the feature's for this
 * state only.
 */
export interface StateSpec {
  /** what this state shows, for people reading the map */
  about?: string;
  layouts?: string[];
  /** ISO time with offset: the app's "now" */
  clock?: string;
  /** named data scenario(s) the adapter's app knows */
  scenario?: string | string[];
  /** who is looking: the adapter's session names (e.g. 'phone' | 'frame'); default is the adapter's first */
  session?: string;
  reach?: Op[];
  checks?: Check[];
  /** scanned by the quality harness (default: true for the `default` state, false for other states) */
  scan?: boolean;
  /**
   * false: no generated functional test for this state (its checks are asserted by flows); it still sets up flows that name it
   * and is still scanned when `scan` allows. Default true.
   */
  functional?: boolean;
  [adapterKey: string]: unknown;
}

export interface Feature {
  /** 'meals' or 'meals.add-menu': lower-case words joined by '-', levels joined by '.'. The parent must exist. */
  id: string;
  title: string;
  /** what it does, one or two lines */
  description: string;
  /** router patterns this feature covers, exactly as the adapter's routes() lists them */
  routes: string[];
  /** sheet / dialog keys this feature covers, as the adapter's sheets() lists them */
  sheets?: string[];
  /** adapter device names this feature exists on; default all */
  layouts?: string[];
  /** source globs (repo-relative) that make this feature relevant when changed */
  owns: string[];
  /** ops from a signed-in start to the feature (steps, and checks that wait for it to be ready); the first is a `goto` */
  reach: Op[];
  /** named states, at least 'default' */
  states: Record<string, StateSpec>;
  /** assertions that hold in every state */
  checks: Check[];
  /** behaviours: multi-step flows with assertions (what hand-written specs used to be) */
  flows?: Flow[];
  /** false = the quality harness does not scan this feature's states (it only repeats its parent's surface); default true */
  scan?: boolean;
  /** free labels */
  tags?: string[];
}

/** A cross-feature journey: a flow that composes other features' flows and reach steps. Its id is `journey` + name. */
export interface Journey extends Flow {
  id: string;
  title: string;
}

export interface RunContext {
  baseURL: string;
  device: string;
  /** milliseconds for each step/check (default 10000) */
  timeout?: number;
}

/** A named adapter action: may return a value (stored with `as`), or throw to fail (assertions). */
export type AdapterAction = (env: { page: Page; args: Record<string, unknown>; ctx: RunContext; vars: Record<string, unknown> }) => Promise<unknown> | unknown;

/** What the core needs from the app under test. One per project. */
export interface Adapter {
  name: string;
  /** device/layout names, e.g. ['phone', 'tablet']; Playwright project names must match them in the generated suite */
  devices: string[];
  /** repo root all globs are relative to */
  rootDir: string;
  /** other repos whose files belong to the project, listed with paths relative to themselves (a host repo that carries this one) */
  extraRootDirs?: string[];
  /** every route pattern the app has (coverage: each must be in some feature's `routes`) */
  routes(): string[];
  /** every sheet/dialog key the app has (coverage: each must be in some feature's `sheets`) */
  sheets(): string[];
  /** globs for shared code: a change here selects ALL features under --changed */
  sharedGlobs: string[];
  /** globs of hand-written spec files scanned for @feat:<id> tags (default none) */
  specGlobs?: string[];
  /** where `shot` finds the running app when --url is not given */
  defaultURL(): string;
  /** sign in so the page can open the app. `session` is StateSpec.session (default: the first the adapter knows) */
  signIn(page: Page, session: string | undefined, ctx: RunContext): Promise<void>;
  /** put the app into a state (clock, scenario...). Called with {} to reset: it MUST restore the defaults then. */
  setState(page: Page, spec: StateSpec, ctx: RunContext): Promise<void>;
  /** `shot` only: a fresh browser page for a device */
  open(device: string, ctx: { baseURL: string }): Promise<{ page: Page; close(): Promise<void> }>;
  /** optional: a problem with a state spec the core cannot judge (unknown session, bad clock...) */
  validateState?(spec: StateSpec): string | null;
  /** variables every flow can use as {name}: per-device data (a kid, a free week, a fixture file path). `tag` and `device` are built in. */
  vars?(device: string): Record<string, unknown>;
  /** named app-specific actions and assertions: { do: { name: 'calendar.monthTotal', args, as } } */
  actions?: Record<string, AdapterAction>;
  /** `open` for a second page: a new browser context shaped like `device`, in the same browser */
  openPeer?(page: Page, device: string, ctx: RunContext): Promise<{ page: Page; close(): Promise<void> }>;
}

/** The module a project's `featuremap.config.ts` default-exports. */
export interface Config {
  adapter: Adapter;
  features: Feature[];
  /** cross-feature journeys (composed from features' flows and reach steps) */
  journeys?: Journey[];
  /** extra project-specific problems for `featuremap check` */
  lint?: () => string[];
}
export const defineConfig = (c: Config): Config => c;
