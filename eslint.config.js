// Root ESLint flat config. Applies to every workspace (apps/*, packages/*, contracts/*).
// Each package runs `eslint .` from its own directory; ESLint 10 looks upward for this file.
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/.turbo/**',
      '**/coverage/**',
      '**/playwright-report/**',
      '**/test-results/**',
      '**/next-env.d.ts',
      'contracts/**/managed/**',
      '**/drizzle/meta/**',
      // Hushh integration: third-party MIT source vendored verbatim and the Compact 0.36.1 output.
      'packages/payments-hushh/vendor/**',
      'packages/payments-hushh/src/managed/**',
      // Vite-built Hushh island + zk assets published by apps/web/scripts/hushh-sync.mjs (gitignored).
      'apps/web/public/hushh/**',
      // Buyer credential island + zk assets published by apps/web/scripts/credential-island-sync.mjs (gitignored).
      'apps/web/public/credentials/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: { ...globals.node, ...globals.browser, ...globals.es2023 },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-explicit-any': 'error',
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
    },
  },
  {
    files: ['**/*.tsx'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs['recommended-latest'].rules },
  },
  {
    // Config / tooling files may use console and loose typing.
    files: ['**/*.config.{js,ts,mjs}', '**/scripts/**', '**/seed.ts', '**/migrate.ts'],
    rules: { 'no-console': 'off' },
  },
  prettier,
);
