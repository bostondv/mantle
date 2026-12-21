import type { ComponentChildren } from 'preact';
import { Icon } from './Icon.tsx';

/** Friendly "nothing here" / error block. `<EmptyState icon="list" title="No lists yet" action={<Button>New list</Button>}>Text</EmptyState>` */
export function EmptyState({
  icon,
  title,
  children,
  action,
  class: cls,
}: {
  icon?: string;
  title: string;
  children?: ComponentChildren;
  action?: ComponentChildren;
  class?: string;
}) {
  return (
    <div class={`fd-empty${cls ? ` ${cls}` : ''}`}>
      {icon ? (
        <span class="fd-empty-ic">
          <Icon name={icon} />
        </span>
      ) : null}
      <b>{title}</b>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}
