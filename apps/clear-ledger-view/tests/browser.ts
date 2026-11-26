import { test as base } from '@playwright/test'
import { CDPClient } from 'monocart-coverage-reports'

export { expect } from '@playwright/test'

export const test = base.extend<{ captureCoverage: () => Promise<void> }>({
  captureCoverage: [
    async ({ page, baseURL }, use, testInfo) => {
      type Session = NonNullable<Parameters<typeof CDPClient>[0]['session']>
      const session = await page.context().newCDPSession(page)
      // Playwright narrows method names to CDP commands, while Monocart's adapter uses string.
      const client = await CDPClient({ session: session as unknown as Session })
      if (!client)
        throw new Error('Chromium coverage session could not be started')

      const capture = async () => {
        const entries = (await client.stopJSCoverage()).filter(({ url }) =>
          url.startsWith(`${baseURL}/assets/`),
        )
        if (entries.length) {
          await testInfo.attach('chromium-coverage', {
            body: JSON.stringify(entries),
            contentType: 'application/json',
          })
        }
      }

      await client.startJSCoverage()
      try {
        await use(async () => {
          await capture()
          await client.startJSCoverage()
        })
      } finally {
        try {
          await capture()
        } finally {
          await client.close()
        }
      }
    },
    { auto: true },
  ],
})
