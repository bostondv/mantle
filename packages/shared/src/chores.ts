export type ChoreType = 'chore' | 'routine';
export type Daypart = 'morning' | 'afternoon' | 'evening';
export type ChoreScope = 'this' | 'following' | 'all';

export interface Chore {
  id: string;
  title: string;
  emoji: string | null;
  type: ChoreType;
  up_for_grabs: boolean;
  rrule: string | null;
  start_date: string;
  until_date: string | null;
  time: string | null;
  daypart: Daypart | null;
  stars: number;
  notes: string | null;
  /** empty for up-for-grabs chores (anyone can tick them) */
  profile_ids: string[];
}

/** One chore for one person on one day, computed (never stored). */
export interface ChoreOccurrence {
  chore_id: string;
  title: string;
  emoji: string | null;
  type: ChoreType;
  /** the member it is assigned to, or who ticked it for an up-for-grabs chore; null for an unclaimed one */
  profile_id: string | null;
  /** the scheduled day. For a late carry-over this is the day it was due, not the day asked for */
  date: string;
  /** 'HH:MM' wall clock in the household zone (chores only) */
  time: string | null;
  /** epoch ms of `date` + `time` in the household zone (DST-correct); null without a time */
  due_at: number | null;
  daypart: Daypart | null;
  stars: number;
  up_for_grabs: boolean;
  done: boolean;
  completed_by: string | null;
  completed_at: number | null;
  /** 0 = on time; N = "N days late" */
  late_days: number;
  notes: string | null;
}

export interface ChoreCount { done: number; total: number }

/** Per-member progress for the requested day. */
export interface ChoreProgress {
  /** done/total of what is due so far: on today, routines of a later part of the day are not counted yet */
  done: number;
  total: number;
  /** all occurrences per part of day (for the "Morning ✓" chips); only dayparts that have routines */
  parts: Partial<Record<Daypart, ChoreCount>>;
  /** stars earned by completions for this day */
  stars_today: number;
}

/** GET /api/chores?date=YYYY-MM-DD */
export interface ChoresResponse {
  date: string;
  /** the household's today (so the client knows whether late carry-over applies) */
  today: string;
  /** current part of day on `today` ('morning' < 12:00, 'afternoon' < 17:00, then 'evening') */
  daypart: Daypart;
  occurrences: ChoreOccurrence[];
  /** star balance by member id (members who earn stars only) */
  balances: Record<string, number>;
  /** by member id (every member) */
  progress: Record<string, ChoreProgress>;
  /** the up-for-grabs column: copies due and how many are ticked */
  household: ChoreCount;
}

export interface ChoreDaySummary {
  date: string;
  /** done/total occurrences (assigned and up-for-grabs) due that day, no late carry-over */
  done: number;
  total: number;
}
/** GET /api/chores?from=&to= : scheduled occurrences for up to 62 days (week strip). No late carry-over. */
export interface ChoresRangeResponse {
  from: string;
  to: string;
  occurrences: ChoreOccurrence[];
  days: ChoreDaySummary[];
}

/** POST /api/chores. Omitted fields default: up_for_grabs false, rrule null (one-off on start_date), start_date today. */
export interface CreateChoreRequest {
  title: string;
  emoji?: string | null;
  type: ChoreType;
  /** one or more members (a copy each); must be empty when up_for_grabs */
  profile_ids?: string[];
  up_for_grabs?: boolean;
  rrule?: string | null;
  start_date?: string;
  until_date?: string | null;
  time?: string | null;
  daypart?: Daypart | null;
  stars?: number;
  notes?: string | null;
  /** "Who's adding?" member id; only a frame session may set it (a phone is always its signed-in member) */
  added_by?: string | null;
}
/** PATCH /api/chores/:id?scope=this|following|all&date= (date is required for this and following) */
export type PatchChoreRequest = Partial<Omit<CreateChoreRequest, 'added_by'>>;
/** POST (create) and PATCH responses. For scope=this/following, `chore` is the original and `created` the new one. */
export interface ChoreResponse {
  chore: Chore;
  created?: Chore;
}
/** POST /api/chores/:id/complete  and  DELETE (undo) */
export interface CompleteChoreRequest {
  /** the occurrence's scheduled day (ChoreOccurrence.date) */
  date: string;
  /** whose copy; null/omitted for an up-for-grabs chore (the ticker gets the stars) */
  profile_id?: string | null;
  /** who ticked it on the screen; defaults to the signed-in member */
  completed_by?: string | null;
}
export interface CompleteChoreResponse {
  occurrence: ChoreOccurrence | null;
  balances: Record<string, number>;
}

export interface Reward {
  id: string;
  name: string;
  emoji: string | null;
  cost: number;
  repeatable: boolean;
  profile_ids: string[];
  /** member ids who already redeemed a non-repeatable reward */
  redeemed_by?: string[];
  /** assigned members who can redeem it right now (balance >= cost, and not already redeemed if non-repeatable) */
  affordable_by?: string[];
}
export interface StarDay {
  date: string;
  /** stars earned by completions for that day */
  stars: number;
  /** every star-bearing assigned chore due that day was done (false when there were none) */
  complete: boolean;
}
export interface KidStars {
  profile_id: string;
  balance: number;
  today: number;
  /** the last 7 days ending today, oldest first */
  week: StarDay[];
}
/** GET /api/rewards */
export interface RewardsResponse {
  rewards: Reward[];
  balances: Record<string, number>;
  kids: KidStars[];
  /** most recent 50 entries, newest first */
  ledger: StarLedgerEntry[];
}
export type CreateRewardRequest = Omit<Reward, 'id' | 'redeemed_by' | 'affordable_by'>;
export type PatchRewardRequest = Partial<CreateRewardRequest>;
/** POST /api/rewards/:id/redeem (409 insufficient_stars / already_redeemed) */
export interface RedeemRewardRequest {
  profile_id: string;
}
export interface RedeemRewardResponse {
  balance: number;
  entry: StarLedgerEntry;
}
export interface StarLedgerEntry {
  id: number;
  profile_id: string;
  delta: number;
  reason: 'chore' | 'manual' | 'redeem';
  ref_id: string | null;
  at: number;
  by: string | null;
  /** chore title or reward name, when it can be resolved */
  label?: string | null;
}
/** POST /api/stars */
export interface StarAdjustRequest {
  profile_id: string;
  /** non-zero whole number, -1000..1000 */
  delta: number;
  reason: 'manual';
}
export interface StarAdjustResponse {
  balance: number;
  entry: StarLedgerEntry;
}
/** GET /api/stars/:profile_id/history?limit= (newest first) */
export interface StarHistoryResponse {
  profile_id: string;
  balance: number;
  entries: StarLedgerEntry[];
}

/** "My chores to my Tasks": an adult's Google Tasks list that mirrors the chores assigned to them (chores/member-sync.ts). */
export interface ChoreMirrorInfo {
  member_id: string;
  google_list_id: string;
  status: 'active' | 'paused' | 'error';
  /** why the mirror stopped, when status is 'error' */
  error: string | null;
  /** epoch ms of the last pass, or null before the first */
  last_pulled_at: number | null;
}
/** PUT /api/me/chore-mirror: an existing Google list, or a new one called "My chores". */
export type BindChoreMirrorRequest = { google_list_id: string } | { create: true };
