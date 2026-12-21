// Renders a note body as nodes (never as an HTML string). Checkboxes call onToggle(lineIndex) when tapped.
import type { ComponentChildren } from 'preact';
import { Icon } from '@fd/ui';
import { linkify, parseBody } from './body.ts';
import styles from './Notes.module.css';

function Links({ text }: { text: string }) {
  return (
    <>
      {linkify(text).map((p, i) =>
        p.href ? (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer external" class={styles.link}>
            {p.text}
          </a>
        ) : (
          p.text
        ),
      )}
    </>
  );
}

export function NoteText({ body, onToggle }: { body: string; onToggle?: (line: number) => void }) {
  const out: ComponentChildren[] = [];
  parseBody(body).forEach((line, i) => {
    if (line.kind === 'blank') out.push(<div key={i} class={styles.gap} />);
    else if (line.kind === 'check')
      out.push(
        <div key={i} class={styles.check}>
          <button
            type="button"
            role="checkbox"
            aria-checked={line.checked}
            aria-label={line.text || 'Checkbox'}
            class={`${styles.box}${line.checked ? ` ${styles.boxOn}` : ''}`}
            disabled={!onToggle}
            onClick={(e) => {
              e.stopPropagation();
              onToggle?.(i);
            }}
          >
            {line.checked ? <Icon name="check" /> : null}
          </button>
          <span class={line.checked ? styles.done : undefined}>
            <Links text={line.text} />
          </span>
        </div>,
      );
    else if (line.kind === 'bullet')
      out.push(
        <div key={i} class={styles.bullet}>
          <span aria-hidden="true">•</span>
          <span>
            <Links text={line.text} />
          </span>
        </div>,
      );
    else out.push(<div key={i} class={styles.line}>{<Links text={line.text} />}</div>);
  });
  return <div class={styles.text}>{out}</div>;
}
