// Form pieces shared by the recipe editor and the draft review: details, ingredient lines and steps.
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button, Icon, IconButton, TextArea, TextField } from '@fd/ui';
import { artFor, blankHeadsUp, blankIng, blankStep, fmtQty, isHead, type FormState, type HeadsUpRow, type IngRow, type StepRow } from './model.ts';
import { moved, useReorder } from './reorder.ts';
import { uploadRecipePhoto } from './photo.ts';
import styles from './form.module.css';

const EMOJIS = ['🍽️', '🍝', '🍲', '🍗', '🥩', '🐟', '🌮', '🥗', '🍳', '🥞', '🍰', '🍪', '🍚', '🥔', '🍕', '🥣'];
const MAX_TAGS = 12;

export type Patch = (p: Partial<FormState>) => void;

/**
 * Photo or emoji art, the emoji picker, and the device photo: add, change or remove it. A pick shows at once and uploads
 * behind it; a failed upload puts the previous photo back. The form gets the photo_key (null when removed). onBusy tells the parent while an upload runs, so it can hold Save.
 */
function PhotoBlock({ photoUrl, title, emoji, onEmoji, onPhoto, onBusy }: { photoUrl: string | null; title: string; emoji: string | null; onEmoji: (e: string) => void; onPhoto: Patch; onBusy?: (busy: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  /** object URL of the photo this block picked and holds in the form: revoked when replaced, removed or unmounted */
  const held = useRef<string | null>(null);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
      if (held.current) URL.revokeObjectURL(held.current);
    },
    [],
  );

  const shown = pending ?? photoUrl;
  const has = shown !== null;

  const uploading = (on: boolean) => {
    setBusy(on);
    onBusy?.(on);
  };

  const pick = async (picked: File) => {
    const url = URL.createObjectURL(picked);
    setPending(url);
    uploading(true);
    setFailed(false);
    let photoKey: string;
    try {
      photoKey = await uploadRecipePhoto(picked);
    } catch {
      URL.revokeObjectURL(url);
      uploading(false);
      if (alive.current) {
        setPending(null);
        setFailed(true);
      }
      return;
    }
    uploading(false);
    if (!alive.current) {
      URL.revokeObjectURL(url);
      return;
    }
    if (held.current) URL.revokeObjectURL(held.current);
    held.current = url;
    setPending(null);
    onPhoto({ photoKey, photoUrl: url });
  };

  const remove = () => {
    if (held.current) URL.revokeObjectURL(held.current);
    held.current = null;
    setFailed(false);
    onPhoto({ photoKey: null, photoUrl: null });
  };

  return (
    <div class={styles.photo}>
      <div class={styles.art} style={{ background: shown ? undefined : artFor(title) }}>
        {shown ? <img src={shown} alt="" /> : (emoji ?? '🍽️')}
      </div>
      <div class={styles.photoTx}>
        <b>{has ? 'Photo' : 'No photo'}</b>
        <div class={styles.photoActs}>
          <Button size="sm" icon="camera" disabled={busy} onClick={() => input.current?.click()}>
            {has ? 'Change photo' : 'Add photo'}
          </Button>
          {has ? (
            <Button size="sm" variant="ghost" icon="trash-2" disabled={busy} onClick={remove}>
              Remove photo
            </Button>
          ) : null}
        </div>
        {busy ? <span class={styles.photoNote}>Uploading…</span> : failed ? <span class={styles.photoErr} role="status">Photo not saved. Try again.</span> : null}
        <button type="button" class={styles.link} aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide emoji' : 'Pick an emoji'}
        </button>
      </div>
      {/* no capture attribute: the phone offers both the library and the camera */}
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const picked = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (picked) void pick(picked);
        }}
      />
      {open ? (
        <div class={styles.emojis} role="group" aria-label="Emoji">
          {EMOJIS.map((e) => (
            <button
              key={e}
              type="button"
              aria-pressed={emoji === e}
              onClick={() => {
                onEmoji(e);
                setOpen(false);
              }}
            >
              {e}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function TagsField({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [text, setText] = useState('');
  const add = () => {
    const t = text.trim();
    setText('');
    if (t && tags.length < MAX_TAGS && !tags.some((x) => x.toLowerCase() === t.toLowerCase())) onChange([...tags, t]);
  };
  return (
    <div class={styles.tags} role="group" aria-label="Tags">
      <span class={styles.label}>Tags</span>
      <div class={styles.chips}>
        {tags.map((t) => (
          <span key={t} class={styles.chip}>
            {t}
            <button type="button" aria-label={`Remove ${t}`} onClick={() => onChange(tags.filter((x) => x !== t))}>
              <Icon name="x" />
            </button>
          </span>
        ))}
        {tags.length < MAX_TAGS ? (
          <input
            class={styles.chipInput}
            aria-label="Add a tag"
            placeholder="+ Tag"
            maxLength={40}
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            onBlur={add}
          />
        ) : null}
      </div>
    </div>
  );
}

/** Title, photo, times, yield, source, tags and (for recipes) notes. `titleError` is shown under the title. */
export function DetailsFields({ form, patch, titleError, notes, onPhotoBusy }: { form: FormState; patch: Patch; titleError?: string; notes?: boolean; onPhotoBusy?: (busy: boolean) => void }) {
  return (
    <>
      <PhotoBlock photoUrl={form.photoUrl} title={form.title} emoji={form.emoji} onEmoji={(emoji) => patch({ emoji, emojiPicked: true })} onPhoto={patch} onBusy={onPhotoBusy} />
      <TextField label="Title" maxLength={200} value={form.title} error={titleError} onValue={(title) => patch({ title })} />
      <div class={styles.three}>
        <TextField label="Serves" type="number" inputMode="numeric" min={1} value={form.servings} onValue={(servings) => patch({ servings })} />
        <TextField label="Prep (min)" type="number" inputMode="numeric" min={0} value={form.prep} onValue={(prep) => patch({ prep })} />
        <TextField label="Cook (min)" type="number" inputMode="numeric" min={0} value={form.cook} onValue={(cook) => patch({ cook })} />
      </div>
      <TextField label="Yield" placeholder="Makes 24" maxLength={100} value={form.yield_text} onValue={(yield_text) => patch({ yield_text })} />
      <TextField label="Source" type="url" inputMode="url" placeholder="https://" value={form.source_url} onValue={(source_url) => patch({ source_url })} />
      <TagsField tags={form.tags} onChange={(tags) => patch({ tags })} />
      {notes ? <TextArea label="Notes" rows={3} value={form.notes} onValue={(notes) => patch({ notes })} /> : null}
    </>
  );
}

/** The reading of a line: amount and item in green, or the flag. Nothing while the line is being edited. */
function Parsed({ row }: { row: IngRow }) {
  if (isHead(row) || !row.raw.trim() || row.dirty) return null;
  if (row.flag === 'missing') return <span class={`${styles.parsed} ${styles.pRed}`}>No amount</span>;
  if (row.flag === 'guessed') return <span class={`${styles.parsed} ${styles.pAmber}`}>Amount guessed</span>;
  if (row.flag === 'unparsed' || !row.item) return <span class={`${styles.parsed} ${styles.pAmber}`}>Check this line</span>;
  if (row.qty == null) return <span class={`${styles.parsed} ${styles.pAmber}`}>No amount</span>;
  return (
    <span class={styles.parsed}>
      <b>{[fmtQty(row.qty), row.unit].filter(Boolean).join(' ')}</b> {row.item}
    </span>
  );
}

/** Ingredient lines, edited in place. A line starting with "#" is a group heading. Lines are read again on save. */
export function IngredientsField({ rows, onChange }: { rows: IngRow[]; onChange: (rows: IngRow[]) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    list.current?.querySelector<HTMLInputElement>(`[data-key="${focus}"] input`)?.focus();
    setFocus(null);
  }, [focus]);

  const add = (group: boolean) => {
    const row = blankIng(group ? '# ' : '');
    onChange([...rows, row]);
    setFocus(row.key);
  };
  const update = (key: string, p: Partial<IngRow>) => onChange(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const remove = (key: string) => onChange(rows.filter((r) => r.key !== key));
  const { handleProps } = useReorder(list, rows.length, (from, to) => onChange(moved(rows, from, to)));

  return (
    <>
      <ul class={styles.lines} ref={list}>
        {rows.map((r, i) => (
          <li key={r.key} data-key={r.key} class={`${styles.ing}${isHead(r) ? ` ${styles.head}` : ''}${r.flag === 'missing' && !r.dirty ? ` ${styles.miss}` : ''}`}>
            <input
              class={styles.raw}
              value={r.raw}
              placeholder={isHead(r) ? '# Group name' : '2 tbsp olive oil'}
              aria-label={isHead(r) ? 'Group name' : 'Ingredient'}
              onInput={(e) => update(r.key, { raw: e.currentTarget.value, dirty: true, flag: undefined })}
            />
            <span class={styles.meta}>
              <Parsed row={r} />
              <span class={styles.acts}>
                <IconButton size="sm" variant="ghost" icon="grip-vertical" aria-label="Drag to reorder" aria-keyshortcuts="ArrowUp ArrowDown" class={styles.grip} {...handleProps(i)} />
                <IconButton size="sm" variant="ghost" icon="x" aria-label="Remove line" onClick={() => remove(r.key)} />
              </span>
            </span>
          </li>
        ))}
      </ul>
      <div class={styles.addRow}>
        <Button size="sm" icon="plus" onClick={() => add(false)}>
          Add ingredient
        </Button>
        <Button size="sm" icon="plus" onClick={() => add(true)}>
          Add group
        </Button>
      </div>
    </>
  );
}

const grow = (el: HTMLTextAreaElement) => {
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
};

/** Numbered steps, each a growing text box. */
export function StepsField({ steps, onChange }: { steps: StepRow[]; onChange: (steps: StepRow[]) => void }) {
  const list = useRef<HTMLOListElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    list.current?.querySelector<HTMLTextAreaElement>(`[data-key="${focus}"] textarea`)?.focus();
    setFocus(null);
  }, [focus]);

  const add = () => {
    const row = blankStep();
    onChange([...steps, row]);
    setFocus(row.key);
  };
  const update = (key: string, text: string) => onChange(steps.map((s) => (s.key === key ? { ...s, text } : s)));
  const remove = (key: string) => onChange(steps.filter((s) => s.key !== key));
  const { handleProps } = useReorder(list, steps.length, (from, to) => onChange(moved(steps, from, to)));

  return (
    <>
      <ol class={styles.lines} ref={list}>
        {steps.map((s, i) => (
          <li key={s.key} data-key={s.key} class={`${styles.ing} ${styles.step}`}>
            <span class={styles.n}>{i + 1}</span>
            <textarea
              class={styles.stepText}
              rows={1}
              value={s.text}
              aria-label={`Step ${i + 1}`}
              ref={(el) => {
                if (el) grow(el);
              }}
              onInput={(e) => {
                grow(e.currentTarget);
                update(s.key, e.currentTarget.value);
              }}
            />
            <span class={styles.meta}>
              <span class={styles.acts}>
                <IconButton size="sm" variant="ghost" icon="grip-vertical" aria-label="Drag to reorder" aria-keyshortcuts="ArrowUp ArrowDown" class={styles.grip} {...handleProps(i)} />
                <IconButton size="sm" variant="ghost" icon="x" aria-label="Remove step" onClick={() => remove(s.key)} />
              </span>
            </span>
          </li>
        ))}
      </ol>
      <div class={styles.addRow}>
        <Button size="sm" icon="plus" onClick={add}>
          Add step
        </Button>
      </div>
    </>
  );
}

/** Advance prep shown above the ingredients ("Marinate for 24 hours"). Editing a line drops the stored reading so the server reads it again. */
export function HeadsUpField({ rows, onChange }: { rows: HeadsUpRow[]; onChange: (rows: HeadsUpRow[]) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    list.current?.querySelector<HTMLInputElement>(`[data-key="${focus}"] input`)?.focus();
    setFocus(null);
  }, [focus]);

  const add = () => {
    const row = blankHeadsUp();
    onChange([...rows, row]);
    setFocus(row.key);
  };
  return (
    <div class={styles.tags}>
      <span class={styles.label}>Heads up</span>
      {rows.length ? (
        <ul class={styles.lines} ref={list}>
          {rows.map((r) => (
            <li key={r.key} data-key={r.key} class={`${styles.ing} ${styles.headsUpRow}`}>
              <input
                class={styles.raw}
                value={r.text}
                maxLength={120}
                placeholder="Marinate for 24 hours"
                aria-label="Heads up"
                onInput={(e) => onChange(rows.map((x) => (x.key === r.key ? { key: x.key, text: e.currentTarget.value } : x)))}
              />
              <IconButton size="sm" variant="ghost" icon="x" aria-label="Remove heads up" onClick={() => onChange(rows.filter((x) => x.key !== r.key))} />
            </li>
          ))}
        </ul>
      ) : null}
      <div class={styles.addRow}>
        {rows.length < 5 ? (
          <Button size="sm" icon="plus" onClick={add}>
            Add heads up
          </Button>
        ) : null}
      </div>
      <p class={styles.hint}>Prep that has to start well ahead, like marinating or soaking. Shown above the ingredients, and a reminder appears on Today when the meal is planned.</p>
    </div>
  );
}
