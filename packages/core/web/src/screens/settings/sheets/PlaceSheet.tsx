// The weather place (Settings > Family details). Three letters or more, after a 400 ms pause, list matching addresses (through the Worker,
// which asks OpenStreetMap). Picking one saves it and closes the sheet.
import { useEffect, useState } from 'preact/hooks';
import type { GeocodeResult } from '@fd/shared';
import { Icon, Sheet, TextField } from '@fd/ui';
import { api } from '../../../api.ts';
import { saveHousehold } from '../common.ts';
import styles from './PlaceSheet.module.css';

export function PlaceSheet({ place, close }: { place: string; close: () => void }) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ q: string; rows: GeocodeResult[] } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const term = text.trim();

  useEffect(() => {
    if (term.length < 3) return;
    let live = true;
    const timer = setTimeout(async () => {
      try {
        const rows = await api.getData<GeocodeResult[]>(`/api/geocode?q=${encodeURIComponent(term)}`);
        if (!live) return;
        setFound({ q: term, rows });
        setFailedFor(null);
      } catch {
        if (live) setFailedFor(term);
      }
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term]);

  const choose = (r: GeocodeResult) => {
    const location = { name: r.name, lat: r.lat, lon: r.lon };
    close();
    void saveHousehold({ location }, { location }, `Weather place set to ${r.name}`);
  };

  const matches = found?.q === term ? found.rows : null;
  const error = failedFor === term ? 'Couldn’t search addresses. Check your connection and try again.' : undefined;
  let hint = 'Pick a result to save it.';
  if (term.length < 3) hint = `Now ${place}. Type at least three letters, then pick a result.`;
  else if (!error && matches === null) hint = 'Searching…';
  else if (matches && matches.length === 0) hint = 'No matches. Try a city and province.';

  return (
    <Sheet title="Weather place" onClose={close}>
      <div class={styles.body}>
        <TextField label="Address or city" value={text} maxLength={120} autoComplete="off" autoFocus placeholder="Start typing, e.g. Kingston, Ontario" hint={hint} error={error} onValue={setText} />
        {matches && matches.length ? (
          <ul class={styles.places} aria-label="Matching places">
            {matches.map((r) => (
              <li key={`${r.lat},${r.lon}`}>
                <button type="button" onClick={() => choose(r)}>
                  <Icon name="map-pin" />
                  {r.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Sheet>
  );
}
