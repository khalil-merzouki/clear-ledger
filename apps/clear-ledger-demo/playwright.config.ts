import { defineConfig } from '@playwright/test'
import { demoTestPort } from './server/api'

const baseURL = 'http://127.0.0.1:' + demoTestPort

export default defineConfig({
  testDir: './tests',
  workers: 1,
  use: { baseURL },
  webServer: {
    command: 'pnpm dev --mode test',
    url: baseURL,
    env: {
      DEMO_LEDGER_URL: 'http://127.0.0.1:4191',
      DEMO_BRIDGE_SECRET: 's'.repeat(32),
      DEMO_MERCHANTS: JSON.stringify([
        {
          id: 'northstar',
          name: 'Northstar Commerce',
          apiKey: 'cl_' + 'k'.repeat(43),
        },
      ]),
    },
  },
})
