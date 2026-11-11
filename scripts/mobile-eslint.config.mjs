// Reuse the dashboard's installed tooling; no new native or npm dependencies.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const tseslint = require('typescript-eslint');
export default [{
  files: ['mobile/**/*.ts', 'mobile/**/*.tsx'],
  ignores: ['**/node_modules/**'],
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
  plugins: { '@typescript-eslint': tseslint.plugin },
  rules: { '@typescript-eslint/no-explicit-any': 'error', 'no-debugger': 'error', 'no-unreachable': 'error' },
}];
