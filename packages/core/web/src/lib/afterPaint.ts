import { useEffect, useState } from 'preact/hooks';

/**
 * False on the first commit, true `frames` animation frames later. For content that is cheap to leave out of a screen's first
 * paint but costly to lay out (emoji: the first of each loads glyph data): the rows appear at once and the emoji a frame after,
 * so no single task is one long frame on the wall frame's CPU. Several components asking for different `frames` land in
 * different frames.
 */
export function useAfterPaint(frames = 1): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let left = frames;
    let id = 0;
    const step = () => {
      if (--left <= 0) setOn(true);
      else id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, []);
  return on;
}
