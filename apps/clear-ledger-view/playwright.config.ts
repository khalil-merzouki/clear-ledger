import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4179'

export default defineConfig({
  testDir: './tests',
  timeout: 15_000,
  reporter: [['list'], ['./tests/coverage-reporter.ts']],
  use: { browserName: 'chromium', baseURL, actionTimeout: 5000 },
  webServer: {
    command:
      'pnpm exec vite build --sourcemap inline --minify false --outDir .test-build && pnpm exec vite preview --outDir .test-build --host 127.0.0.1 --port 4179 --strictPort',
    url: baseURL,
    reuseExistingServer: false,
  },
})
