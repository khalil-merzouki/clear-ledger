import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
      'clearledger-app/**',
      '**/dist/**',
      '**/coverage/**',
      '**/test-results/**',
      '**/.test-build/**',
      '**/.tanstack/**',
      '**/routeTree.gen.ts',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['apps/clear-ledger-view/src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': hooks },
    rules: hooks.configs.recommended.rules,
  },
  {
    files: ['apps/clear-ledger-server/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
)
