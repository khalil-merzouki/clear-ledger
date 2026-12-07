import type { Page } from '@playwright/test'
import { expect, test } from './browser'
import { demoSession, mockSession } from './identity-fixtures'
import type {
  Account,
  Configuration,
  ConfigurationChange,
} from '../src/modules/merchant-configuration/api'

const account: Account = {
  id: '11111111-4444-4444-8444-111111111111',
  iban: 'NL91ABNA0417164300',
  bic: 'ABNANL2A',
  label: 'Euro account',
  active: true,
}
const backup: Account = {
  id: '11111111-4444-4444-8444-222222222222',
  iban: 'GB82WEST12345698765432',
  bic: 'WESTGB22',
  label: 'Replacement account',
  active: true,
}
const challenge = {
  id: '22222222-2222-4222-8222-222222222222',
  delivery: 'sent',
}

async function mockConfiguration(
  page: Page,
  seed: Partial<Configuration> = {},
) {
  const configurations: Configuration[] = (
    ['USD', 'EUR', 'CHF', 'GBP'] as const
  ).map((currency) => ({
    currency,
    accounts: [],
    revision: 0,
    ...(currency === (seed.currency ?? 'EUR') ? seed : {}),
  }))
  const changes: ConfigurationChange[] = []
  await mockSession(page, { ...demoSession, role: 'admin' })
  await page.route('**/api/merchant-configuration', (route) =>
    route.fulfill({ json: configurations }),
  )
  await page.route('**/api/auth/step-up/start', (route) =>
    route.fulfill({ json: challenge }),
  )
  await page.route('**/api/auth/step-up/email', (route) =>
    route.fulfill({ json: { grant: 'verified' } }),
  )
  await page.route('**/api/auth/step-up/cancel', (route) =>
    route.fulfill({ json: { cancelled: true } }),
  )
  await page.route('**/api/merchant-configuration/currencies/**', (route) => {
    const { grant, change } = route.request().postDataJSON() as {
      grant: string
      change: ConfigurationChange
    }
    const current = configurations.find(
      (entry) => entry.currency === change.currency,
    )!
    expect(grant).toBe('verified')
    expect(change.revision).toBe(current.revision)
    changes.push(change)
    current.revision++
    switch (change.kind) {
      case 'add-account':
        current.accounts = [{ ...account, ...change }]
        break
      case 'replace-account':
        current.accounts = [
          {
            ...backup,
            iban: change.iban,
            bic: change.bic,
            label: change.label,
          },
          ...current.accounts.map((item) =>
            item.id === change.accountId ? { ...item, active: false } : item,
          ),
        ]
        break
      case 'retire-account':
        current.accounts = current.accounts.map((item) =>
          item.id === change.accountId ? { ...item, active: false } : item,
        )
        break
      case 'select-account':
        current.accounts = current.accounts.map((item) => ({
          ...item,
          active: item.id === change.accountId,
        }))
        break
      case 'relabel-account':
        current.accounts = current.accounts.map((item) =>
          item.id === change.accountId
            ? { ...item, label: change.label }
            : item,
        )
        break
    }
    return route.fulfill({ json: current })
  })
  return changes
}

async function verify(page: Page) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Send email code' }).click()
  await dialog.getByLabel('Email code').fill('123456')
  await dialog.getByRole('button', { name: 'Verify and continue' }).click()
  await expect(dialog).toBeHidden()
}

test('validates bank information, verifies account setup, and makes EUR available immediately', async ({
  page,
}) => {
  const changes = await mockConfiguration(page)
  await page.goto('/merchant-settings')
  const currencies = page.getByRole('navigation', {
    name: 'Configuration currencies',
  })
  await expect(currencies.getByRole('button')).toHaveCount(4)
  await expect(page.getByText(/Set up a current EUR/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Routing rules' })).toHaveCount(0)
  await currencies.getByRole('button', { name: /CHF/ }).click()
  await expect(
    page.getByText('No receiving account has been added for CHF.'),
  ).toBeVisible()
  await currencies.getByRole('button', { name: /EUR/ }).click()
  await page.getByRole('button', { name: 'Add account' }).click()
  const form = page.getByRole('form', { name: 'New receiving account' })
  await form.getByLabel('IBAN').fill('NL92 ABNA 0417 1643 00')
  await form.getByLabel('BIC / SWIFT').fill('invalid')
  await form.getByRole('button', { name: 'Review new account' }).click()
  await expect(form.getByText(/Enter a valid IBAN/)).toBeVisible()
  await expect(form.getByText(/Enter a valid 8 or 11 character/)).toBeVisible()
  await form.getByLabel('IBAN').fill('nl91 abna 0417 1643 00')
  await form.getByLabel('BIC / SWIFT').fill('abna nl 2a')
  await form.getByLabel('Display label (optional)').fill('Euro account')
  await form.getByRole('button', { name: 'Review new account' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  expect(changes).toHaveLength(0)
  await form.getByRole('button', { name: 'Review new account' }).click()
  await verify(page)
  expect(changes[0]).toMatchObject({ iban: account.iban, bic: account.bic })
  await expect(
    currencies.getByRole('button', { name: 'EUR Account set' }),
  ).toBeVisible()
  await expect(
    currencies.getByRole('button', { name: 'CHF Uses EUR' }),
  ).toBeVisible()
  await expect(page.getByText(/Set up a current EUR/)).toHaveCount(0)
  await page.getByText('Bank details · 4300').click()
  await expect(page.getByText(account.iban)).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Retire account' }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit label' }).click()
  await page.getByLabel('Display label (optional)').fill('Collections')
  await page.getByRole('button', { name: 'Review label change' }).click()
  await verify(page)
  await expect(page.getByText('Collections', { exact: true })).toBeVisible()
})

test('replaces EUR in one verified operation and can select a retired account', async ({
  page,
}) => {
  const changes = await mockConfiguration(page, { accounts: [account] })
  await page.goto('/merchant-settings')
  await page.getByRole('button', { name: 'Replace account' }).click()
  const form = page.getByRole('form', { name: 'Replace receiving account' })
  await form.getByLabel('IBAN').fill(backup.iban)
  await form.getByLabel('BIC / SWIFT').fill(backup.bic)
  await form.getByLabel('Display label (optional)').fill(backup.label!)
  await form.getByRole('button', { name: 'Review replacement' }).click()
  await verify(page)
  expect(changes[0]).toMatchObject({
    kind: 'replace-account',
    accountId: account.id,
    iban: backup.iban,
  })
  await expect(page.getByText('Retired', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Use this account' }).click()
  await verify(page)
  expect(changes[1]).toMatchObject({
    kind: 'select-account',
    accountId: account.id,
  })
})

test('retires a non-EUR account after verification', async ({ page }) => {
  const changes = await mockConfiguration(page, {
    currency: 'CHF',
    accounts: [backup],
  })
  await page.goto('/merchant-settings')
  await page.getByRole('button', { name: 'CHF Account set' }).click()
  await page.getByRole('button', { name: 'Retire account' }).click()
  await verify(page)
  expect(changes[0]).toMatchObject({
    kind: 'retire-account',
    accountId: backup.id,
    currency: 'CHF',
  })
  await expect(page.getByText('Retired', { exact: true })).toBeVisible()
})

test('creates, rotates, and revokes API keys with fresh verification and saves deposit policies', async ({
  page,
}) => {
  await mockConfiguration(page)
  const id = '11111111-4444-4444-8444-999999999999'
  let keys: {
    id: string
    label: string
    scopes: string[]
    createdAt: string
    revokedAt: string | null
  }[] = []
  let policy: unknown = { timezone: 'UTC', auto: {}, fees: {}, fx: [] }
  const changes: string[] = []
  await page.route('**/api/operations/deposit-policy', (route) =>
    route.fulfill({ json: { keys, policy, simulationEnabled: true } }),
  )
  await page.route('**/api/operations/deposit-changes', (route) => {
    const { change, grant } = route.request().postDataJSON()
    expect(grant).toBe('verified')
    changes.push(change.action)
    if (change.action === 'create-key') {
      keys = [
        {
          id,
          label: change.label,
          scopes: change.scopes,
          createdAt: '2026-11-26T10:00:00Z',
          revokedAt: null,
        },
      ]
      return route.fulfill({ json: { secret: 'cl_initial' } })
    }
    if (change.action === 'rotate-key')
      return route.fulfill({ json: { secret: 'cl_rotated' } })
    if (change.action === 'revoke-key')
      keys[0].revokedAt = '2026-11-26T11:00:00Z'
    if (change.action === 'set-policy') policy = change.policy
    return route.fulfill({ json: {} })
  })
  await page.goto('/merchant-settings')
  await page.getByLabel('API key label').fill('Order service')
  await page.getByRole('button', { name: 'Review new API key' }).click()
  await expect(page.getByRole('alert')).toContainText('choose merchant scopes')
  await page.getByRole('checkbox', { name: 'Create deposits' }).check()
  await page.getByRole('checkbox', { name: 'Read deposits' }).check()
  await page.getByRole('button', { name: 'Review new API key' }).click()
  await verify(page)
  await expect(page.getByText('cl_initial')).toBeVisible()
  await page.getByRole('button', { name: 'Hide secret' }).click()
  await expect(page.getByText('cl_initial')).toHaveCount(0)
  await page.getByRole('button', { name: 'Rotate key' }).click()
  await verify(page)
  await expect(page.getByText('cl_rotated')).toBeVisible()
  await page.getByRole('button', { name: 'Revoke key' }).click()
  await verify(page)
  await expect(page.getByText('Revoked', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Edit deposit policies' }).click()
  await page.getByLabel('Claim timezone').fill('Europe/Madrid')
  const eur = page.getByRole('group', { name: 'EUR', exact: true })
  await eur.getByLabel('Automatic pre-confirmation limit').fill('150')
  await eur.getByRole('checkbox', { name: 'high trust' }).check()
  await eur.getByLabel('Documented fee tolerance').fill('2.50')
  await eur.getByRole('checkbox', { name: 'Convert EUR to CHF' }).check()
  await page.getByRole('button', { name: 'Review policy changes' }).click()
  await verify(page)
  expect(changes).toEqual([
    'create-key',
    'rotate-key',
    'revoke-key',
    'set-policy',
  ])
  expect(policy).toEqual({
    timezone: 'Europe/Madrid',
    auto: { EUR: { maxMinor: 15000, trust: ['high'] } },
    fees: { EUR: 250 },
    fx: [{ from: 'EUR', to: 'CHF' }],
  })
})
