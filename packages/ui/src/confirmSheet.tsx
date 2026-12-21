import { render } from 'preact';
import { Button } from './Button.tsx';
import { Sheet } from './Sheet.tsx';

export interface ConfirmOptions {
  /** The question: "Delete Crispy gochujang tofu?" */
  title: string;
  /** One line under it: "This can't be undone." */
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button (destructive). Default true. */
  danger?: boolean;
}

/**
 * Asks before something destructive, in a small modal sheet (bottom sheet on phones). Resolves true on the confirm
 * button, false on Cancel, Esc or the scrim. It mounts its own <dialog> at the end of <body>, so it opens in the top
 * layer above any sheet that is already open.
 */
export function confirmSheet(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const done = (ok: boolean) => {
      render(null, host);
      host.remove();
      resolve(ok);
    };
    render(
      <Sheet
        title={opts.title}
        onClose={() => done(false)}
        footer={
          <>
            <Button size="lg" onClick={() => done(false)}>
              {opts.cancelLabel ?? 'Cancel'}
            </Button>
            <Button size="lg" variant={opts.danger === false ? 'primary' : 'danger'} onClick={() => done(true)}>
              {opts.confirmLabel ?? 'Delete'}
            </Button>
          </>
        }
      >
        {opts.body ? <p class="fd-sheet-note">{opts.body}</p> : null}
      </Sheet>,
      host,
    );
  });
}
