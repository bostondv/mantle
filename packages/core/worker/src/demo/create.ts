// What a host gives to make a demo household (household/do.ts createDemo), and the marker the object keeps.
import { z } from 'zod';
import type { DemoInfo } from '@fd/shared';

/** `_fd_meta` key of the marker. Household writes cannot reach `_fd_*`, and nothing deletes it short of destroying the object. */
export const DEMO_META = 'demo';

/** The link of the demo bar: an https address, or a path on this origin. */
const href = z
  .string()
  .max(500)
  .refine((v) => /^https:\/\/[^\s]+$/.test(v) || /^\/(?![/\\])[^\s\\]*$/.test(v), 'expected an https address or a path');

export const DemoInput = z.object({
  timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, 'not an IANA time zone'),
  /** Epoch ms: all access ends and the household is deleted. */
  expires_at: z.number().int().refine((at) => at > Date.now(), 'must be in the future'),
  link: z.object({ label: z.string().trim().min(1).max(40), href }),
});

export type DemoInput = z.infer<typeof DemoInput>;

export type CreateDemoResult =
  | { ok: true; token: string; member_id: string }
  | { ok: false; error: 'already_set_up' | 'deleted' | 'invalid' };

export type { DemoInfo };
