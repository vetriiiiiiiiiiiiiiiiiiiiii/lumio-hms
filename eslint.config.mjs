import reactHooks from 'eslint-plugin-react-hooks';
// Shared flat ESLint config for all TypeScript packages.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/dist-web/**', '**/public/app/**', '**/node_modules/**', '**/coverage/**', 'prisma/migrations/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: ['**/*.mjs', '**/seed/**', 'infrastructure/**', '**/test/**'],
    rules: { 'no-console': 'off' },
  },
  // A hook inside a callback compiles but breaks the screen when it opens (React error #321).
  { files: ['apps/hospital-app/src/**/*.{ts,tsx}', 'apps/web/src/**/*.{ts,tsx}', 'packages/ui/react/**/*.tsx'], plugins: { 'react-hooks': reactHooks }, rules: { 'react-hooks/rules-of-hooks': 'error' } },
);
