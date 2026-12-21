// Draw (full screen, design for kids and grown-ups): a canvas with big colour and size buttons, undo and redo, clear and
// save. Strokes are kept as points, so the picture is painted again whenever the canvas changes size. `?from=<id>` loads
// a saved drawing as the paper, to draw on.
import { useEffect, useRef, useState } from 'preact/hooks';
import { Button, Icon, IconButton, Sheet, toast } from '@fd/ui';
import { ApiError } from '../../api.ts';
import { current, navigate } from '../../router.ts';
import { usePageHeader } from '../../shell/header.ts';
import { begin, extend, finish, paintAll, type Pt, type Stroke, type Trace } from './paint.ts';
import { exportPng, uploadDrawing } from './save.ts';
import styles from './Draw.module.css';

const COLOURS = [
  { hex: '#C43B34', name: 'Red' },
  { hex: '#AB4929', name: 'Orange' },
  { hex: '#C97E12', name: 'Yellow' },
  { hex: '#1D8A5E', name: 'Green' },
  { hex: '#2F63C9', name: 'Blue' },
  { hex: '#6E52D9', name: 'Purple' },
  { hex: '#BF3970', name: 'Pink' },
  { hex: '#1E1B18', name: 'Black' },
];
const SIZES = [
  { w: 4, name: 'Thin' },
  { w: 10, name: 'Medium' },
  { w: 22, name: 'Thick' },
];
const PAPER = '#FAF8F3';
/** Undo steps kept. */
const HISTORY = 100;

interface Doc {
  past: Stroke[][];
  now: Stroke[];
  future: Stroke[][];
}

export default function Draw() {
  usePageHeader({ bare: true });
  const from = current.value.query.get('from');
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  /** the canvas size in CSS px */
  const size = useRef({ w: 0, h: 0 });

  const [doc, setDoc] = useState<Doc>({ past: [], now: [], future: [] });
  const [bg, setBg] = useState<HTMLImageElement | null>(null);
  const [colour, setColour] = useState(COLOURS[0]!.hex);
  const [width, setWidth] = useState(SIZES[1]!.w);
  const [eraser, setEraser] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<'clear' | 'leave' | null>(null);

  // read by the pointer and resize handlers, which outlive a render
  const docRef = useRef(doc);
  docRef.current = doc;
  const bgRef = useRef(bg);
  bgRef.current = bg;
  const trace = useRef<Trace | null>(null);
  const stroke = useRef<Stroke | null>(null);

  /** The canvas context with the device-pixel transform set, so drawing uses CSS px. */
  const ctxFor = (): CanvasRenderingContext2D | null => {
    const c = canvas.current;
    const ctx = c?.getContext('2d');
    if (!c || !ctx) return null;
    const k = c.width / (size.current.w || 1);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    return ctx;
  };

  const repaint = () => {
    const ctx = ctxFor();
    const { w, h } = size.current;
    if (!ctx || !w) return;
    const img = bgRef.current;
    paintAll(ctx, docRef.current.now, w, h, 1, img, img ? { w: img.naturalWidth, h: img.naturalHeight } : undefined);
  };

  /** Sizes the canvas to the stage at the device pixel ratio (capped at 2), then paints again. */
  const fit = () => {
    const el = stage.current;
    const c = canvas.current;
    if (!el || !c) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    size.current = { w, h };
    c.style.width = `${w}px`;
    c.style.height = `${h}px`;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    repaint();
  };

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    fit();
    const ro = new ResizeObserver(() => fit());
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    repaint();
  }, [doc, bg]);

  // a saved drawing to continue
  useEffect(() => {
    if (!from) return;
    const img = new Image();
    img.onload = () => setBg(img);
    img.onerror = () => toast("Couldn’t open that drawing.", { kind: 'error' });
    img.src = `/api/drawings/${encodeURIComponent(from)}/image`;
  }, [from]);

  /** A pointer position as a point: fractions of the canvas, and a brush width (pen pressure changes it). */
  const point = (e: PointerEvent): Pt => {
    const r = canvas.current!.getBoundingClientRect();
    const pen = e.pointerType === 'pen';
    const w = width * (pen ? 0.3 + Math.max(0, e.pressure) * 1.4 : 1);
    return { x: (e.clientX - r.left) / size.current.w, y: (e.clientY - r.top) / size.current.h, w };
  };
  const css = (p: Pt) => ({ x: p.x * size.current.w, y: p.y * size.current.h, w: p.w });

  const down = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (trace.current) return;
    canvas.current?.setPointerCapture(e.pointerId);
    const p = point(e);
    const col = eraser ? PAPER : colour;
    stroke.current = { color: col, pts: [p] };
    trace.current = begin(css(p), col);
  };

  const move = (e: PointerEvent) => {
    const t = trace.current;
    const s = stroke.current;
    if (!t || !s) return;
    const ctx = ctxFor();
    if (!ctx) return;
    const coalesced = e.getCoalescedEvents?.();
    for (const ev of coalesced && coalesced.length ? coalesced : [e]) {
      const p = point(ev);
      s.pts.push(p);
      extend(ctx, t, css(p));
    }
  };

  const up = () => {
    const t = trace.current;
    const s = stroke.current;
    trace.current = null;
    stroke.current = null;
    if (!t || !s) return;
    const ctx = ctxFor();
    if (ctx) finish(ctx, t);
    setDoc((d) => ({ past: [...d.past, d.now].slice(-HISTORY), now: [...d.now, s], future: [] }));
  };

  const undo = () =>
    setDoc((d) => (d.past.length ? { past: d.past.slice(0, -1), now: d.past[d.past.length - 1]!, future: [d.now, ...d.future] } : d));
  const redo = () =>
    setDoc((d) => (d.future.length ? { past: [...d.past, d.now].slice(-HISTORY), now: d.future[0]!, future: d.future.slice(1) } : d));
  const clear = () => {
    setConfirm(null);
    setDoc((d) => ({ past: [...d.past, d.now].slice(-HISTORY), now: [], future: [] }));
  };

  const close = () => {
    if (docRef.current.now.length > 0) setConfirm('leave');
    else navigate('/draw/gallery');
  };

  const save = async () => {
    if (saving || (docRef.current.now.length === 0 && !bgRef.current)) return;
    setSaving(true);
    try {
      const out = await exportPng(docRef.current.now, size.current.w, size.current.h, bgRef.current);
      await uploadDrawing(out.image, out.thumb, out.width, out.height);
      navigate('/draw/gallery');
      toast('Saved to Drawings', { kind: 'success' });
    } catch (err) {
      setSaving(false);
      toast(err instanceof ApiError && err.status === 413 ? 'That drawing is too big to save. Try a smaller one.' : 'Couldn’t save the drawing. Try again.', { kind: 'error' });
    }
  };

  return (
    <div class={styles.wrap}>
      <header class={styles.top}>
        <IconButton icon="x" aria-label="Close" onClick={close} />
        <span class={styles.grow} />
        <IconButton icon="undo-2" aria-label="Undo" disabled={doc.past.length === 0} onClick={undo} />
        <IconButton icon="redo-2" aria-label="Redo" disabled={doc.future.length === 0} onClick={redo} />
        <IconButton icon="trash-2" aria-label="Clear" disabled={doc.now.length === 0} onClick={() => setConfirm('clear')} />
        <Button variant="primary" icon="check" disabled={saving || (doc.now.length === 0 && !bg)} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </header>

      <div class={styles.stage} ref={stage}>
        <canvas
          ref={canvas}
          class={styles.canvas}
          onPointerDown={(e) => down(e)}
          onPointerMove={(e) => move(e)}
          onPointerUp={up}
          onPointerCancel={up}
          onContextMenu={(e) => e.preventDefault()}
        />
      </div>

      <footer class={styles.palette}>
        <div role="group" aria-label="Colours" class={styles.row}>
          {COLOURS.map((c) => (
            <button
              key={c.hex}
              type="button"
              class={`${styles.sw}${!eraser && colour === c.hex ? ` ${styles.on}` : ''}`}
              style={{ background: c.hex }}
              aria-label={c.name}
              aria-pressed={!eraser && colour === c.hex}
              onClick={() => {
                setColour(c.hex);
                setEraser(false);
              }}
            />
          ))}
        </div>
        <div role="group" aria-label="Brush size" class={styles.row}>
          {SIZES.map((s) => (
            <button
              key={s.w}
              type="button"
              class={`${styles.tool}${width === s.w ? ` ${styles.on}` : ''}`}
              aria-label={s.name}
              aria-pressed={width === s.w}
              onClick={() => setWidth(s.w)}
            >
              <i class={styles.dot} style={{ width: `${s.w}px`, height: `${s.w}px` }} />
            </button>
          ))}
          <button type="button" class={`${styles.tool}${eraser ? ` ${styles.on}` : ''}`} aria-label="Eraser" aria-pressed={eraser} onClick={() => setEraser((v) => !v)}>
            <Icon name="eraser" />
          </button>
        </div>
      </footer>

      {confirm === 'clear' ? (
        <Sheet
          title="Clear the drawing?"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setConfirm(null)}>
                Keep it
              </Button>
              <Button size="lg" variant="danger" onClick={clear}>
                Clear
              </Button>
            </>
          }
        >
          <p>Undo brings it back, until you close the drawing.</p>
        </Sheet>
      ) : null}
      {confirm === 'leave' ? (
        <Sheet
          title="Leave without saving?"
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button size="lg" variant="ghost" onClick={() => setConfirm(null)}>
                Keep drawing
              </Button>
              <Button size="lg" variant="danger" onClick={() => navigate('/draw/gallery')}>
                Leave
              </Button>
            </>
          }
        >
          <p>This drawing is not saved yet.</p>
        </Sheet>
      ) : null}
    </div>
  );
}
