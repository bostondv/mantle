/** npm run features -- list|check|select|shot ...: the featuremap CLI (packages/featuremap/README.md) on this app's map. */
import { spawnSync } from 'node:child_process';
import { corePath } from './lib/layout.ts';

// pnpm passes the `--` of `pnpm run features -- check` on; npm drops it
const args = process.argv.slice(2);
if (args[0] === '--') args.shift();
const r = spawnSync('npx', ['tsx', corePath('packages/featuremap/src/bin.ts'), ...args, '--config', corePath('e2e/featuremap.config.ts')], { stdio: 'inherit' });
process.exit(r.status ?? 1);
