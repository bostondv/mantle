import fs from 'node:fs';
import path from 'node:path';
import { featureSteps, runFeature, resetState } from './run.ts';
import type { Adapter, Feature } from './types.ts';

export interface ShotOptions {
  out: string;
  baseURL: string;
  /** state names; default all of each feature's */
  states?: string[];
  /** device names; default all the feature is on */
  devices?: string[];
  /** also one screenshot after every step */
  steps?: boolean;
}

/**
 * For people and agents checking the look: open the app through the adapter, apply each state, run the reach steps and save a
 * screenshot per feature x state x device (checks run too and are reported, but a failed check does not stop the shot).
 * Returns the files written.
 */
export async function shoot(adapter: Adapter, features: Feature[], o: ShotOptions, log: (s: string) => void = console.log): Promise<string[]> {
  fs.mkdirSync(o.out, { recursive: true });
  const written: string[] = [];
  for (const f of features) {
    for (const device of (o.devices ?? adapter.devices).filter((d) => !f.layouts || f.layouts.includes(d))) {
      for (const [name, state] of Object.entries(f.states)) {
        if (o.states && !o.states.includes(name)) continue;
        if (state.layouts && !state.layouts.includes(device)) continue;
        const ctx = { baseURL: o.baseURL, device };
        const { page, close } = await adapter.open(device, ctx);
        const base = `${f.id}--${name}--${device}`;
        try {
          const total = featureSteps(f, state, device).length;
          const failures = await runFeature(page, adapter, f, name, ctx, {
            softChecks: true,
            afterStep: async (i) => {
              if (!o.steps || i === total - 1) return;
              const file = path.join(o.out, `${base}--step${i + 1}.png`);
              await page.screenshot({ path: file });
              written.push(file);
            },
          }).catch(async (e: Error) => {
            log(`FAIL ${base}: ${e.message}`);
            return null;
          });
          await page.waitForTimeout(400);
          const file = path.join(o.out, `${base}.png`);
          await page.screenshot({ path: file });
          written.push(file);
          log(`${failures === null ? 'shot (failed)' : failures.length ? 'shot (checks failed)' : 'shot'} ${file}`);
          for (const m of failures ?? []) log(`  ${m}`);
        } finally {
          await resetState(page, adapter, ctx);
          await close();
        }
      }
    }
  }
  return written;
}
