// The add menu for a day: pick the meal (Dinner by default), then Recipe (opens Recipes in select mode), Note, Leftovers or
// Eat out. A popover anchored to the tapped item on wide screens, the 'add-meal' bottom sheet on phones. Both draw AddMealPanel.
// Notes, Leftovers and Eat out are free-text dishes ("Leftovers: Chili", "Eat out: Pizzeria"); only Recipe goes through Recipes.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { MealEntry, MealsResponse, MealType } from '@fd/shared';
import { Button, Segmented, TextArea, TextField, toast } from '@fd/ui';
import { useQuery } from '../../data.ts';
import { navigate } from '../../router.ts';
import { useWhoIsAdding, WhoIsAddingRow } from '../../shell/WhoIsAdding.tsx';
import { addDish, saveText, type Dish } from './plan.ts';
import styles from './AddMeal.module.css';
import { addDays, dayLabel, EAT_OUT, LEFTOVERS, mealArt, mealHref, MEAL_LABEL, weekKey, weekStart } from './weeks.ts';

const MEAL_OPTIONS: { value: MealType; label: string }[] = [
  { value: 'breakfast', label: 'Breakfast' },
  { value: 'lunch', label: 'Lunch' },
  { value: 'dinner', label: 'Dinner' },
];
const MAX_TEXT = 200;

type Step = 'menu' | 'note' | 'leftovers' | 'eatout';

export interface AddMealPanelProps {
  date: string;
  meal: MealType;
  /** edit this free-text dish instead of adding (the phone note editor) */
  edit?: MealEntry;
  /** the add has been made or cancelled: close the popover or sheet */
  onClose: () => void;
  /** wide screens select the new dish in the schedule */
  select?: boolean;
  /** open on this option instead of the menu (Today's Leftovers and Eat out buttons) */
  step?: Exclude<Step, 'menu'>;
}

export function AddMealPanel({ date, meal: meal0, edit, onClose, select, step: step0 }: AddMealPanelProps) {
  const [meal, setMeal] = useState<MealType>(meal0);
  const [step, setStep] = useState<Step>(edit ? 'note' : (step0 ?? 'menu'));
  const [text, setText] = useState(edit?.free_text ?? '');
  const [where, setWhere] = useState('');
  const [who, setWho] = useWhoIsAdding();
  const label = MEAL_LABEL[meal].toLowerCase();

  const add = (dish: Dish, what: string) => {
    onClose();
    const run = (): void => {
      addDish(date, meal, dish, { added_by: who }).then(
        (saved) => {
          if (select) navigate(mealHref(date, meal, saved.position));
          else toast(`${what} added to ${dayLabel(date)} ${label}`, { kind: 'success' });
        },
        () => toast("Couldn't save that. Nothing was added.", { kind: 'error', action: { label: 'Try again', onClick: run } }),
      );
    };
    run();
  };
  const addText = (t: string, what: string) => {
    const free_text = t.trim().slice(0, MAX_TEXT);
    if (free_text) add({ free_text }, what);
  };
  const saveNote = () => {
    const t = text.trim().slice(0, MAX_TEXT);
    if (!t || !edit) return;
    onClose();
    saveText(edit, t).catch(() => toast("Couldn't save that note. Try again.", { kind: 'error' }));
  };

  const options: { id: Step | 'recipe'; icon: string; title: string; hint: string }[] = [
    { id: 'recipe', icon: '📖', title: 'Recipe', hint: 'Pick from Recipes' },
    { id: 'note', icon: '📝', title: 'Note', hint: 'Anything, e.g. Dinner at Grandma’s' },
    { id: 'leftovers', icon: '🍱', title: LEFTOVERS, hint: 'From an earlier dinner this week' },
    { id: 'eatout', icon: '🍽️', title: EAT_OUT, hint: 'Restaurant or takeout' },
  ];

  if (step === 'note') {
    return (
      <div class={styles.form}>
        {edit ? null : <BackButton onClick={() => setStep('menu')} />}
        <TextArea autofocus rows={3} aria-label="Note" placeholder="Anything, e.g. Dinner at Grandma’s" maxLength={MAX_TEXT} value={text} onValue={setText} />
        <Button variant="primary" block disabled={!text.trim() || (!!edit && text.trim() === edit.free_text)} onClick={() => (edit ? saveNote() : addText(text, 'Note'))}>
          {edit ? 'Save note' : `Add to ${dayLabel(date)} ${label}`}
        </Button>
        {edit ? null : <WhoIsAddingRow value={who} onChange={setWho} />}
      </div>
    );
  }
  if (step === 'eatout') {
    const name = where.trim();
    return (
      <form
        class={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          addText(name ? `${EAT_OUT}: ${name}` : EAT_OUT, EAT_OUT);
        }}
      >
        <BackButton onClick={() => setStep('menu')} />
        <TextField autofocus aria-label="Restaurant" placeholder="Restaurant or takeout (optional)" maxLength={MAX_TEXT - 10} value={where} onValue={setWhere} />
        <Button type="submit" variant="primary" block>
          Add to {dayLabel(date)} {label}
        </Button>
        <WhoIsAddingRow value={who} onChange={setWho} />
      </form>
    );
  }
  if (step === 'leftovers') {
    return (
      <div class={styles.form}>
        <BackButton onClick={() => setStep('menu')} />
        <LeftoversPick date={date} onPick={(title) => addText(title ? `${LEFTOVERS}: ${title}` : LEFTOVERS, LEFTOVERS)} />
        <WhoIsAddingRow value={who} onChange={setWho} />
      </div>
    );
  }
  return (
    <div class={styles.menu}>
      <Segmented class={styles.seg} label="Meal" options={MEAL_OPTIONS} value={meal} onChange={setMeal} />
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          class={styles.opt}
          onClick={() => {
            if (o.id === 'recipe') {
              onClose();
              navigate(`/recipes?pick=${date}&meal=${meal}`);
            } else setStep(o.id);
          }}
        >
          <span class={styles.ic} aria-hidden="true">
            {o.icon}
          </span>
          <span>
            <b>{o.title}</b>
            <small>{o.hint}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" icon="chevron-left" class={styles.back} onClick={onClick}>
      Back
    </Button>
  );
}

/** Dinners already planned in the days before `date` this week and last week, most recent first. */
function LeftoversPick({ date, onPick }: { date: string; onPick: (title: string) => void }) {
  const monday = weekStart(date);
  const thisWeek = useQuery<MealsResponse>(weekKey(monday), { poll: false });
  const lastWeek = useQuery<MealsResponse>(weekKey(addDays(monday, -7)), { poll: false });
  const loaded = thisWeek.data.value && lastWeek.data.value;
  const dinners = [...(lastWeek.data.value?.entries ?? []), ...(thisWeek.data.value?.entries ?? [])]
    .filter((e) => e.meal === 'dinner' && e.date < date && !e.title.toLowerCase().startsWith('eat out'))
    .reverse()
    .slice(0, 8);
  return (
    <div class={styles.picks} aria-busy={!loaded}>
      <button type="button" class={styles.opt} onClick={() => onPick('')}>
        <span class={styles.ic} aria-hidden="true">
          🍱
        </span>
        <span>
          <b>Just leftovers</b>
          <small>Without naming a dish</small>
        </span>
      </button>
      {dinners.map((e) => (
        <button key={e.id} type="button" class={styles.opt} onClick={() => onPick(e.title.replace(/^leftovers:\s*/i, ''))}>
          <span class={styles.ic} style={{ background: mealArt(e).background }} aria-hidden="true">
            {e.photo_url ? <img src={e.photo_url} alt="" /> : mealArt(e).emoji}
          </span>
          <span>
            <b>{e.title}</b>
            <small>{dayLabel(e.date)}</small>
          </span>
        </button>
      ))}
      {loaded && !dinners.length ? <p class={styles.none}>No earlier dinners planned this week or last.</p> : null}
    </div>
  );
}

/** Wide screens: the panel as a popover next to the item that was tapped. Closes on Escape or a press outside. */
export function AddMealPopover({ date, meal, anchor, onClose }: { date: string; meal: MealType; anchor: HTMLElement; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    const a = anchor.getBoundingClientRect();
    const w = 320;
    const h = ref.current?.offsetHeight ?? 380;
    const right = a.right + 10;
    // beside the item when there is room, else under it
    const left = right + w + 8 <= window.innerWidth ? right : Math.max(8, Math.min(a.left, window.innerWidth - w - 8));
    const top = right + w + 8 <= window.innerWidth ? a.top - 24 : a.bottom + 8;
    setPos({ left, top: Math.max(8, Math.min(top, window.innerHeight - h - 8)) });
  }, [anchor]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('pointerdown', down, true);
    addEventListener('keydown', key);
    return () => {
      removeEventListener('pointerdown', down, true);
      removeEventListener('keydown', key);
    };
  }, [anchor, onClose]);

  return (
    <div ref={ref} class={styles.pop} role="dialog" aria-label={`Add to ${dayLabel(date)}`} style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { visibility: 'hidden', left: '0', top: '0' }}>
      <div class={styles.hd}>Add to {dayLabel(date)}</div>
      <AddMealPanel date={date} meal={meal} onClose={onClose} select />
    </div>
  );
}
