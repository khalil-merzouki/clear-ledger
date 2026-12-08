import { expect, test } from './browser'
import type { Session } from '../src/modules/user-management/api'

const admin = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'demo-operator@clearledger.invalid',
  role: 'admin',
  status: 'active',
  isDemo: true,
  demoExpiresAt: '2026-12-07T12:30:00.000Z',
  merchant: {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'ClearLedger Demo',
  },
} as const

test('public landing offers merchant signup, demo, and existing-user sign-in', async ({
  page,
}) => {
  await page.goto('/')

  await expect(
    page.getByRole('heading', {
      name: 'A clearer view of every incoming transfer.',
    }),
  ).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Try the demo' }),
  ).toHaveAttribute('href', '/demo')
  await expect(
    page.getByRole('link', { name: 'Sign in', exact: true }),
  ).toHaveAttribute('href', '/login')
  await expect(
    page.getByText('No real money moves.', { exact: false }),
  ).toBeVisible()
})

test('starts a seeded demo immediately, confirms role switching, and restarts data', async ({
  page,
}) => {
  let session: Session = { ...admin }
  let started = 0
  await page.route('**/api/demo/session', (route) => {
    started += 1
    return route.fulfill({ json: session })
  })
  await page.route('**/api/auth/session', (route) =>
    route.fulfill({ json: session }),
  )
  await page.route(/\/api\/operations\/deposits\?/, (route) =>
    route.fulfill({
      json: {
        items: [],
        total: 0,
        hasNext: false,
        counts: { all: 0, review: 0, waiting: 0, claims: 0 },
      },
    }),
  )
  await page.route('**/api/auth/step-up/start', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      operation: { kind: 'demo-role', role: 'agent' },
      method: 'email',
    })
    return route.fulfill({
      json: {
        id: '33333333-3333-4333-8333-333333333333',
        delivery: 'sent',
        demoCode: '583104',
      },
    })
  })
  await page.route('**/api/auth/step-up/email', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({ code: '583104' })
    return route.fulfill({ json: { grant: 'demo-confirmation-grant' } })
  })
  await page.route('**/api/demo/role', (route) => {
    expect(route.request().headers()['x-clearledger-demo-session']).toBe('true')
    expect(route.request().postDataJSON()).toEqual({
      role: 'agent',
      grant: 'demo-confirmation-grant',
    })
    session = { ...session, role: 'agent' }
    return route.fulfill({ json: session })
  })
  await page.route('**/api/demo/restart', (route) => {
    session = { ...admin }
    return route.fulfill({ json: session })
  })
  await page.route('**/api/operations/deposit-events', (route) =>
    route.fulfill({ status: 204 }),
  )

  await page.goto('/demo')
  await expect(page).toHaveURL(/\/deposits$/)
  await expect(
    page.getByText('Interactive demo', { exact: true }),
  ).toBeVisible()
  await expect(page.getByLabel('Try role')).toHaveValue('admin')
  await expect(
    page.getByText('Not available', { exact: true }).first(),
  ).toBeVisible()
  expect(started).toBe(1)

  await page.getByLabel('Try role').selectOption('agent')
  const confirmation = page.getByRole('dialog', {
    name: 'Demo confirmation — simulated',
  })
  await expect(confirmation.getByLabel('Email code')).toHaveValue('583104')
  await expect(
    confirmation.getByText('no email is sent', { exact: false }),
  ).toBeVisible()
  await confirmation
    .getByRole('button', { name: 'Confirm demo action' })
    .click()
  await expect(page.getByLabel('Try role')).toHaveValue('agent')

  await page.getByRole('button', { name: 'Restart demo' }).click()
  await expect(page.getByLabel('Try role')).toHaveValue('admin')
  await expect(
    page.getByRole('status').filter({ hasText: 'Demo data restored.' }),
  ).toBeVisible()
})
