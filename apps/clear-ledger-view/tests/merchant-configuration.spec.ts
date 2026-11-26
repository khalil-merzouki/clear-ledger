import type { Page } from '@playwright/test'
import { expect, test } from './browser'
import { demoSession, mockSession } from './identity-fixtures'
import type {
  Account,
  Configuration,
  ConfigurationChange,
  Rule,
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
  label: 'Backup account',
  active: true,
}
const rule: Rule = {
  id: '11111111-4444-4444-8444-333333333333',
  accountId: account.id,
  minMinor: 10000,
  maxMinor: null,
  trust: 'high',
  active: true,
  priority: 1,
}
const nextRule: Rule = {
  ...rule,
  accountId: backup.id,
  id: '11111111-4444-4444-8444-444444444444',
  active: false,
  priority: 2,
}
const challenge = {
  id: '22222222-2222-4222-8222-222222222222',
  delivery: 'sent',
}

async function mockConfiguration(
  page: Page,
  seed: Partial<Configuration> = {},
) {
  let current: Configuration = {
    currency: 'EUR',
    enabled: false,
    accounts: [],
    rules: [],
    defaultAccountId: null,
    revision: 0,
    ...seed,
  }
  const changes: ConfigurationChange[] = []
  await mockSession(page, { ...demoSession, role: 'admin' })
  await page.route('**/api/merchant-configuration', (route) =>
    route.fulfill({
      json: [
        {
          ...current,
          currency: 'USD',
          enabled: false,
          accounts: [],
          rules: [],
          defaultAccountId: null,
          revision: 0,
        },
        current,
        {
          ...current,
          currency: 'CHF',
          enabled: false,
          accounts: [],
          rules: [],
          defaultAccountId: null,
          revision: 0,
        },
        {
          ...current,
          currency: 'GBP',
          enabled: false,
          accounts: [],
          rules: [],
          defaultAccountId: null,
          revision: 0,
        },
      ],
    }),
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
  await page.route(
    '**/api/merchant-configuration/currencies/EUR**',
    (route) => {
      const { grant, change } = route.request().postDataJSON() as {
        grant: string
        change: ConfigurationChange
      }
      expect(grant).toBe('verified')
      expect(change.revision).toBe(current.revision)
      changes.push(change)
      current = { ...current, revision: current.revision + 1 }
      switch (change.kind) {
        case 'add-account':
          current = {
            ...current,
            accounts: [account],
            defaultAccountId: account.id,
          }
          break
        case 'currency-status':
          current = { ...current, enabled: change.enabled }
          break
        case 'set-default':
          current = { ...current, defaultAccountId: change.accountId }
          break
        case 'account-status':
          current.accounts = current.accounts.map((item) =>
            item.id === change.accountId
              ? { ...item, active: change.active }
              : item,
          )
          break
        case 'relabel-account':
          current.accounts = current.accounts.map((item) =>
            item.id === change.accountId
              ? { ...item, label: change.label }
              : item,
          )
          break
        case 'rule-order':
          current.rules = change.ruleIds.map((id, index) => ({
            ...current.rules.find((item) => item.id === id)!,
            priority: index + 1,
          }))
          break
        case 'rule-status':
          current.rules = current.rules.map((item) =>
            item.id === change.ruleId
              ? { ...item, active: change.active }
              : item,
          )
          break
        case 'edit-rule':
          current.rules = current.rules.map((item) =>
            item.id === change.ruleId
              ? { ...item, ...mockRuleFields(change.conditions) }
              : item,
          )
          break
        case 'add-rule':
          current.rules = [
            ...current.rules,
            {
              ...nextRule,
              ...mockRuleFields(change.conditions),
              accountId: change.accountId,
            },
          ]
          break
      }
      return route.fulfill({ json: current })
    },
  )
  return changes
}

function mockRuleFields(conditions: {
  minAmount: string | null
  maxAmount: string | null
  trust: Rule['trust']
}) {
  return {
    minMinor:
      conditions.minAmount === null ? null : Number(conditions.minAmount) * 100,
    maxMinor:
      conditions.maxAmount === null ? null : Number(conditions.maxAmount) * 100,
    trust: conditions.trust,
  }
}

async function verify(page: Page) {
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Send email code' }).click()
  await dialog.getByLabel('Email code').fill('123456')
  await dialog.getByRole('button', { name: 'Verify and continue' }).click()
  await expect(dialog).toBeHidden()
}

test('validates bank information, verifies account setup, and enables a currency explicitly', async ({
  page,
}) => {
  const changes = await mockConfiguration(page)
  await page.goto('/merchant-settings')
  const currencies = page.getByRole('navigation', {
    name: 'Configuration currencies',
  })
  await expect(currencies.getByRole('button')).toHaveCount(4)
  await currencies.getByRole('button', { name: /CHF/ }).click()
  await expect(
    page.getByRole('heading', { name: 'CHF settings' }),
  ).toBeVisible()
  await currencies.getByRole('button', { name: /EUR/ }).click()
  await expect(
    page.getByRole('button', { name: 'Enable currency' }),
  ).toBeDisabled()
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
  await expect(page.getByText('Default: Euro account')).toBeVisible()
  await page.getByText('Bank details · 4300').click()
  await expect(page.getByText(account.iban)).toBeVisible()
  await page.getByRole('button', { name: 'Enable currency' }).click()
  await verify(page)
  await expect(
    currencies.getByRole('button', { name: 'EUR Enabled' }),
  ).toBeVisible()
  await expect(
    page.getByRole('button', { name: 'Deactivate account' }),
  ).toBeDisabled()
  await page.getByRole('button', { name: 'Edit label' }).click()
  await page.getByLabel('Display label (optional)').fill('Collections')
  await page.getByRole('button', { name: 'Review label change' }).click()
  await verify(page)
  await expect(page.getByText('Default: Collections')).toBeVisible()
  await page.getByRole('button', { name: 'Disable currency' }).click()
  await verify(page)
  await page.getByRole('button', { name: 'Deactivate account' }).click()
  await verify(page)
  await page.getByRole('button', { name: 'Reactivate account' }).click()
  await verify(page)
})

test('validates rule conditions, verifies rule priority, and previews routing', async ({
  page,
}) => {
  const changes = await mockConfiguration(page, {
    enabled: true,
    accounts: [account, backup],
    defaultAccountId: account.id,
    rules: [rule, nextRule],
  })
  await page.route('**/api/merchant-configuration/routing-test', (route) => {
    expect(route.request().postDataJSON()).toEqual({
      currency: 'EUR',
      amount: '125.00',
      trust: 'high',
    })
    return route.fulfill({
      json: { kind: 'rule', ruleId: rule.id, priority: 2, account },
    })
  })
  await page.goto('/routing-rules')
  const rules = page.getByRole('region', { name: 'Routing rules' })
  await rules.getByRole('button', { name: 'Move rule 2 up' }).click()
  await rules.getByRole('button', { name: 'Reset order' }).click()
  await rules.getByRole('button', { name: 'Move rule 2 up' }).click()
  await rules.getByRole('button', { name: 'Review priority changes' }).click()
  await verify(page)
  expect(changes[0]).toMatchObject({
    kind: 'rule-order',
    ruleIds: [nextRule.id, rule.id],
  })
  await rules
    .getByRole('button', { name: 'Activate rule', exact: true })
    .click()
  await verify(page)
  const second = rules.getByRole('listitem', { name: 'Routing rule 2' })
  await second.getByRole('button', { name: 'Edit conditions' }).click()
  const edit = second.getByRole('form', { name: 'Edit routing rule' })
  await expect(edit.getByLabel('Target account')).toHaveCount(0)
  await edit.getByLabel('Minimum amount').fill('125.00')
  await edit.getByLabel('Maximum amount').fill('100.00')
  await edit.getByRole('button', { name: 'Review rule changes' }).click()
  await expect(edit.getByRole('alert')).toHaveText(
    /Maximum amount must be at least/,
  )
  await edit.getByLabel('Maximum amount').fill('125.00')
  await edit.getByRole('button', { name: 'Review rule changes' }).click()
  await verify(page)
  const preview = page.getByRole('region', { name: 'Test routing' })
  await preview.getByRole('button', { name: 'Test routing' }).click()
  await expect(preview.getByRole('alert')).toBeVisible()
  await preview.getByLabel('Deposit amount').fill('125.00')
  await preview.getByLabel('Customer trust').selectOption('high')
  await preview.getByRole('button', { name: 'Test routing' }).click()
  await expect(preview.getByRole('status')).toContainText('Matched rule 2')
})

test('creates an inactive trust-only rule and lets a verified admin switch the default', async ({
  page,
}) => {
  const changes = await mockConfiguration(page, {
    accounts: [account, backup],
    defaultAccountId: account.id,
  })
  await page.goto('/routing-rules')
  await page.getByRole('button', { name: 'Add rule' }).click()
  const form = page.getByRole('form', { name: 'New routing rule' })
  await form.getByRole('button', { name: 'Review new rule' }).click()
  await expect(
    form.getByText('Select an active receiving account.'),
  ).toBeVisible()
  await expect(
    form.getByText('Enter an amount boundary or select a trust level.'),
  ).toBeVisible()
  await form.getByLabel('Target account').selectOption(backup.id)
  await form.getByRole('combobox', { name: 'Trust level' }).selectOption('vip')
  await form.getByRole('button', { name: 'Review new rule' }).click()
  await verify(page)
  const rule = page.getByRole('listitem', { name: 'Routing rule 1' })
  await expect(rule.getByText('Inactive')).toBeVisible()
  await page
    .getByRole('link', { name: 'Merchant settings', exact: true })
    .last()
    .click()
  await page.getByRole('button', { name: 'Set as default' }).click()
  await verify(page)
  expect(changes[1]).toMatchObject({
    kind: 'set-default',
    accountId: backup.id,
  })
  await expect(page.getByText('Default: Backup account')).toBeVisible()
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
