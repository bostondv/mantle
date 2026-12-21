// Who belongs where. A verified address (Google, or an email code) maps to one household and one member, through a
// Directory. Self-hosted has one household, so its directory always says yes; hosted asks the control plane.
import type { Placement } from './lobby/rpc.ts';

export type { Placement };

export interface Directory {
  /** The household and member an address signs in to, or null. The address is lower-cased. */
  lookup(email: string): Promise<Placement | null>;
  /** Makes the address this member's, for this household. 'taken': another household has it. Idempotent for the same pair. */
  claim(email: string, householdId: string, memberId: string): Promise<'ok' | 'taken'>;
  /** Frees the address, only when this household holds it. */
  release(email: string, householdId: string): Promise<void>;
  /** Frees every address of a household (it is being deleted). */
  releaseAll(householdId: string): Promise<void>;
}

/**
 * One household on this Worker: a lookup (the household's own member table, or the object that holds it), and no
 * claims to make, since there is no other household to clash with. The members' own unique emails still hold within it.
 */
export class SingleDirectory implements Directory {
  constructor(private readonly memberOf: (email: string) => Promise<Placement | null>) {}

  lookup(email: string): Promise<Placement | null> {
    return this.memberOf(email);
  }

  async claim(): Promise<'ok'> {
    return 'ok';
  }

  async release(): Promise<void> {}

  async releaseAll(): Promise<void> {}
}

/** A Worker with no households to look up: nobody can sign in. Used when no directory is configured. */
export const NO_DIRECTORY: Directory = {
  lookup: async () => null,
  claim: async () => 'taken',
  release: async () => {},
  releaseAll: async () => {},
};
