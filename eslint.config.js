import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    // scripts/okf-check.mjs and scripts/standards-check.mjs are standalone checkers with their own tests, so they are not linted here.
    ignores: [
      // the test app is an app of its own, installed and type checked in its own folder
      'test-app/**',
      'dist/**',
      'function-kit/lib/**',
      'test/functions-fixture/**',
      'coverage/**',
      '.stryker-tmp/**',
      'reports/**',
      'node_modules/**',
      'scripts/okf-check.mjs',
      'scripts/standards-check.mjs',
      'scripts/standards-check.test.mjs',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    files: ['**/*.mjs', '**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { process: 'readonly', console: 'readonly', URL: 'readonly', Buffer: 'readonly' },
    },
  },
);
