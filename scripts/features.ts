/** npm run features -- list|check|select|shot ...: the featuremap CLI (packages/featuremap/README.md) on this app's map. */
import { spawnSync } from 'node:child_process';
import { corePath } from './lib/layout.ts';

const r = spawnSync('npx', ['tsx', corePath('packages/featuremap/src/bin.ts'), ...process.argv.slice(2), '--config', corePath('e2e/featuremap.config.ts')], { stdio: 'inherit' });
process.exit(r.status ?? 1);
