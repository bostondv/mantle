import '../src/tokens.css';
import '../src/components.css';
import type { GlobalProvider } from '@ladle/react';
import { ToastHost } from '../src/Toast.tsx';

/** Stories render on the app background. Use Ladle's width control (phone 390, tablet 820) to check both layouts. */
export const Provider: GlobalProvider = ({ children }) => (
  <div style={{ background: 'var(--bg)', color: 'var(--ink)', fontFamily: 'var(--font)', minHeight: '100vh' }}>
    {children}
    <ToastHost />
  </div>
);
