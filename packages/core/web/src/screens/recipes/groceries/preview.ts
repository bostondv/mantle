// Shared state for the two grocery sheets: POST /api/groceries/preview (re-run whenever the body changes, stale
// answers dropped) and the user's ticks on top of the server's defaults (pantry and already-on-list start unticked); `setMany` is the pantry's Select all / Clear all.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { GroceryLine, GroceryPreviewRequest, GroceryPreviewResponse } from '@fd/shared';
import { api } from '../../../api.ts';

export const PREVIEW = '/api/groceries/preview';

export function usePreview(body: GroceryPreviewRequest) {
  const [data, setData] = useState<GroceryPreviewResponse | undefined>(undefined);
  const [pending, setPending] = useState(true);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);
  // The body is compared by value, so an inline object literal does not refetch on every render.
  const key = JSON.stringify(body);

  useEffect(() => {
    const n = ++seq.current;
    setPending(true);
    api
      .post<GroceryPreviewResponse>(PREVIEW, body)
      .then((r) => {
        if (n !== seq.current) return;
        setData(r);
        setFailed(false);
      })
      .catch(() => {
        if (n === seq.current) setFailed(true);
      })
      .finally(() => {
        if (n === seq.current) setPending(false);
      });
  }, [key]);

  return { data, pending, failed };
}

/** The user's ticks over the server defaults. `picked` is what the sheet will add. */
export function useTicks(lines: GroceryLine[] | undefined) {
  const [over, setOver] = useState<Record<string, boolean>>({});
  const on = (line: GroceryLine) => over[line.key] ?? line.checked;
  const toggle = (line: GroceryLine) => setOver((o) => ({ ...o, [line.key]: !on(line) }));
  const setMany = (ls: GroceryLine[], value: boolean) => setOver((o) => ({ ...o, ...Object.fromEntries(ls.map((l) => [l.key, value])) }));
  const picked = (lines ?? []).filter(on);
  return { on, toggle, setMany, picked };
}
