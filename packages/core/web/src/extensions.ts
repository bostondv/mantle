// What a product adds to the core app (startApp, start.tsx): routes, sheets, Settings pages, the answers to a plan limit and to a
// plan that has ended, and a banner above every screen. The core knows nothing about who uses it; the hosted edition passes its own.
// Plain bookkeeping with no DOM at import, so the rules are unit-tested in node (packages/core/web/test/extensions.test.ts).
import type { ComponentType } from 'preact';
import type { PlanRefusal } from '@fd/shared';
import { toast } from '@fd/ui';
import type { Route } from './router.ts';

/** A lazily loaded component: the shape the router and the sheet registry already use. */
export type Loader = () => Promise<{ default: ComponentType }>;

/** A page route, as the core routes in router.ts: a pattern, its code, and optionally its nav item or the page behind it. */
export type ExtraRoute = Route;

/** A sheet opened with openSheet(name, props): its code, loaded on first open. */
export type ExtraSheet = Loader;

/** A page of Settings (for adults): a row in the index, under "Household account", that opens /settings/<id>. */
export interface SettingsCard {
  /** the last part of its path, and its name among the pages */
  id: string;
  /** the row's title, and the page's */
  label: string;
  /** the page */
  load: Loader;
  /** the row's icon: a Lucide name from icons.ts (default: settings) */
  icon?: string;
  /** a component that renders the row's second line, such as the current state (text only) */
  summary?: Loader;
  /** what else on the page Settings search finds it by */
  keywords?: string[];
}

/** Called with what the Worker refused (402 plan_limit). The default says so in a toast. */
export type LimitHandler = (refusal: PlanRefusal) => void;

/** Called with what the Worker refused because the household's plan has ended (402 plan_required). The default says so in a toast. */
export type PlanRequiredHandler = (refusal: PlanRefusal) => void;

/** What startApp takes. Every part is optional: an entry that passes nothing gets the core app. */
export interface StartOptions {
  routes?: ExtraRoute[];
  sheets?: Record<string, ExtraSheet>;
  settingsCards?: SettingsCard[];
  onLimit?: LimitHandler;
  onPlanRequired?: PlanRequiredHandler;
  /** A component the shell shows above every screen (the product decides what, and when). Nothing is shown when it is not given. */
  banner?: Loader;
}

/** The names the core defines itself. An extension may not reuse one (it would silently hide the core's). */
export interface CoreNames {
  routes: string[];
  sheets: string[];
  settingsSections: string[];
}

/** The message when a write is refused by the plan and no onLimit is given. */
export const LIMIT_MESSAGE = "That's past what this household's plan allows.";

/** The message when a write is refused because the plan has ended and no onPlanRequired is given. */
export const PLAN_ENDED_MESSAGE = "This household's plan has ended. Choose a plan in Settings.";

const SECTION_ID = /^[a-z][a-z0-9-]*$/;

interface Registry {
  routes: ExtraRoute[];
  sheets: Record<string, ExtraSheet>;
  settingsCards: SettingsCard[];
  onLimit: LimitHandler;
  onPlanRequired: PlanRequiredHandler;
  banner: Loader | null;
}

const defaultLimit: LimitHandler = () => {
  toast(LIMIT_MESSAGE, { kind: 'error' });
};

const defaultPlanRequired: PlanRequiredHandler = () => {
  toast(PLAN_ENDED_MESSAGE, { kind: 'error' });
};

const registry: Registry = { routes: [], sheets: {}, settingsCards: [], onLimit: defaultLimit, onPlanRequired: defaultPlanRequired, banner: null };

/**
 * Checks and records what startApp was given. Throws (before anything renders) on a duplicate, a name the core already
 * uses, a missing loader or a malformed id, so a product's mistake shows at once and not as a missing screen.
 */
export function registerExtensions(options: StartOptions, core: CoreNames): void {
  const routes: string[] = [...core.routes];
  for (const r of options.routes ?? []) {
    if (!r.pattern.startsWith('/')) throw new Error(`startApp: route "${r.pattern}" must start with /`);
    if (routes.includes(r.pattern)) throw new Error(`startApp: route "${r.pattern}" is already taken`);
    if (typeof r.load !== 'function') throw new Error(`startApp: route "${r.pattern}" needs a load function`);
    routes.push(r.pattern);
  }

  const sheets = { ...options.sheets };
  for (const name of Object.keys(sheets)) {
    if (core.sheets.includes(name)) throw new Error(`startApp: sheet "${name}" is already taken`);
    if (typeof sheets[name] !== 'function') throw new Error(`startApp: sheet "${name}" needs a load function`);
  }

  const ids: string[] = [...core.settingsSections];
  for (const card of options.settingsCards ?? []) {
    if (!SECTION_ID.test(card.id)) throw new Error(`startApp: settings card id "${card.id}" must be lower-case words joined by -`);
    if (ids.includes(card.id)) throw new Error(`startApp: settings section "${card.id}" is already taken`);
    if (!card.label.trim()) throw new Error(`startApp: settings card "${card.id}" needs a label`);
    if (typeof card.load !== 'function') throw new Error(`startApp: settings card "${card.id}" needs a load function`);
    if (card.summary !== undefined && typeof card.summary !== 'function') throw new Error(`startApp: settings card "${card.id}" summary needs a load function`);
    ids.push(card.id);
  }

  if (options.onLimit !== undefined && typeof options.onLimit !== 'function') throw new Error('startApp: onLimit must be a function');
  if (options.onPlanRequired !== undefined && typeof options.onPlanRequired !== 'function') throw new Error('startApp: onPlanRequired must be a function');
  if (options.banner !== undefined && typeof options.banner !== 'function') throw new Error('startApp: banner needs a load function');

  registry.routes = [...(options.routes ?? [])];
  registry.sheets = sheets;
  registry.settingsCards = [...(options.settingsCards ?? [])];
  registry.onLimit = options.onLimit ?? defaultLimit;
  registry.onPlanRequired = options.onPlanRequired ?? defaultPlanRequired;
  registry.banner = options.banner ?? null;
}

/** Routes the product added, in the order given. The router matches them after the core routes. */
export const extraRoutes = (): ExtraRoute[] => registry.routes;

/** Sheets the product added, by name. */
export const extraSheets = (): Record<string, ExtraSheet> => registry.sheets;

/** Settings pages the product added, in the order given. */
export const extraSettingsCards = (): SettingsCard[] => registry.settingsCards;

/** Tells the product that a write was refused by the plan (402 plan_limit). */
export function reportPlanLimit(refusal: PlanRefusal): void {
  registry.onLimit(refusal);
}

/** Tells the product that a write was refused because the household's plan has ended (402 plan_required). */
export function reportPlanRequired(refusal: PlanRefusal): void {
  registry.onPlanRequired(refusal);
}

/** The product's banner, or null: the shell loads it above every screen. */
export const extraBanner = (): Loader | null => registry.banner;
