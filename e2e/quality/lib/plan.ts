import { journeysFor, type Feature, type Flow, type Journey, type StateSpec } from 'featuremap';
import type { Profile } from '../budgets.ts';

export type QualityMode = 'all' | 'scans' | 'perf' | 'nontimed' | 'timed';

const VALID_MODES = new Set<QualityMode>(['all', 'scans', 'perf', 'nontimed', 'timed']);

export function parseQualityMode(raw = process.env.QUALITY_MODE): QualityMode {
  const value = (raw || 'all') as QualityMode;
  if (!VALID_MODES.has(value)) throw new Error(`unknown QUALITY_MODE "${raw}" (expected all | scans | perf | nontimed | timed)`);
  return value;
}

/** States of `f` included in static layout scans (`default` unless `scan: false`; others when `scan: true`). */
export const scannedStates = (f: Feature): Array<[string, StateSpec]> =>
  f.scan === false ? [] : Object.entries(f.states).filter(([name, st]) => st.scan ?? name === 'default');

/** Stable signature for a scanned `(feature, state)` on one layout device so identical surfaces are scanned once. */
export function scanSignature(f: Feature, state: StateSpec, device: string): string {
  const reach = [...f.reach, ...(state.reach ?? [])].filter((s) => !s.layouts || s.layouts.includes(device));
  const scenario = state.scenario == null ? null : Array.isArray(state.scenario) ? state.scenario : [state.scenario];
  return JSON.stringify({
    reach,
    session: state.session ?? null,
    clock: state.clock ?? null,
    scenario,
  });
}

export interface ScanEntry {
  f: Feature;
  name: string;
}

/** Deduplicated `(feature, state)` scan list grouped by top-level area for one adapter device (`phone` or `tablet`). */
export function dedupedScansByArea(chosen: Feature[], device: string): Map<string, ScanEntry[]> {
  const seen = new Set<string>();
  const byArea = new Map<string, ScanEntry[]>();
  for (const f of chosen) {
    if (f.layouts && !f.layouts.includes(device)) continue;
    const area = f.id.split('.')[0]!;
    for (const [name, state] of scannedStates(f)) {
      if (state.layouts && !state.layouts.includes(device)) continue;
      const sig = scanSignature(f, state, device);
      if (seen.has(sig)) continue;
      seen.add(sig);
      const list = byArea.get(area) ?? [];
      list.push({ f, name });
      byArea.set(area, list);
    }
  }
  return byArea;
}

export interface OwnedFlow {
  f: Feature;
  flow: Flow;
}

export function perfFlowsFor(chosen: Feature[], journeys: Journey[], allFeatures: Feature[]): OwnedFlow[] {
  const out: OwnedFlow[] = chosen.flatMap((f) => (f.flows ?? []).filter((x) => x.perf).map((flow) => ({ f, flow })));
  for (const j of journeysFor(journeys, chosen, allFeatures)) {
    if (j.perf) out.push({ f: { id: j.id, title: j.title, states: {} } as unknown as Feature, flow: j });
  }
  return out;
}

/** Timed performance journeys (J1-J8) and slow-network checks (R1) that need a quiet CPU; R2/R3/R4 are non-timed resilience flows. */
export const isTimedPerfFlow = (flow: Flow): boolean => /^(J\d|R1)/.test(flow.perf?.journey ?? '');

export function includeScansForMode(mode: QualityMode): boolean {
  return mode === 'all' || mode === 'scans' || mode === 'nontimed';
}

export function includeFlowForMode(flow: Flow, mode: QualityMode): boolean {
  if (mode === 'scans') return false;
  if (mode === 'nontimed') return !isTimedPerfFlow(flow);
  if (mode === 'timed') return isTimedPerfFlow(flow);
  return true;
}

export function flowRunsOnProfile(flow: Flow, profile: Profile): boolean {
  const device = profile === 'frame' ? 'tablet' : 'phone';
  if (flow.layouts && !flow.layouts.includes(device)) return false;
  const profiles = flow.perf?.profiles;
  if (profiles && !profiles.includes(profile)) return false;
  // a timed journey is measured once: on the frame, or on the phone profiles only when it cannot run there
  if (profile !== 'frame' && isTimedPerfFlow(flow) && (!flow.layouts || flow.layouts.includes('tablet')) && (!profiles || profiles.includes('frame'))) return false;
  return true;
}
