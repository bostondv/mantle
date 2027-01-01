/**
 * Has this code already passed `npm run verify` on this machine? Exit 0 if so (lib/verified.ts).
 *   tsx scripts/verified.ts <commit>   that commit, any pass: its typecheck, lint, features, boundary and PII checks ran whole
 *   tsx scripts/verified.ts --gate     the working folder, as verify would judge it (its e2e and quality must cover this run)
 */
import { CORE, ROOT } from './lib/layout.ts';
import { liveBase } from './lib/speed.ts';
import { covering, passes, treeKey } from './lib/verified.ts';

const arg = process.argv[2];
if (!arg) {
  console.error('usage: verified.ts <commit> | --gate');
  process.exit(2);
}
const pass =
  arg === '--gate'
    ? covering(ROOT, treeKey(ROOT, CORE), { all: process.env.VERIFY_ALL === '1' || process.env.QUALITY_PERF === 'always', base: liveBase(ROOT) })
    : passes().find((p) => p.key === treeKey(ROOT, CORE, arg));
if (pass) console.log(`verified: this code passed verify at ${pass.at}`);
process.exit(pass && !process.env.VERIFY_FORCE ? 0 : 1);
