// Drawing model and painting, shared by the live canvas, the saved PNG and its thumbnail. A stroke keeps its points as
// fractions of the canvas (0..1), so it stays in place when the screen turns. Widths are in CSS px of the canvas.

export interface Pt {
  /** fraction of the canvas width and height */
  x: number;
  y: number;
  /** brush width, CSS px */
  w: number;
}
export interface Stroke {
  color: string;
  pts: Pt[];
}

/** A stroke being drawn: the last point, the midpoint the curve has reached, and how many points so far. */
export interface Trace {
  prev: { x: number; y: number; w: number };
  mid: { x: number; y: number };
  color: string;
  n: number;
}

/** Starts a stroke at `p` (canvas px). Nothing is drawn until the stroke moves or ends. */
export function begin(p: { x: number; y: number; w: number }, color: string): Trace {
  return { prev: p, mid: { x: p.x, y: p.y }, color, n: 1 };
}

/** Draws the next piece of the stroke: a quadratic curve through the last point, so lines come out smooth. */
export function extend(ctx: CanvasRenderingContext2D, t: Trace, p: { x: number; y: number; w: number }) {
  const m = { x: (t.prev.x + p.x) / 2, y: (t.prev.y + p.y) / 2 };
  ctx.strokeStyle = t.color;
  ctx.lineWidth = (t.prev.w + p.w) / 2;
  ctx.beginPath();
  ctx.moveTo(t.mid.x, t.mid.y);
  ctx.quadraticCurveTo(t.prev.x, t.prev.y, m.x, m.y);
  ctx.stroke();
  t.mid = m;
  t.prev = p;
  t.n++;
}

/** Ends the stroke: the last piece up to the final point, or a dot for a tap. */
export function finish(ctx: CanvasRenderingContext2D, t: Trace) {
  ctx.fillStyle = t.color;
  if (t.n === 1) {
    ctx.beginPath();
    ctx.arc(t.prev.x, t.prev.y, t.prev.w / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  ctx.strokeStyle = t.color;
  ctx.lineWidth = t.prev.w;
  ctx.beginPath();
  ctx.moveTo(t.mid.x, t.mid.y);
  ctx.lineTo(t.prev.x, t.prev.y);
  ctx.stroke();
}

/**
 * Paints the whole picture into a W x H canvas: white paper, the background image (fitted, centred) if any, then the
 * strokes. `scale` multiplies the stroke widths (W divided by the CSS width the strokes were drawn at).
 */
export function paintAll(ctx: CanvasRenderingContext2D, strokes: Stroke[], W: number, H: number, scale: number, bg: CanvasImageSource | null, bgSize?: { w: number; h: number }) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.fillStyle = '#FAF8F3';
  ctx.fillRect(0, 0, W, H);
  if (bg && bgSize) {
    const s = Math.min(W / bgSize.w, H / bgSize.h);
    const w = bgSize.w * s;
    const h = bgSize.h * s;
    ctx.drawImage(bg, (W - w) / 2, (H - h) / 2, w, h);
  }
  for (const s of strokes) {
    const first = s.pts[0];
    if (!first) continue;
    const scaled = s.pts.map((p) => ({ x: p.x * W, y: p.y * H, w: p.w * scale }));
    const t = begin(scaled[0]!, s.color);
    for (let i = 1; i < scaled.length; i++) extend(ctx, t, scaled[i]!);
    finish(ctx, t);
  }
}
