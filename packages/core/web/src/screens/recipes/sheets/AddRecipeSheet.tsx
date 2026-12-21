// "Add a recipe" (add-recipe.html). Paste a link or any text in one box, scan a photo (not on the frame), type it in, or on the
// frame continue on a phone with a QR code. Every import opens as a draft in review (/drafts/:id).
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Draft } from '@fd/shared';
import { Button, Icon, Sheet, Spinner, toast } from '@fd/ui';
import { api } from '../../../api.ts';
import { useIsFrame } from '../../../layout.ts';
import { navigate } from '../../../router.ts';
import { openSheet, type SheetProps } from '../../../sheets.ts';
import { IMPORT_FILE_ACCEPT, importAny, importCaptionText, importFile, importMessage, normaliseUrl, postPhoto, reasonOf, shrinkPhoto, type LinkOutcome } from '../form/import.ts';
import { runImportOverlay, sourceOfInput, type ImportSource } from '../ImportOverlay.tsx';
import styles from './AddRecipeSheet.module.css';

type Busy = 'any' | 'photo' | 'file' | null;

/** An option row: icon, title and a line of help. `tone` is the icon's [background, colour]. */
function Head({ icon, tone, title, children }: { icon: string; tone: [string, string]; title: string; children: ComponentChildren }) {
  return (
    <>
      <span class={styles.ic} style={{ background: tone[0], color: tone[1] }}>
        <Icon name={icon} />
      </span>
      <span>
        <b>{title}</b>
        <small>{children}</small>
      </span>
    </>
  );
}

/** The page this caption belongs to, when a social post's caption was needed (see /recipes/add). */
interface Source {
  url: string;
  site: string;
}
/** A link as it reads on screen: no scheme, no "www.", shortened. */
const linkLabel = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/, '').slice(0, 48);

/**
 * `url` or `text` (optional) pre-fill the box, e.g. from a shared link at /recipes/add. `sourceUrl` and `sourceSite` mean a
 * social post's caption is needed: the box asks for it, with that link attached. `error` shows a message from the last try,
 * and `reason` (the Worker's short "Why") under it.
 * Nothing is imported until Import; the work runs behind the full-screen ImportOverlay (with Cancel).
 */
export default function AddRecipeSheet({ close, url: startUrl, text: startText, paste: startPaste, sourceUrl, sourceSite, error: startError, reason: startReason }: SheetProps) {
  const frame = useIsFrame();
  const [from, setFrom] = useState<Source | null>(typeof sourceUrl === 'string' && typeof sourceSite === 'string' ? { url: sourceUrl, site: sourceSite } : null);
  const [input, setInput] = useState(() => {
    const joined = [startUrl, startText].filter((x): x is string => typeof x === 'string' && x !== '').join('\n');
    // "Paste the text instead": the link stays at the top (the Worker keeps it as the source) with room for the text below
    return startPaste && joined ? `${joined}\n\n` : joined;
  });
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (startPaste) area.current?.focus();
  }, []);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(typeof startError === 'string' ? startError : null);
  // The Worker's reason for `error` (only ever set with an import error; cleared with it)
  const [reason, setReason] = useState<string | null>(typeof startReason === 'string' ? startReason : null);
  const [handoff, setHandoff] = useState<Draft | null>(null);
  const [handoffFailed, setHandoffFailed] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const doc = useRef<HTMLInputElement>(null);

  // On the frame: a blank draft on the server, shown as a QR code to finish on a phone.
  useEffect(() => {
    if (!frame) return;
    let live = true;
    api.post<Draft>('/api/drafts').then(
      (d) => {
        if (live) setHandoff(d);
      },
      () => {
        if (live) setHandoffFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [frame]);

  const opened = (d: Draft) => navigate(`/drafts/${d.id}`);
  const failed = (e: unknown) => {
    setBusy(null);
    setError(importMessage(e));
    setReason(reasonOf(e) ?? null);
  };

  /** The sheet closes while the overlay runs (the overlay is a top-layer dialog of its own). To come back to the box, it
   * is opened again with what was typed. */
  const reopen = (extra: Record<string, unknown> = {}) =>
    openSheet('add-recipe', { url: input.trim(), ...(from ? { sourceUrl: from.url, sourceSite: from.site } : {}), ...extra });

  /** Runs an import behind the overlay. Cancel brings the sheet back as it was. */
  const run = async (kind: Exclude<Busy, null>, source: ImportSource, task: (signal: AbortSignal) => Promise<LinkOutcome>) => {
    setBusy(kind);
    setError(null);
    setReason(null);
    close();
    const r = await runImportOverlay(source, task);
    // `close` unmounted this sheet; only module-level calls from here on
    if (r.kind === 'paste') {
      // keep the link, add room for the text
      reopen({ paste: true });
      return;
    }
    if (r.kind !== 'done') {
      reopen();
      return;
    }
    const o = r.outcome;
    if (o.kind === 'draft') opened(o.draft);
    else if (o.kind === 'caption') openSheet('add-recipe', { sourceUrl: o.source_url, sourceSite: o.source_site });
    else reopen({ error: o.message, reason: o.reason });
  };

  const importInput = () => {
    const text = input.trim();
    if (text.length < 3) {
      setError('Paste a link, or the recipe text.');
      setReason(null);
      return;
    }
    const isText = !/https?:\/\//i.test(text) && (/\s/.test(text) || !normaliseUrl(text));
    if (isText && text.length < 10) {
      setError('Paste the whole recipe text, with its ingredients and steps.');
      setReason(null);
      return;
    }
    void run('any', sourceOfInput(text), (signal) => (from ? importCaptionText(text, from, signal) : importAny(text, signal)));
  };

  const onDoc = (picked: File) => {
    if (picked.size > 10 * 1024 * 1024) {
      setError(importMessage(new Error('too_large')));
      setReason(null);
      return;
    }
    void run('file', /\.pdf$/i.test(picked.name) ? 'pdf' : 'file', (signal) => importFile(picked, signal));
  };

  const onPhoto = async (picked: File) => {
    setBusy('photo');
    setError(null);
    setReason(null);
    let body: FormData;
    try {
      body = new FormData();
      body.append('file', await shrinkPhoto(picked), 'recipe.jpg');
    } catch (e) {
      failed(e);
      return;
    }
    close();
    const r = await runImportOverlay('photo', async (): Promise<LinkOutcome> => {
      try {
        return { kind: 'draft', draft: await postPhoto(body) };
      } catch (e) {
        return { kind: 'error', message: importMessage(e), reason: reasonOf(e) };
      }
    });
    if (r.kind === 'done' && r.outcome.kind === 'draft') opened(r.outcome.draft);
    else reopen(r.kind === 'done' && r.outcome.kind === 'error' ? { error: r.outcome.message, reason: r.outcome.reason } : {});
  };

  const busyNow = busy !== null;

  return (
    <Sheet title="Add a recipe" size="lg" onClose={close}>
      <div class={`${styles.wrap}${frame ? ` ${styles.framed}` : ''}`}>
        <div class={styles.opts}>
          <div class={`${styles.opt} ${styles.on}`}>
            <div class={styles.head}>
              <Head icon="link" tone={['#E4EEFB', '#1B408F']} title="Paste a link or text">
                Recipe sites, YouTube, Instagram, TikTok, or a copied message
              </Head>
            </div>
            <div class={styles.area}>
              {from ? (
                <>
                  <p class={styles.source}>
                    <Icon name="link" /> From {from.site}: {linkLabel(from.url)}
                  </p>
                  <p class={styles.hint}>{from.site} doesn't share its text — copy the caption from the post and paste it here.</p>
                </>
              ) : null}
              <textarea
                ref={area}
                class={styles.field}
                rows={4}
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellcheck={false}
                placeholder={from ? 'Paste the whole caption, with its ingredients and steps' : 'Paste a link, or the recipe text'}
                aria-label="Recipe link or text"
                value={input}
                disabled={busyNow}
                onInput={(e) => setInput(e.currentTarget.value)}
              />
              <div class={styles.foot}>
                <Button variant="primary" size="lg" class={styles.go} disabled={busyNow} onClick={importInput}>
                  Import
                </Button>
              </div>
            </div>
          </div>

          {frame ? null : (
            <div class={styles.opt}>
              <button type="button" class={styles.head} disabled={busyNow} onClick={() => file.current?.click()}>
                <Head icon="camera" tone={['#E1F3EA', '#115D3E']} title="Scan a photo">
                  {busy === 'photo' ? (
                    <span class={styles.reading}>
                      <Spinner size={14} label="Reading the photo" /> Reading the photo…
                    </span>
                  ) : (
                    'Cookbook page, recipe card, screenshot'
                  )}
                </Head>
              </button>
              <input
                ref={file}
                type="file"
                accept="image/*"
                capture="environment"
                hidden
                onChange={(e) => {
                  const picked = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (picked) void onPhoto(picked);
                }}
              />
            </div>
          )}

          {frame ? null : (
            <div class={styles.opt}>
              <button type="button" class={styles.head} disabled={busyNow} onClick={() => doc.current?.click()}>
                <Head icon="type" tone={['#EDE9FC', '#432D9B']} title="Choose a file">
                  PDF, text or Markdown
                </Head>
              </button>
              <input
                ref={doc}
                type="file"
                accept={IMPORT_FILE_ACCEPT}
                hidden
                onChange={(e) => {
                  const picked = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (picked) onDoc(picked);
                }}
              />
            </div>
          )}

          <div class={styles.opt}>
            <button
              type="button"
              class={styles.head}
              disabled={busyNow}
              onClick={() => {
                navigate('/recipes/new');
                close();
              }}
            >
              <Head icon="pencil" tone={['#FBF0D9', '#7F4C05']} title="Type it in">
                Family recipes. Long ones are easier on a phone.
              </Head>
            </button>
          </div>

          {error ? (
            <p class={styles.err} role="alert">
              {error}
              {reason ? <span class={styles.reason}>Why: {reason}</span> : null}
            </p>
          ) : null}
          <p class={styles.note}>
            <Icon name="sparkles" />
            Every import opens as a draft to check before it’s saved. Text and photos are read by AI.
          </p>
        </div>

        {frame ? (
          <aside class={styles.hand} aria-label="Continue on your phone">
            {handoff ? (
              <img
                class={styles.qr}
                src={`/api/qr?text=${encodeURIComponent(`${location.origin}/drafts/${handoff.id}`)}`}
                width={150}
                height={150}
                alt="QR code: open this draft on your phone"
              />
            ) : handoffFailed ? (
              <small>Couldn’t make a code. Close this and try again.</small>
            ) : (
              <Spinner label="Making a code" />
            )}
            <b>Continue on your phone</b>
            <small>Open this draft on a phone to photograph a cookbook page, paste from another app, or type a long recipe. It comes back here for review.</small>
          </aside>
        ) : null}
      </div>
    </Sheet>
  );
}
