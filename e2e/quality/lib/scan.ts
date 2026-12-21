import type { Page } from '@playwright/test';

export interface ScanOptions {
  /** Minimum touch target side, CSS px. */
  touchPx: number;
  /** Minimum font size for form fields, CSS px (0 = skip). */
  inputPx: number;
  /** Frame text floors, CSS px (0 = skip): anything / body-text. */
  floorPx: number;
  bodyPx: number;
}

export interface Offender {
  sel: string;
  label: string;
  w: number;
  h: number;
  font?: number;
  /** touch targets: what a finger would hit instead, when the hit-area probe failed */
  hit?: string;
  chars?: number;
}

export interface ScanResult {
  smallTargets: Offender[];
  smallInputs: Offender[];
  overflowPx: number;
  overflowCulprits: Offender[];
  sidewaysScrollers: Offender[];
  /** text below the floor / below body size, grouped by selector (frame) */
  textBelowFloor: Offender[];
  textBelowBody: Offender[];
  totalChars: number;
  charsAtBody: number;
  interactive: number;
}

/** Runs the DOM scan on the current page state (scope: the page, or the open dialog if one is open). */
export async function scan(page: Page, opts: ScanOptions): Promise<ScanResult> {
  return page.evaluate((o) => {
    const vw = window.innerWidth;
    let lastHit = '';
    const css = (el: Element) => getComputedStyle(el);
    const cls = (el: Element) => (typeof el.className === 'string' ? el.className.trim().split(/\s+/)[0] ?? '' : '');
    const sel = (el: Element) => {
      const parts: string[] = [];
      let n: Element | null = el;
      for (let i = 0; n && n !== document.body && i < 3; i++, n = n.parentElement) {
        const c = cls(n);
        parts.unshift(n.tagName.toLowerCase() + (c ? '.' + c.replace(/_[a-zA-Z0-9]{5,}$/, '') : ''));
      }
      return parts.join(' > ');
    };
    const labelOf = (el: Element) =>
      (el.getAttribute('aria-label') || (el as HTMLElement).innerText || el.getAttribute('title') || el.getAttribute('placeholder') || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    const visible = (el: Element) => {
      const s = css(el);
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return false;
      // behind a closed dialog / inert area
      if (el.closest('[inert],[hidden]')) return false;
      // inside a closed <details> (only its <summary> shows)
      const det = el.closest('details:not([open])');
      if (det && !(el.closest('summary')?.parentElement === det)) return false;
      return true;
    };
    // when a modal dialog is open, only it counts (everything else is inert behind the scrim). A <dialog open> or an
    // aria-modal dialog drawn as a div (the photo viewer) both make the page behind them inert.
    const modal = Array.from(document.querySelectorAll('dialog[open], [role=dialog][aria-modal=true]')).pop() ?? null;
    const root: ParentNode = modal ?? document;
    const inScope = (el: Element) => (modal ? modal.contains(el) : !el.closest('dialog:not([open])'));

    // ---- touch targets -------------------------------------------------------------------------------
    const interactiveSel = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=switch],[role=tab],[role=menuitem],[role=radio],[tabindex]:not([tabindex="-1"])';
    const targets = Array.from(root.querySelectorAll(interactiveSel)).filter((el) => inScope(el) && visible(el));
    const isInlineTextLink = (el: Element) => {
      if (el.tagName !== 'A') return false;
      const s = css(el);
      if (s.display !== 'inline') return false;
      // inline link inside running text: the parent has other non-empty text around it
      const p = el.parentElement;
      if (!p) return false;
      const own = Array.from(p.childNodes).filter((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0).length;
      return own > 0;
    };
    const skipSkipLink = (el: Element) => el.classList.contains('sr-only') || /skip/i.test(labelOf(el));
    const smallTargets: Offender[] = [];
    const seen = new Set<Element>();
    for (const el of targets) {
      if (seen.has(el) || isInlineTextLink(el) || skipSkipLink(el) || (el as HTMLButtonElement).disabled) continue; // a disabled control takes no taps
      seen.add(el);
      let r = el.getBoundingClientRect();
      // a checkbox/radio input inside a larger <label> is activated by the label: measure the label
      const label = el.closest('label');
      if (label && el.tagName === 'INPUT') r = label.getBoundingClientRect();
      // fully off-screen horizontally (clipped scroller content) still counts; off-page does not
      if (r.right < 0 || r.left > vw * 3) continue;
      const min = Math.min(r.width, r.height);
      if (min + 0.5 < o.touchPx) {
        // the design grows hit areas with ::after (components.css --hit): probe what a finger would actually hit,
        // 1 px inside the extent a touchPx-sized target would have around the element's centre
        if (hitAreaOk(el, r)) continue;
        smallTargets.push({ sel: sel(el), label: labelOf(el), w: Math.round(r.width), h: Math.round(r.height), hit: lastHit });
      }
    }

    // ---- inputs ----------------------------------------------------------------------------------------
    const smallInputs: Offender[] = [];
    if (o.inputPx) {
      for (const el of Array.from(root.querySelectorAll('input,select,textarea')).filter((e) => inScope(e) && visible(e))) {
        const t = (el as HTMLInputElement).type;
        if (['checkbox', 'radio', 'hidden', 'button', 'submit', 'file', 'range', 'color'].includes(t)) continue;
        const fs = parseFloat(css(el).fontSize);
        if (fs + 0.01 < o.inputPx) {
          const r = el.getBoundingClientRect();
          smallInputs.push({ sel: sel(el), label: labelOf(el), w: Math.round(r.width), h: Math.round(r.height), font: Math.round(fs * 10) / 10 });
        }
      }
    }

    // ---- horizontal overflow --------------------------------------------------------------------------
    const doc = document.scrollingElement ?? document.documentElement;
    const overflowPx = Math.max(0, doc.scrollWidth - window.innerWidth);
    const overflowCulprits: Offender[] = [];
    const sidewaysScrollers: Offender[] = [];
    for (const el of Array.from(document.querySelectorAll('body *'))) {
      if (!visible(el) || !inScope(el)) continue;
      const s = css(el);
      const r = el.getBoundingClientRect();
      if (overflowCulprits.length < 6 && r.right > vw + 1 && s.position !== 'fixed' && !el.closest('[data-scroller],[style*="overflow"]') && !isClipped(el)) {
        overflowCulprits.push({ sel: sel(el), label: labelOf(el), w: Math.round(r.width), h: Math.round(r.right - vw) });
      }
      if ((s.overflowX === 'auto' || s.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 2 && r.width > 0 && sidewaysScrollers.length < 8) {
        sidewaysScrollers.push({ sel: sel(el), label: labelOf(el), w: el.clientWidth, h: el.scrollWidth });
      }
    }
    function hitAreaOk(el: Element, r0: DOMRect): boolean {
      let r = r0;
      lastHit = '';
      // scrolled into view when off-screen, or when something fixed (the tab bar, a sheet footer) covers its centre
      const covered = (rr: DOMRect) => { const t = document.elementFromPoint(rr.left + rr.width / 2, rr.top + rr.height / 2); return !!t && t !== el && !el.contains(t); };
      if (covered(r)) { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); r = el.getBoundingClientRect(); }
      if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) { lastHit = 'off-screen'; return false; }
      }
      const probe = (): boolean => {
        const ex = Math.max(0, (o.touchPx - r.width) / 2) - 1;
        const ey = Math.max(0, (o.touchPx - r.height) / 2) - 1;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const pts: Array<[number, number]> = [];
        if (ex > 0) pts.push([r.left - ex, cy], [r.right + ex, cy]);
        if (ey > 0) pts.push([cx, r.top - ey], [cx, r.bottom + ey]);
        // within 1 px of the target size: nothing to probe, close enough
        if (pts.length === 0) return true;
        return pts.every(([x, y]) => {
          const h = document.elementFromPoint(x, y);
          // a fixed or sticky bar (tab bar, sheet footer) over the probe point only covers it until the page scrolls: not an overlap
          const overlay = !!h && !el.contains(h) && !!h.closest('nav,footer,header') && (() => { for (let p: Element | null = h; p; p = p.parentElement) { const ps = css(p).position; if (ps === 'fixed' || ps === 'sticky') return true; } return false; })();
          const ok = !!h && (h === el || el.contains(h) || overlay);
          if (!ok) lastHit = h ? `${h.tagName.toLowerCase()}.${cls(h)} ${labelOf(h)}`.trim() : 'nothing';
          return ok;
        });
      };
      if (probe()) return true;
      // a control at the very edge of a scroller (a sheet body above its footer) has its hit area cut off only until the person
      // scrolls it away from the edge: judge it where a finger would meet it, centred in its scroller
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      r = el.getBoundingClientRect();
      return probe();
    }
    function isClipped(el: Element) {
      // an ancestor with overflow hidden/clip/auto crops it; it does not widen the page
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const s = css(p);
        if (/(hidden|clip|auto|scroll)/.test(s.overflowX)) return true;
      }
      return false;
    }

    // ---- text sizes (frame) ----------------------------------------------------------------------------
    const below = new Map<string, Offender>();
    const belowBody = new Map<string, Offender>();
    let totalChars = 0;
    let charsAtBody = 0;
    if (o.floorPx || o.bodyPx) {
      const walker = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = (n.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const el = n.parentElement;
        if (!el || !visible(el) || !inScope(el) || el.closest('script,style,svg,[aria-hidden="true"]')) continue;
        const fs = parseFloat(css(el).fontSize);
        const chars = text.length;
        totalChars += chars;
        if (fs + 0.01 >= o.bodyPx) charsAtBody += chars;
        const key = sel(el) + ' @' + Math.round(fs);
        if (o.floorPx && fs + 0.01 < o.floorPx) {
          const e = below.get(key) ?? { sel: sel(el), label: text.slice(0, 30), w: 0, h: 0, font: Math.round(fs * 10) / 10, chars: 0 };
          e.chars = (e.chars ?? 0) + chars;
          below.set(key, e);
        }
        if (o.bodyPx && fs + 0.01 < o.bodyPx) {
          const e = belowBody.get(key) ?? { sel: sel(el), label: text.slice(0, 30), w: 0, h: 0, font: Math.round(fs * 10) / 10, chars: 0 };
          e.chars = (e.chars ?? 0) + chars;
          belowBody.set(key, e);
        }
      }
    }
    const top = (m: Map<string, Offender>) => Array.from(m.values()).sort((a, b) => (b.chars ?? 0) - (a.chars ?? 0)).slice(0, 12);
    return {
      smallTargets,
      smallInputs,
      overflowPx,
      overflowCulprits,
      sidewaysScrollers,
      textBelowFloor: top(below),
      textBelowBody: top(belowBody),
      totalChars,
      charsAtBody,
      interactive: targets.length,
    };
  }, opts);
}
