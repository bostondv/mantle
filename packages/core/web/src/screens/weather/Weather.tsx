// Weather (design/mocks/weather.html): now, next 12 hours and the week, from GET /api/weather.
import type { WeatherDay, WeatherHour, WeatherResponse } from '@fd/shared';
import { Button, Card, EmptyState, Icon, Skeleton } from '@fd/ui';
import { useQuery } from '../../data.ts';
import { timezone } from '../../clock.ts';
import { usePageHeader } from '../../shell/header.ts';
import { conditionIcon } from './condition.ts';
import styles from './Weather.module.css';

/** "Now", then "4 PM" in the household zone. */
function hourLabel(h: WeatherHour, i: number): string {
  if (i === 0) return 'Now';
  return new Intl.DateTimeFormat('en-US', { timeZone: timezone.value, hour: 'numeric' }).format(new Date(h.time));
}

/** "Today", then "Tue": the weekday of a 'YYYY-MM-DD' date (read as UTC noon, so the zone can't shift it). */
function dayLabel(d: WeatherDay, i: number): string {
  if (i === 0) return 'Today';
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(new Date(`${d.date}T12:00:00Z`));
}

/** The summary's headline is usually the start of its body: show it bold once. */
function Summary({ headline, body }: { headline: string; body: string }) {
  if (body.startsWith(headline)) {
    return (
      <>
        <b>{headline}</b>
        {body.slice(headline.length)}
      </>
    );
  }
  return (
    <>
      <b>{headline}</b> {body}
    </>
  );
}

function Loading() {
  return (
    <div class={styles.wx} aria-busy="true">
      <Card pad={false} class={styles.now}>
        <Skeleton height={28} width="40%" />
        <Skeleton height={120} width="60%" radius={20} />
      </Card>
      <Card pad={false} class={styles.hourly}>
        <Skeleton height={200} radius={16} />
      </Card>
      <Card pad={false} class={styles.daily}>
        <Skeleton height={120} radius={16} />
      </Card>
    </div>
  );
}

export default function Weather() {
  usePageHeader({ title: 'Weather' });
  const q = useQuery<WeatherResponse>('/api/weather');
  const w = q.data.value;

  if (!w) {
    return q.error.value ? (
      <EmptyState icon="wifi" title="Couldn’t load the weather" action={<Button size="sm" onClick={() => void q.refresh()}>Try again</Button>}>
        Check your connection and try again.
      </EmptyState>
    ) : (
      <Loading />
    );
  }

  const c = w.current;
  const today = w.daily[0];
  const hours = w.hourly.slice(0, 12);

  return (
    <div class={styles.wx}>
      <Card as="section" pad={false} class={styles.now}>
        <div class={styles.where}>
          <Icon name="map-pin" />
          {w.location.name} · {w.source}
        </div>
        <div class={styles.big}>
          <Icon name={conditionIcon(c.condition)} />
          <b>{Math.round(c.temp_c)}°</b>
        </div>
        <div class={styles.cond}>{c.condition_text}</div>
        {today ? (
          <div class={styles.hl}>
            High {Math.round(today.high_c)}° · Low {Math.round(today.low_c)}° · Feels like {Math.round(c.feels_like_c)}°
          </div>
        ) : null}
        <div class={styles.say}>
          <Summary headline={w.summary.headline} body={w.summary.body} />
        </div>
        <div class={styles.stats}>
          <div class={styles.stat}>
            <small>
              <Icon name="droplet" />
              Rain
            </small>
            <b>{c.precip_pct}%</b>
          </div>
          <div class={styles.stat}>
            <small>
              <Icon name="wind" />
              Wind
            </small>
            <b>{Math.round(c.wind_kmh)} km/h</b>
          </div>
          <div class={styles.stat}>
            <small>
              <Icon name="sun" />
              UV
            </small>
            <b>
              {c.uv_index} {c.uv_label}
            </b>
          </div>
        </div>
      </Card>

      <Card as="section" pad={false} class={styles.hourly}>
        <h2>
          Next 12 hours <span>Bars: chance of rain</span>
        </h2>
        <div class={styles.chart}>
          <div class={styles.hrs}>
            {hours.map((h, i) => (
              <div key={h.time} class={i === 0 ? styles.nowH : undefined}>
                <span>{hourLabel(h, i)}</span>
                <Icon name={conditionIcon(h.condition)} />
                <b>{Math.round(h.temp_c)}°</b>
                <div class={styles.bw}>
                  <div class={h.precip_pct >= 60 ? `${styles.bar} ${styles.hi}` : styles.bar} style={{ height: `${Math.max(4, h.precip_pct * 0.9)}px` }} />
                </div>
                <span class={styles.pop}>{h.precip_pct >= 20 ? `${h.precip_pct}%` : ''}</span>
              </div>
            ))}
          </div>
        </div>
      </Card>

      <Card as="section" pad={false} class={styles.daily}>
        <h2>This week</h2>
        <div class={styles.days}>
          {w.daily.slice(0, 7).map((d, i) => (
            <div key={d.date} class={i === 0 ? `${styles.d} ${styles.today}` : styles.d}>
              {dayLabel(d, i)}
              <Icon name={conditionIcon(d.condition)} />
              <div class={styles.t}>
                {Math.round(d.high_c)}° <span>{Math.round(d.low_c)}°</span>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
