/**
 * Loads a household file (the household.json format) into a self-hosted Worker, through its operator route
 * (POST /api/operator/setup, Bearer OPERATOR_TOKEN):
 *   OPERATOR_TOKEN=... npm run household:import -- household.json                     this machine's self-hosted dev server
 *   OPERATOR_TOKEN=... npm run household:import -- household.json --origin https://<site> --yes-remote
 * A household that is already set up is refused unless --overwrite is given (that replaces what was edited in Settings).
 * The file is an import source only: once loaded, the app edits the household in Settings. Prints a summary without any
 * email address.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { householdSummary, type HouseholdFile } from './household-sql.ts';
import { operatorPost, operatorToken, originFrom } from './operator-call.ts';

function usage(message?: string): never {
  if (message) console.error(message);
  console.error('usage: OPERATOR_TOKEN=... npm run household:import -- <file.json> [--origin <url>] [--overwrite] [--yes-remote]');
  process.exit(1);
}

export function parseArgs(argv: string[]): { file: string; origin?: string; overwrite: boolean; yesRemote: boolean } {
  const origin = argv.indexOf('--origin');
  const originValue = origin === -1 ? undefined : argv[origin + 1];
  if (origin !== -1 && (!originValue || originValue.startsWith('--'))) usage('--origin needs a value');
  const known = new Set(['--origin', '--overwrite', '--yes-remote', '--local']);
  for (const a of argv) if (a.startsWith('--') && !known.has(a) && a !== originValue) usage(`unknown option ${a}`);
  const files = argv.filter((a) => !a.startsWith('--') && a !== originValue);
  if (files.length !== 1) usage('give one household file');
  return { file: files[0]!, origin: originValue, overwrite: argv.includes('--overwrite'), yesRemote: argv.includes('--yes-remote') };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const source = path.resolve(process.cwd(), args.file);
  if (!fs.existsSync(source)) usage(`no such file: ${args.file}`);
  const household = JSON.parse(fs.readFileSync(source, 'utf8')) as HouseholdFile;
  const origin = originFrom(args);
  console.log(`Importing ${path.basename(source)} into ${origin}...`);
  const { status, json } = await operatorPost(origin, operatorToken(), '/api/operator/setup', { file: household, overwrite: args.overwrite });
  if (status === 200) {
    console.log(`Imported: ${String(json['members'])} members.`);
    for (const line of householdSummary(household)) console.log(line);
    return;
  }
  if (status === 409) {
    console.error('This household is already set up. Importing would overwrite what was edited in Settings. Edit it in Settings, or pass --overwrite if you really mean to replace it.');
  } else if (status === 404) {
    console.error(`${origin} has no operator setup: only a self-hosted Worker with OPERATOR_TOKEN set takes a household file.`);
  } else if (status === 400) {
    console.error(`The household file is not valid: ${String(json['message'] ?? 'see the file')}`);
  } else {
    console.error(`The Worker refused the import (${status}).`);
  }
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : 'household import failed');
    process.exit(1);
  });
}
