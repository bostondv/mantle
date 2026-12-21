// The households this isolate knows were deleted (their tombstone is in the lobby, see household/do.ts). A deletion is permanent, so
// it is remembered; a household that is live is looked up again after RECHECK_MS, so a request costs at most one lobby call per
// household per window. The household object refuses a deleted household too (after an eviction), so an answer here that is out
// of date is late, never wrong.
import type { LobbyRpc } from '../lobby/rpc.ts';

const RECHECK_MS = 30_000;

export class DeletedHouseholds {
  readonly #gone = new Set<string>();
  readonly #liveAt = new Map<string, number>();

  /** Whether the household was deleted. `now` is the real time: this is a cache's clock, not the household's. */
  async check(lobby: LobbyRpc, householdId: string, now: number): Promise<boolean> {
    if (this.#gone.has(householdId)) return true;
    const liveAt = this.#liveAt.get(householdId);
    if (liveAt !== undefined && now - liveAt < RECHECK_MS) return false;
    if (await lobby.isTombstoned(householdId)) {
      this.mark(householdId);
      return true;
    }
    this.#liveAt.set(householdId, now);
    return false;
  }

  /** A deletion this isolate made. */
  mark(householdId: string): void {
    this.#gone.add(householdId);
    this.#liveAt.delete(householdId);
  }
}
