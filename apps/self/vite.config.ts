import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appConfig } from '@fd/web/vite.base.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const localConfig = path.join(here, 'wrangler.jsonc');
const configPath = fs.existsSync(localConfig) ? localConfig : path.join(here, 'wrangler.example.jsonc');

// The self-hosted entry (apps/self). Its local state is .wrangler/state-self, apart from the hosted entry's .wrangler/state.
// Uses apps/self/wrangler.jsonc (written by `npm run setup`) when present, else falls back to wrangler.example.jsonc.
export default appConfig({ appDir: here, configPath, stateDir: '.wrangler/state-self' });
