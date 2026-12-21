/**
 * Makes a one-time sign-in link for a household member, for when no signed-in device is to hand.
 *   OPERATOR_TOKEN=... npm run signin-link -- morgan                  this machine's dev server (http://localhost:5173)
 *   OPERATOR_TOKEN=... npm run signin-link -- morgan --origin https://<site> --yes-remote
 * Asks the Worker (POST /api/operator/signin-link, Bearer OPERATOR_TOKEN) and prints the link. It works once, for 10 minutes.
 * Only the link's hash is stored. --household <id> names a household other than the Worker's own. The member must be an
 * adult with an email who is not archived.
 */
import { pathToFileURL } from 'node:url';
import { operatorPost, operatorToken, originFrom } from './operator-call.ts';

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('usage: OPERATOR_TOKEN=... npm run signin-link -- <member-id> [--origin <url>] [--household <id>] [--yes-remote]');
  process.exit(1);
}

interface Args {
  member: string;
  origin?: string;
  household?: string;
  yesRemote: boolean;
}

export function parseArgs(argv: string[]): Args {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i === -1) return undefined;
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) usage(`${flag} needs a value`);
    return v;
  };
  const known = new Set(['--origin', '--household', '--local', '--yes-remote']);
  const skip = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--origin' || a === '--household') {
      skip.add(argv[i + 1] ?? '');
      i++;
    } else if (a.startsWith('--') && !known.has(a)) usage(`unknown option ${a}`);
  }
  const member = argv.find((a) => !a.startsWith('--') && !skip.has(a));
  if (!member) usage('give a member id, for example: npm run signin-link -- morgan');
  if (!/^[a-z0-9-]+$/.test(member)) usage(`member id "${member}" has characters this script does not accept`);
  return { member, origin: value('--origin'), household: value('--household'), yesRemote: argv.includes('--yes-remote') };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const origin = originFrom(args);
  const body = { member_id: args.member, ...(args.household ? { household_id: args.household } : {}) };
  const { status, json } = await operatorPost(origin, operatorToken(), '/api/operator/signin-link', body);
  if (status !== 201) {
    console.error(`The Worker refused the link (${status}: ${String(json['error'] ?? 'unknown')}).`);
    process.exit(1);
  }
  console.log(String(json['url']));
  console.log(`Works once, expires in 10 minutes (${origin}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : 'signin-link failed');
    process.exit(1);
  });
}
