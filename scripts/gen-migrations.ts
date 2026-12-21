/**
 * Rewrites packages/core/worker/migrations/index.ts, the bundled migration list the household Durable Object applies, from
 * drizzle's journal and SQL files. Run by `npm run db:generate -w @fd/worker` after `drizzle-kit generate`. The test
 * household-do.test.ts fails while the committed index differs from what this writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMigrationsIndex, type MigrationFile } from '../packages/core/worker/migrations/render.ts';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages/core/worker/migrations');
const journal = JSON.parse(fs.readFileSync(path.join(dir, 'meta/_journal.json'), 'utf8')) as { entries: { tag: string }[] };
const files: MigrationFile[] = journal.entries.map((e) => ({ tag: e.tag, sql: fs.readFileSync(path.join(dir, `${e.tag}.sql`), 'utf8') }));
fs.writeFileSync(path.join(dir, 'index.ts'), renderMigrationsIndex(files));
console.log(`migrations/index.ts: ${files.length} migrations`);
