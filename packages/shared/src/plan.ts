// What a household may do, and what it uses. Core enforces the entitlements it is given (pushed by the hosted control plane,
// or the self-hosted defaults); the numbers themselves live only in apps/cloud/src/plans.ts. Types only (index.ts).

/**
 * The plan a household is on. `self`: the self-hosted edition, everything unlimited. `trial`: the plus limits for a trial
 * that ends on `trial_until` (a card on file; it bills then). `plus` and `lifetime` are paid; `comped` gets the plus limits.
 * `none`: no plan (a trial that ended unpaid, or a sign-up that has not chosen one): read-only, see PlanRefusal.
 */
export type PlanName = 'self' | 'trial' | 'plus' | 'lifetime' | 'comped' | 'none';

/** A count or a byte total. null = unlimited. */
export interface PlanLimits {
  /** active members, kids included (archived members do not count) */
  members: number | null;
  /** wall frames: live frame sessions */
  frames: number | null;
  /** album photos (a count; recipe photos and drawings are not counted here) */
  photos: number | null;
  /** photos, recipe photos and drawings together, in bytes as stored */
  photo_bytes: number | null;
  /** AI recipe imports per calendar month, household time zone: import requests that reach the model */
  ai_imports_per_month: number | null;
}

/** The limits a refusal can name (the keys of PlanLimits). */
export type PlanRoom = keyof PlanLimits;

export interface PlanFeatures {
  /** rewards and star adjustments */
  rewards: boolean;
  /** lists and chores mirrored to Google Tasks */
  google_tasks: boolean;
  /** planned meals on the family Google calendar */
  google_meals: boolean;
  /** the nightly and on-demand backup to Google Drive */
  google_backup: boolean;
}

export type PlanFeature = keyof PlanFeatures;

export interface Entitlements {
  plan: PlanName;
  /** `grace`: a payment failed and the plan is kept until grace_until (then the household is on `none`). */
  status: 'active' | 'grace';
  /** epoch ms when the grace period ends; null when active */
  grace_until: number | null;
  /** epoch ms when the trial ends (the first charge, unless canceled first); set only on the `trial` plan, else null */
  trial_until: number | null;
  limits: PlanLimits;
  features: PlanFeatures;
}

/** What a household uses now (GET /api/household for an adult, and the billing page). */
export interface Usage {
  members: number;
  frames: number;
  photos: number;
  photo_bytes: number;
  /** AI recipe imports so far this calendar month, household time zone */
  ai_imports_this_month: number;
}

/**
 * The 402 body of a refused add or use: `limit` names the room that is full (with the cap in `max`), `feature` the plan
 * feature the household does not have. A household on `none` gets `plan_required` for every write. Reads are never refused;
 * a downgrade never deletes anything.
 */
export type PlanRefusal =
  | { error: 'plan_limit'; limit: PlanRoom; plan: PlanName; max: number }
  | { error: 'plan_limit'; feature: PlanFeature; plan: PlanName }
  | { error: 'plan_required'; plan: 'none' };

export type BillingInterval = 'monthly' | 'yearly' | 'lifetime';

/** One price a buyer can choose. Amounts are US cents; `available` is false for a price not yet on sale. */
export interface BillingPrice {
  interval: BillingInterval;
  amount_cents: number;
  currency: 'usd';
  available: boolean;
}

/** GET /api/billing (hosted only): the household's plan, what it bought and when it renews, the prices and the usage. */
export interface BillingResponse {
  plan: Entitlements;
  /** what the household bought or is trialling; null when it has no purchase (none, or comped) */
  interval: BillingInterval | null;
  /** epoch ms of the next renewal (a subscription), else null */
  renews_at: number | null;
  /** the subscription ends at renews_at instead of renewing */
  cancel_at_period_end: boolean;
  /** epoch ms when the plan ended, for a household on none that has had one; else null */
  ended_at: number | null;
  /** a monthly or yearly purchase starts the 14-day trial: one per household, so false once it has had a subscription */
  trial_available: boolean;
  prices: BillingPrice[];
  usage: Usage;
}
