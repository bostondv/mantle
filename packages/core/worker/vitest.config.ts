import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

// Pure unit tests that do not touch cloudflare:test, cloudflare:workers, or DO/Worker bindings run directly in Node
// without booting workerd or running setup.ts DO migrations.
const UNIT_TESTS = [
  'test/birthdays.test.ts',
  'test/calendar-model.test.ts',
  'test/chores-occurrences.test.ts',
  'test/entitlements.test.ts',
  'test/extractor-reparse.test.ts',
  'test/front-local.test.ts',
  'test/ics-parse.test.ts',
  'test/import-deeplink.test.ts',
  'test/migrations-index.test.ts',
  'test/next.test.ts',
  'test/safe-fetch.test.ts',
  'test/schedule.test.ts',
  'test/today-now.test.ts',
];

// Note: @cloudflare/vitest-pool-workers was renamed @cloudflare/vitest-plugin; same API.
// The core suite runs against the self-hosted entry's wrangler config, so it never needs apps/cloud (npm run test:cloud has its own).
// Each test file gets its own household objects (isolated storage); the home household is the test Worker's only household by default.
export default defineConfig({
  test: {
    root: here,
    projects: [
      {
        test: {
          name: 'unit',
          include: UNIT_TESTS,
          environment: 'node',
        },
      },
      {
        plugins: [
          cloudflareTest({
            // env.local: ENV=local with the mock providers and the fixed clock (never production)
            wrangler: { configPath: path.resolve(here, '../../../apps/self/wrangler.example.jsonc'), environment: 'local' },
            miniflare: {
              bindings: {
                SESSION_KEY: 'test-session-key-0123456789abcdef0123456789abcdef',
                OPERATOR_TOKEN: 'test-operator-token-0123456789abcdef0123456789abcdef',
              },
            },
          }),
        ],
        test: {
          name: 'worker',
          include: ['test/**/*.test.ts'],
          exclude: UNIT_TESTS,
          setupFiles: ['./test/setup.ts'],
        },
      },
    ],
  },
});
