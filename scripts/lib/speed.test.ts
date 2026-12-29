import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appFiles, speedFiles } from './speed.ts';

test('server sign-in, tests and docs cannot change speed', () => {
  assert.deepEqual(speedFiles(['packages/core/worker/src/google/oauth.ts', 'packages/core/worker/test/google-routes.test.ts', 'AGENTS.md', 'docs/quality/results/run.json', 'scripts/setup.ts']), []);
});

test('screens, data routes, budgets, dependencies and unknown folders can', () => {
  const files = ['packages/core/web/src/start.tsx', 'packages/ui/src/tokens.css', 'packages/core/worker/src/routes/today.ts', 'e2e/quality/budgets.ts', 'pnpm-lock.yaml', 'packages/new/a.ts', 'scripts/quality.ts'];
  assert.deepEqual(speedFiles(files), files);
});

test('version bumps, native shells, docs and unit tests need no browser run', () => {
  const files = ['apps/frame/build.sh', 'apps/mobile/android/variables.gradle', 'apps/mobile/ios/App/App.xcodeproj/project.pbxproj', 'apps/mobile/README.md', 'docs/releasing.md', 'packages/core/worker/test/lists.test.ts'];
  assert.deepEqual(appFiles(files), []);
  assert.deepEqual(speedFiles(files), []);
});

test('server code and browser specs need e2e even when they cannot change speed', () => {
  const files = ['packages/core/worker/src/google/oauth.ts', 'e2e/lists.spec.ts', 'apps/cloud/e2e/billing.spec.ts'];
  assert.deepEqual(appFiles(files), files);
  assert.deepEqual(speedFiles(files), []);
});

test('quality specs are measured', () => {
  assert.deepEqual(speedFiles(['e2e/quality/perf.spec.ts']), ['e2e/quality/perf.spec.ts']);
});
