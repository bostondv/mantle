// Port and target for the quality harness. Separate from e2e/env.ts so `npm run e2e` (5199) and `npm run quality` never collide.
export const PORT = Number(process.env.QUALITY_PORT ?? 5192);
export const BASE = `http://localhost:${PORT}`;
/**
 * 'preview' (default): a production build of the local env served by `vite preview`: minified, split, hashed, service
 * worker on; what users get. 'dev': the Vite dev server (unbundled modules; only for debugging, numbers are not comparable).
 */
export const TARGET = process.env.QUALITY_TARGET === 'dev' ? 'dev' : 'preview';
