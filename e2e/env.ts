// Shared by the Playwright config and the specs: the dev server the e2e run starts (see playwright.config.ts).
export const PORT = Number(process.env.E2E_PORT ?? 5199);
export const BASE = `http://localhost:${PORT}`;
