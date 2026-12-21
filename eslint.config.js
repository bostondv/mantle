import compat from 'eslint-plugin-compat';
import tseslint from 'typescript-eslint';

// Minimal on purpose. Browser code (packages/core/web, packages/ui) is checked against `browserslist` (chrome >= 106)
// and may not use dangerouslySetInnerHTML (imported and user text is never inserted as HTML).
//
// Layering: packages/** imports no app, and apps/self never imports apps/cloud (the hosted entry), so the self-hosted build
// stays buildable without the hosted one. scripts/check-boundary.ts enforces the same rule by grep, which a lint-disable cannot hide.
const APP_IMPORTS = [
  { regex: '(^|/)apps/[^/]+(/|$)', message: 'packages/** may not import an app (apps/self, apps/cloud, apps/frame).' },
  { regex: '^@fd/(self|cloud|frame)(/|$)', message: 'packages/** may not import the app packages @fd/self, @fd/cloud or @fd/frame.' },
];
const CLOUD_IMPORTS = [
  { regex: '(^|/)(apps/)?cloud(/|$)', message: 'apps/self may not import apps/cloud (also as ../cloud): the self-hosted build must not need the hosted entry.' },
  { regex: '^@fd/cloud(/|$)', message: 'apps/self may not import @fd/cloud: the self-hosted build must not need the hosted entry.' },
];

export default tseslint.config(
  { ignores: ['**/dist/**', '**/.wrangler/**', 'node_modules/**', 'design/**', 'fixtures/**', 'packages/core/worker/migrations/**', 'test-results/**', 'playwright-report/**'] },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned (plan: Security, Rendering).' },
        { selector: "Property[key.name='dangerouslySetInnerHTML']", message: 'dangerouslySetInnerHTML is banned.' },
      ],
    },
  },
  { files: ['packages/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': ['error', { patterns: APP_IMPORTS }] } },
  { files: ['apps/self/**/*.{ts,tsx}'], rules: { 'no-restricted-imports': ['error', { patterns: CLOUD_IMPORTS }] } },
  { files: ['packages/core/web/src/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'], ...compat.configs['flat/recommended'] },
);
