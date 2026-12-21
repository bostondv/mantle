import { useEffect, useState } from 'preact/hooks';

export interface ToastOptions {
  kind?: 'info' | 'success' | 'error';
  /** ms before it disappears (default 4000; errors 6000). */
  duration?: number;
  /** Optional button, e.g. Undo. */
  action?: { label: string; onClick: () => void };
}
interface ToastItem extends ToastOptions {
  id: number;
  message: string;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<(items: ToastItem[]) => void>();
const emit = () => listeners.forEach((l) => l(items));

/** Dismisses a toast early. */
export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

/** Shows a message at the bottom of the screen. `toast('Saved')`, `toast("Couldn't save", { kind: 'error' })`. Needs <ToastHost/> mounted once. */
export function toast(message: string, opts: ToastOptions = {}): number {
  // the same message already on screen is not stacked (a refused write can be reported by two paths)
  const shown = items.find((t) => t.message === message);
  if (shown) return shown.id;
  const id = nextId++;
  items = [...items.slice(-2), { id, message, ...opts }];
  emit();
  setTimeout(() => dismissToast(id), opts.duration ?? (opts.kind === 'error' ? 6000 : 4000));
  return id;
}

/** Mount once near the root of the app. Announces to screen readers (aria-live). */
export function ToastHost() {
  const [list, setList] = useState(items);
  useEffect(() => {
    listeners.add(setList);
    setList(items);
    return () => void listeners.delete(setList);
  }, []);
  return (
    <div class="fd-toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} class={`fd-toast fd-toast-${t.kind ?? 'info'}`}>
          <span>{t.message}</span>
          {t.action ? (
            <button
              type="button"
              onClick={() => {
                t.action!.onClick();
                dismissToast(t.id);
              }}
            >
              {t.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
