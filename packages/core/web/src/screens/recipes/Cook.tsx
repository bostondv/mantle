// Cook mode (design/mocks/cook.html). One step at a time, large type, bare chrome (no rail, tab bar or top bar).
// Times in a step start timers (several at once, counting down in the top bar). The screen stays awake while the
// Wake Lock is granted. The last step's Done logs the recipe as cooked and goes back to its page.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Recipe as RecipeT } from '@fd/shared';
import { Button, ButtonSpinner, EmptyState, Icon, Skeleton, toast } from '@fd/ui';
import { api, ApiError } from '../../api.ts';
import { useQuery } from '../../data.ts';
import { current, navigate } from '../../router.ts';
import { usePageHeader } from '../../shell/header.ts';
import { analyseStep, StepText, stepIngredients } from './view/steps.tsx';
import styles from './Cook.module.css';

interface Timer {
  id: number;
  label: string;
  end: number;
}

/** 4:05, or 1:04:05 past an hour. */
function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** The Screen Wake Lock API, where the browser has it (typed here: not every TypeScript lib includes it). */
interface WakeSentinel {
  release: () => Promise<void>;
  addEventListener: (type: 'release', fn: () => void) => void;
}
type WakeNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeSentinel> } };

export default function Cook() {
  // Keyed by id: a different recipe starts at step one.
  const id = current.value.params.id ?? '';
  const scaled = Number(current.value.query.get('servings'));
  return <CookView key={id} id={id} servings={Number.isInteger(scaled) && scaled > 0 ? scaled : undefined} />;
}

function CookView({ id, servings }: { id: string; servings?: number }) {
  const base = `/api/recipes/${encodeURIComponent(id)}`;
  const q = useQuery<RecipeT>(servings ? `${base}?servings=${servings}` : base);
  const r = q.data.value;
  const [i, setI] = useState(0);
  const [timers, setTimers] = useState<Timer[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [awake, setAwake] = useState(false);
  const [saving, setSaving] = useState(false);
  const seq = useRef(0);

  usePageHeader({ bare: true });

  // Wake Lock: held while this screen is visible, re-taken when the tab comes back.
  useEffect(() => {
    const nav = navigator as WakeNavigator;
    if (!nav.wakeLock) return;
    let sentinel: WakeSentinel | null = null;
    let gone = false;
    const take = () => {
      if (gone || document.visibilityState !== 'visible' || sentinel) return;
      nav
        .wakeLock!.request('screen')
        .then((s) => {
          if (gone) {
            void s.release();
            return;
          }
          sentinel = s;
          setAwake(true);
          s.addEventListener('release', () => {
            sentinel = null;
            setAwake(false);
          });
        })
        .catch(() => {
          /* refused (battery saver, or the page is hidden): cook mode still works */
        });
    };
    const onVisible = () => take();
    take();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release();
    };
  }, []);

  // Timers: tick once a second while any run; a finished one tells the cook and leaves the bar.
  const running = timers.length > 0;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    const done = timers.filter((t) => t.end <= now);
    if (!done.length) return;
    setTimers((ts) => ts.filter((t) => t.end > now));
    for (const t of done) toast(`${t.label} timer is done`, { kind: 'success', duration: 8000 });
    navigator.vibrate?.([300, 150, 300]);
  }, [now]);

  const startTimer = (label: string, seconds: number) => {
    const t = Date.now();
    setTimers((ts) => [...ts, { id: ++seq.current, label, end: t + seconds * 1000 }]);
    setNow(t);
  };
  const dismiss = (timer: Timer) => setTimers((ts) => ts.filter((t) => t.id !== timer.id));

  if (!r) {
    if (q.error.value instanceof ApiError && q.error.value.status === 404) {
      return (
        <div class={styles.msg}>
          <EmptyState icon="utensils" title="Recipe not found" action={<Button variant="primary" href="/recipes">Back to recipes</Button>}>
            It may have been deleted.
          </EmptyState>
        </div>
      );
    }
    if (q.error.value) {
      return (
        <div class={styles.msg}>
          <EmptyState icon="wifi" title="Couldn’t load this recipe" action={<Button variant="primary" onClick={() => void q.refresh()}>Try again</Button>}>
            Check the connection and try again.
          </EmptyState>
        </div>
      );
    }
    return (
      <div class={styles.msg} aria-busy="true">
        <Skeleton height={44} width="60%" />
        <Skeleton height={160} radius={20} />
      </div>
    );
  }

  const steps = r.steps;
  const n = steps.length;
  if (n === 0) {
    return (
      <div class={styles.msg}>
        <EmptyState icon="book-open" title="No steps yet" action={<Button variant="primary" href={`/recipes/${encodeURIComponent(id)}`}>Back to the recipe</Button>}>
          Add the steps in Edit, then start cooking again.
        </EmptyState>
      </div>
    );
  }

  const at = Math.min(i, n - 1);
  const last = at === n - 1;
  const segs = analyseStep(steps[at]!.text, r.ingredients);
  const used = new Set(stepIngredients(segs));
  const usedItems = r.ingredients.flatMap((g, k) => (used.has(k) ? [g] : []));
  const serves = servings ?? r.servings ?? null;

  const finish = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await api.post(`${base}/cooked`, {});
      toast(`${r.title} logged as cooked`, { kind: 'success' });
      navigate(`/recipes/${encodeURIComponent(id)}`);
    } catch {
      setSaving(false);
      toast("Couldn't log that. Try again.", { kind: 'error' });
    }
  };

  return (
    <div class={styles.frame}>
      <header class={styles.top}>
        <a class={styles.x} href={`/recipes/${encodeURIComponent(id)}`} aria-label="Leave cook mode">
          <Icon name="x" />
        </a>
        <h1 class={styles.title}>
          {r.title}
          <small>Cooking{serves ? ` · ${serves} servings` : ''}</small>
        </h1>
        <div class={styles.grow} />
        {awake ? (
          <span class={styles.awake}>
            <span class={styles.dot} />
            Screen stays on
          </span>
        ) : null}
        {timers.map((t) => (
          <span key={t.id} class={styles.timer}>
            <i>
              <Icon name="timer" />
            </i>
            <small>{t.label}</small>
            <span>{clock(t.end - now)}</span>
            <button type="button" class={styles.drop} aria-label={`Stop the ${t.label} timer`} onClick={() => dismiss(t)}>
              <Icon name="x" />
            </button>
          </span>
        ))}
      </header>

      <div class={styles.body}>
        <aside class={styles.side} aria-label="Ingredients">
          <h3>Ingredients</h3>
          <ul class={styles.ings}>
            {r.ingredients.map((g, k) => (
              <li key={g.id ?? k} class={used.has(k) ? styles.now : undefined}>
                <span class={styles.q}>{g.qty_text ?? ''}</span>
                <span>{g.item ?? g.raw}</span>
              </li>
            ))}
          </ul>
        </aside>

        <section class={styles.stage} aria-live="polite">
          <div class={styles.count}>
            Step {at + 1} of {n}
            <span class={styles.dots} aria-hidden="true">
              {steps.map((_, k) => (
                <i key={k} class={k < at ? styles.done : k === at ? styles.on : undefined} />
              ))}
            </span>
          </div>
          {usedItems.length ? (
            <div class={styles.chips}>
              {usedItems.map((g) => (
                <span key={g.id ?? g.raw} class={styles.chip}>
                  {g.qty_text ? <b>{g.qty_text}</b> : null}
                  {g.item ?? g.raw}
                </span>
              ))}
            </div>
          ) : null}
          <div class={styles.text}>
            <StepText segs={segs} big onTime={startTimer} />
          </div>
          {last ? (
            <div class={styles.next}>Last step. Tap Done when it’s on the table.</div>
          ) : (
            <div class={styles.next}>
              <b>Next:</b> {steps[at + 1]!.text}
            </div>
          )}
          <div class={styles.hint}>
            <span>
              <Icon name="timer" />
              Tap a time to start a timer
            </span>
          </div>
        </section>
      </div>

      <nav class={styles.cnav} aria-label="Steps">
        <button type="button" class={styles.prev} disabled={at === 0} onClick={() => setI(at - 1)}>
          <Icon name="chevron-left" />
          Back
        </button>
        {last ? (
          <button type="button" class={`${styles.forward}${saving ? ' fd-loading' : ''}`} disabled={saving} aria-busy={saving || undefined} onClick={() => void finish()}>
            Done
            {saving ? <ButtonSpinner /> : null}
          </button>
        ) : (
          <button type="button" class={styles.forward} onClick={() => setI(at + 1)}>
            Next step
            <Icon name="chevron-right" />
          </button>
        )}
      </nav>
    </div>
  );
}
