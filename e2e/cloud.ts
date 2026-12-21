import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { layout } from '../scripts/lib/layout.ts';

/**
 * The hosted entry's part of the harness: apps/cloud/e2e/<file>, imported when the entry under test is the hosted one (apps/cloud
 * is there, and FD_ENTRY does not pick the self-hosted entry). Otherwise undefined, and the harness is the core's alone: the
 * public repo has no apps/cloud, and the self-hosted entry has neither sign-up nor plans. The path is built at run time so
 * nothing here imports apps/cloud statically.
 */
export async function loadCloud<T>(file: string): Promise<T | undefined> {
  if (!layout.isCloud) return undefined;
  const abs = layout.rootPath('apps/cloud/e2e', file);
  return fs.existsSync(abs) ? ((await import(pathToFileURL(abs).href)) as T) : undefined;
}
