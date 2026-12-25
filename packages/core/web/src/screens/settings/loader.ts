// The Settings pages' code, by loader: asked for once, kept, so a page opened before shows at once.
import type { ComponentType } from 'preact';

export type AnyLoader = () => Promise<{ default: unknown }>;

const ready = new Map<AnyLoader, ComponentType<object>>();
const asked = new Map<AnyLoader, Promise<ComponentType<object>>>();

export const readyPage = (load: AnyLoader) => ready.get(load);

/** Starts (or joins) loading a page's code. The index calls it as a row is pressed. */
export function preload(load: AnyLoader): Promise<ComponentType<object>> {
  let p = asked.get(load);
  if (!p) {
    p = load().then((m) => {
      const C = m.default as ComponentType<object>;
      ready.set(load, C);
      return C;
    });
    asked.set(load, p);
    p.catch(() => asked.delete(load));
  }
  return p;
}
