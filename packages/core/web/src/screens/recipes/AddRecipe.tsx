// /recipes/add: where the phone's share sheet lands (manifest share_target, and the iOS Shortcut in docs/ios-shortcut.md).
// The import starts on load behind the full-screen overlay. A share with only text (no link) is imported as text. A recipe opens for review at /drafts/:id. A social post whose
// caption can't be read (Instagram, logged out) opens the "From a caption" step with the link attached. Any other
// failure opens the link step with the message.
import { useEffect } from 'preact/hooks';
import { current, navigate } from '../../router.ts';
import { openSheet } from '../../sheets.ts';
import { importAny, importLink, importShared } from './form/import.ts';
import { sharedCaption, sharedId, sharedLink, sharedText } from './form/shared.ts';
import { runImportOverlay, sourceOfInput, type OverlayResult } from './ImportOverlay.tsx';

/** What the overlay came back with. `paste` means the person wants to paste the text instead. */
type Shared = OverlayResult;

/** One import per share per page load: a re-render or a remount waits for the same request, not a second POST. */
let pending: { key: string; outcome: Promise<Shared> } | null = null;
function importOnce(id: string | null, url: string | null, text: string | undefined, shared: string): Promise<Shared> {
  const key = `${id ?? ''}\n${url ?? ''}\n${text ?? ''}\n${shared}`;
  if (pending?.key !== key) {
    pending = {
      key,
      outcome: id
        ? runImportOverlay('link', (signal) => importShared(id, signal))
        : url
          ? runImportOverlay(sourceOfInput(url), (signal) => importLink(url, text, signal))
          : runImportOverlay('text', (signal) => importAny(shared, signal)),
    };
  }
  return pending.outcome;
}

export default function AddRecipe() {
  const q = current.value.query;
  const url = sharedLink(q);
  const text = sharedCaption(q);
  const shared = sharedText(q);
  const id = sharedId(q);
  const canImport = !!id || !!url || shared.length >= 10;

  useEffect(() => {
    if (!canImport) {
      openSheet('add-recipe', { url: '' });
      navigate('/recipes', { replace: true });
      return;
    }
    let live = true;
    void importOnce(id, url, text, shared).then((r) => {
      if (!live) return;
      const o = r.kind === 'done' ? r.outcome : null;
      if (o?.kind === 'draft') {
        navigate(`/drafts/${o.draft.id}`, { replace: true });
      } else if (o?.kind === 'caption') {
        openSheet('add-recipe', { sourceUrl: o.source_url, sourceSite: o.source_site });
        navigate('/recipes', { replace: true });
      } else {
        // cancelled or "paste the text instead": the sheet opens with the link attached to a box for the text
        openSheet('add-recipe', { url: url ?? '', text: url ? '' : shared, paste: r.kind === 'paste' });
        navigate('/recipes', { replace: true });
      }
    });
    return () => {
      live = false;
    };
  }, []);

  // the full-screen overlay (ImportOverlay) shows the progress
  return null;
}
