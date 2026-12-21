// Screensaver (design/mocks/screensaver.html): full-screen photos from /api/photos/screensaver, a crossfade every
// 10 s (opacity only), and the app clock. Tap anywhere to go back to Today.
import { useEffect, useState } from 'preact/hooks';
import type { HouseholdResponse, ScreensaverResponse, WeatherResponse } from '@fd/shared';
import { Icon } from '@fd/ui';
import { useQuery } from '../../data.ts';
import { clockParts, longDate, monthYear } from '../../shell/format.ts';
import { usePageHeader } from '../../shell/header.ts';
import { navigate } from '../../router.ts';
import { conditionIcon } from '../weather/condition.ts';
import styles from './Screensaver.module.css';

/** Seconds per photo. */
const PHOTO_MS = 10_000;

/** The time and date, updated every second; only this part re-renders. */
function Clock({ temp, icon }: { temp?: number; icon?: string }) {
  const [, setNow] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNow((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const { time, period } = clockParts();
  return (
    <div class={styles.clock}>
      <div class={styles.t}>
        {time}
        <span>{period}</span>
      </div>
      <div class={styles.d}>
        {longDate()}
        {temp !== undefined && icon ? (
          <span class={styles.w}>
            <Icon name={icon} />
            {Math.round(temp)}°
          </span>
        ) : null}
      </div>
    </div>
  );
}

export default function Screensaver() {
  usePageHeader({ bare: true });
  const q = useQuery<ScreensaverResponse>('/api/photos/screensaver', { poll: false });
  const household = useQuery<HouseholdResponse>('/api/household', { poll: false });
  const weather = useQuery<WeatherResponse>('/api/weather', { poll: false });
  const photos = q.data.value?.photos ?? [];
  const n = photos.length;

  // idx counts up forever; the photo is idx % n. Two fixed layers: the photo for idx sits on top of the one before it,
  // so only the top layer fades (opacity), and the layer underneath stays fully visible during the fade.
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (n < 2) return;
    const t = setInterval(() => setIdx((i) => i + 1), PHOTO_MS);
    return () => clearInterval(t);
  }, [n]);

  // Preload only the next two photos.
  useEffect(() => {
    if (n < 2) return;
    for (const k of [1, 2]) new Image().src = photos[(idx + k) % n]!.url;
  }, [idx, n]);

  const cur = n > 0 ? idx % n : -1;
  const prev = n > 0 ? (idx + n - 1) % n : -1;
  const curPhoto = cur >= 0 ? photos[cur] : undefined;
  // Layer 0 holds the photos with an even idx, layer 1 the odd ones; the current one is on top (z-index in the CSS).
  const layers = [0, 1].map((slot) => (idx % 2 === slot ? cur : prev));
  const owner = curPhoto?.uploaded_by ? household.data.value?.members.find((m) => m.id === curPhoto.uploaded_by)?.name : undefined;
  const wake = () => navigate('/');

  return (
    <div
      class={styles.root}
      role="button"
      tabIndex={0}
      aria-label="Wake the screen"
      onClick={wake}
      onKeyDown={(e) => {
        if (e.key === 'Enter') wake();
      }}
    >
      {layers.map((ph, slot) =>
        ph >= 0 ? (
          <img
            key={`${slot}-${ph}`}
            class={slot === idx % 2 ? `${styles.layer} ${styles.top}` : styles.layer}
            src={photos[ph]!.url}
            alt=""
            decoding="async"
          />
        ) : null,
      )}
      <div class={styles.shade} />
      <Clock temp={weather.data.value?.current.temp_c} icon={weather.data.value ? conditionIcon(weather.data.value.current.condition) : undefined} />
      {curPhoto ? (
        <div class={styles.cap}>
          {curPhoto.caption ? <b>{curPhoto.caption}</b> : null}
          <small>
            {[curPhoto.taken_at !== null ? monthYear(curPhoto.taken_at) : null, owner ? `added by ${owner}` : null].filter(Boolean).join(' · ')}
          </small>
        </div>
      ) : null}
      {q.data.value && n === 0 ? (
        <div class={styles.empty}>
          <b>No photos yet</b>
          <span>Add photos on any phone or tablet, and they show up here.</span>
        </div>
      ) : null}
    </div>
  );
}
