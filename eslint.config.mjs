import js from '@eslint/js'
import hooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {
    ignores: [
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
    files: ['apps/clear-ledger-{view,demo}/src/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': hooks },
    rules: hooks.configs.recommended.rules,
  },
  {
    files: [
      'apps/clear-ledger-server/**/*.ts',
      'apps/clear-ledger-demo/server/**/*.ts',
      'apps/clear-ledger-demo/*.config.ts',
    ],
    languageOptions: { globals: globals.node },
  },
)
