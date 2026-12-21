/** Spinning ring. `label` is announced to screen readers. */
export function Spinner({ size = 28, label = 'Loading' }: { size?: number; label?: string }) {
  return <span class="fd-spinner" role="status" aria-label={label} style={{ width: `${size}px`, height: `${size}px` }} />;
}

/** Grey placeholder block with a shimmer (transform only). `<Skeleton height={20} width="60%" radius={10} />` */
export function Skeleton({ width = '100%', height = 16, radius = 10, class: cls }: { width?: number | string; height?: number | string; radius?: number; class?: string }) {
  const px = (v: number | string) => (typeof v === 'number' ? `${v}px` : v);
  return <span class={`fd-skel${cls ? ` ${cls}` : ''}`} aria-hidden="true" style={{ width: px(width), height: px(height), borderRadius: `${radius}px` }} />;
}
