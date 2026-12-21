// A salad being tossed: leaves, tomato, cucumber and carrot fly up out of the bowl and fall back in, the bowl bouncing.
// Inline SVG + CSS keyframes only. Loaded lazily by ImportOverlay. With prefers-reduced-motion the bits stay in the bowl
// and fade gently instead.
import styles from './SaladToss.module.css';

interface Bit {
  kind: 'leaf' | 'tomato' | 'cuke' | 'carrot' | 'leaf2';
  x: number;
  dx: number;
  r: number;
  delay: number;
}

const BITS: Bit[] = [
  { kind: 'leaf', x: 70, dx: -34, r: -140, delay: 0 },
  { kind: 'tomato', x: 92, dx: -10, r: 90, delay: 0.12 },
  { kind: 'cuke', x: 108, dx: 22, r: 200, delay: 0.05 },
  { kind: 'leaf2', x: 124, dx: 38, r: 160, delay: 0.2 },
  { kind: 'carrot', x: 82, dx: -22, r: -220, delay: 0.28 },
  { kind: 'leaf', x: 100, dx: 6, r: 120, delay: 0.36 },
  { kind: 'tomato', x: 116, dx: 30, r: -80, delay: 0.42 },
  { kind: 'cuke', x: 76, dx: -40, r: 180, delay: 0.18 },
];

function Shape({ kind }: { kind: Bit['kind'] }) {
  switch (kind) {
    case 'leaf':
      return <path d="M0 -9 C9 -6 9 6 0 10 C-9 6 -9 -6 0 -9 Z" fill="#5BAA4B" stroke="#3E8A33" stroke-width="1.5" />;
    case 'leaf2':
      return <path d="M0 -8 C8 -5 8 5 0 9 C-8 5 -8 -5 0 -8 Z" fill="#8CC66B" stroke="#5E9B44" stroke-width="1.5" />;
    case 'tomato':
      return <circle r="8" fill="#E5483B" stroke="#B8352B" stroke-width="1.5" />;
    case 'cuke':
      return (
        <>
          <circle r="7.5" fill="#CFE8B0" stroke="#7DB35A" stroke-width="2" />
          <circle r="2.5" fill="#EAF6D6" />
        </>
      );
    default:
      return <rect x="-9" y="-3.5" width="18" height="7" rx="3.5" fill="#F4923A" stroke="#D2711C" stroke-width="1.5" />;
  }
}

export default function SaladToss() {
  return (
    <svg class={styles.svg} viewBox="0 0 200 170" width="200" height="170" aria-hidden="true" focusable="false">
      <ellipse cx="100" cy="162" rx="62" ry="6" fill="rgba(30, 27, 24, 0.08)" class={styles.shadow} />
      <g class={styles.bowlWrap}>
        {BITS.map((b, i) => (
          <g key={i} transform={`translate(${b.x} 104)`}>
            <g class={styles.bit} style={{ '--dx': `${b.dx}px`, '--r': `${b.r}deg`, '--d': `${b.delay}s` }}>
              <Shape kind={b.kind} />
            </g>
          </g>
        ))}
        <path d="M28 96 H172 C172 140 146 158 100 158 C54 158 28 140 28 96 Z" fill="#F1E4CC" stroke="#C9B48F" stroke-width="3" stroke-linejoin="round" />
        <path d="M24 96 H176" stroke="#C9B48F" stroke-width="6" stroke-linecap="round" />
        <path d="M44 112 C48 130 62 142 80 148" stroke="#FAF8F3" stroke-opacity="0.6" stroke-width="4" fill="none" stroke-linecap="round" />
      </g>
    </svg>
  );
}
