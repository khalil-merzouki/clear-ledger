import type { Page } from '@playwright/test'
import type { Session } from '../src/modules/user-management/api'

export const demoSession: Session = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'admin@northstar.example',
  role: 'agent',
  status: 'active',
  isDemo: false,
  merchant: {
    id: '55555555-5555-4555-8555-555555555555',
    name: 'Northstar Commerce',
  },
}

export async function mockSession(page: Page, session: Session | null) {
  await page.route('**/api/auth/session', (route) =>
    route.fulfill(
      session
        ? { json: session }
        : { status: 401, json: { message: 'Sign-in could not be verified' } },
    ),
  )
}
