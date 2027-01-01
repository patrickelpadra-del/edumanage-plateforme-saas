import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';

export default ts.config(
  { ignores: ['**/dist/**', '**/node_modules/**', 'docs/prototype-original/**', 'e2e/resultats/**'] },
  js.configs.recommended,
  ...ts.configs.recommended,
  { languageOptions: { globals: globals.node } },
  {
    rules: {
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-syntax': ['error', { selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]', message: 'Le HTML injecté est interdit : risque de script malveillant.' }],
      'no-restricted-properties': ['error', { property: 'innerHTML', message: 'Le HTML injecté est interdit : risque de script malveillant.' }],
    },
  },
  {
    files: ['apps/api/src/**/*.ts', 'apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { '@typescript-eslint/no-floating-promises': 'error', '@typescript-eslint/await-thenable': 'error' },
  },
  { files: ['apps/web/src/**', 'apps/web/sw.template.js', 'e2e/**', 'scripts/icons.mjs'], languageOptions: { globals: { ...globals.browser, ...globals.serviceworker, __FILES__: 'readonly' } } },
);
