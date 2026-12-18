import type { Page } from '@playwright/test'
import { expect, test } from './browser'
import { demoSession, mockSession } from './identity-fixtures'
import type {
  Deposit,
  DepositDetailData,
} from '../src/modules/deposit/deposit-schema'

const ref = 'CLABC123'
const id = '11111111-4444-4444-8444-111111111111'
const shortId = `${id.slice(0, 12)}...`
const otherId = '11111111-4444-4444-8444-222222222222'
const receiptId = '11111111-4444-4444-8444-333333333333'
const recorded = '2026-11-26T10:00:00Z'
const principal = { ...demoSession, role: 'supervisor' } as const
const item: Deposit = {
  id,
  orderReference: 'order-14',
  customerReference: 'customer-reference-01',
  trust: 'high',
  amount: '125.00',
  currency: 'CHF',
  state: 'created',
  version: 1,
  createdAt: recorded,
  lastUpdatedAt: recorded,
  lastUpdatedBy: 'proof-assessment',
  claimDueAt: null,
  replacesDepositId: null,
  failureReason: null,
  confirmationKind: null,
  reviewReady: true,
  instructions: {
    receivingAccountId: otherId,
    accountCurrency: 'EUR',
    iban: 'NL91ABNA0417164300',
    bic: 'ABNANL2A',
    label: 'Collections',
    reference: ref,
  },
}
const receipt = {
  id: receiptId,
  externalId: 'bank-transaction-1',
  reference: ref,
  ibanLastFour: '4300',
  amount: '130.00',
  currency: 'CHF' as const,
  receivedAt: recorded,
  status: 'overpayment',
  candidateId: id,
  allocatedDepositId: null,
}

async function workspace(page: Page, seed: Partial<Deposit> = {}) {
  await mockSession(page, principal)
  let deposit = { ...item, ...seed }
  let lease: DepositDetailData['lease'] = null
  const filtered: URLSearchParams[] = []
  await page.route('**/api/operations/deposit-events', (route) =>
    route.fulfill({ status: 204 }),
  )
  await page.route(/\/api\/operations\/deposits\?/, (route) => {
    const params = new URL(route.request().url()).searchParams
    filtered.push(params)
    const matches =
      (!params.get('reference') || params.get('reference') === ref) &&
      (!params.get('status') || params.get('status') === deposit.state) &&
      (!params.get('currency') ||
        params.get('currency') === deposit.currency) &&
      (params.get('queue') !== 'claims' || deposit.state === 'to-claim')
    const rows = matches
      ? [
          deposit,
          ...(!params.get('reference') && params.get('queue') === 'all'
            ? [
                {
                  ...deposit,
                  id: otherId,
                  instructions: {
                    ...deposit.instructions,
                    reference: 'CLSECOND',
                  },
                },
              ]
            : []),
        ]
      : []
    return route.fulfill({
      json: {
        items: rows,
        total: rows.length,
        hasNext: false,
        counts: { all: 2, review: 1, waiting: 0, claims: 1 },
      },
    })
  })
  await page.route(/\/api\/operations\/deposits\/[a-f0-9-]+$/, (route) => {
    const selected = route.request().url().split('/').at(-1)
    return route.fulfill({
      json: {
        deposit:
          selected === id
            ? deposit
            : {
                ...deposit,
                id: otherId,
                instructions: {
                  ...deposit.instructions,
                  reference: 'CLSECOND',
                },
              },
        events: [
          {
            actor: 'operator',
            action: 'created',
            detail: null,
            createdAt: recorded,
          },
        ],
        proofs: [
          {
            id: otherId,
            status: 'assessed',
            contentType: 'application/pdf',
            outcome: 'credible',
            assessment: 'Fields match.',
            createdAt: recorded,
          },
        ],
        receipts: [receipt],
        lease,
      },
    })
  })
  await page.route('**/api/operations/deposits/*/lease', (route) => {
    const { action } = route.request().postDataJSON()
    lease =
      action === 'release'
        ? null
        : { mine: true, owner: principal.email, expiresAt: recorded }
    return route.fulfill({
      json: lease
        ? { token: 'test-lease', expiresAt: recorded }
        : { released: true },
    })
  })
  await page.route('**/api/operations/deposits/*/decisions', (route) => {
    const { decision, lease: proof } = route.request().postDataJSON()
    expect(proof).toBe('test-lease')
    expect(decision.version).toBe(deposit.version)
    if (decision.action !== 'follow-up') {
      deposit = {
        ...deposit,
        version: deposit.version + 1,
        state: decision.action === 'pre-confirm' ? 'pre-confirmed' : 'failed',
        failureReason: decision.reason,
      }
      lease = null
    }
    return route.fulfill({ json: deposit })
  })
  await page.route('**/api/auth/step-up/start', (route) =>
    route.fulfill({ json: { id, delivery: 'sent' } }),
  )
  await page.route('**/api/auth/step-up/email', (route) =>
    route.fulfill({ json: { grant: 'verified' } }),
  )
  await page.route('**/api/operations/deposit-changes', (route) => {
    const { grant, change } = route.request().postDataJSON()
    expect(grant).toBe('verified')
    expect(change).toMatchObject({
      action: 'resolve-receipt',
      disposition: 'refund-handled-externally',
      receiptId,
    })
    deposit = {
      ...deposit,
      state: 'confirmed',
      confirmationKind: 'exception',
      version: deposit.version + 1,
    }
    lease = null
    return route.fulfill({ json: deposit })
  })
  return filtered
}

test('searches persisted deposits by transfer reference with the keyboard and shows the original instructions', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  const queries = await workspace(page)
  await page.goto('/deposits')
  await expect(page).toHaveURL(/\/deposits$/)
  const search = page.getByRole('searchbox')
  await expect(search).toBeVisible()
  await page.keyboard.press('/')
  await expect(search).toBeFocused()
  await search.fill(ref)
  await expect(page.getByText('Showing 1–1 of 1 deposits')).toBeVisible()
  expect(queries.at(-1)?.get('reference')).toBe(ref)
  const headers = await page
    .locator('.deposit-table thead th')
    .allTextContents()
  expect(headers.slice(0, 8)).toEqual([
    'Deposit ID',
    'Status',
    'Amount',
    'Customer reference',
    'Receiving account',
    'Created',
    'Last updated',
    'Last updated by',
  ])
  await expect(page.getByText(shortId, { exact: true })).toBeVisible()
  await expect(page.getByText('customer-ref...', { exact: true })).toBeVisible()
  await expect(page.getByText('Proof assessment bot')).toBeVisible()
  const tooltips = page.locator('.full-reference-tooltip')
  await tooltips.nth(0).hover()
  await expect
    .poll(() =>
      tooltips
        .nth(0)
        .evaluate((element) => getComputedStyle(element, '::after').visibility),
    )
    .toBe('visible')
  expect(
    await tooltips
      .nth(0)
      .evaluate((element) => getComputedStyle(element, '::after').content),
  ).toContain(id)
  await tooltips.nth(1).hover()
  await expect
    .poll(() =>
      tooltips
        .nth(1)
        .evaluate((element) => getComputedStyle(element, '::after').visibility),
    )
    .toBe('visible')
  expect(
    await tooltips
      .nth(1)
      .evaluate((element) => getComputedStyle(element, '::after').content),
  ).toContain(item.customerReference)
  const row = page.getByRole('button', {
    name: `Open deposit ${id}`,
    exact: true,
  })
  await row.press('Enter')
  const drawer = page.getByRole('dialog', { name: ref })
  await expect(drawer.getByText('Receiving account currency')).toBeVisible()
  await expect(drawer.getByText('EUR', { exact: true })).toBeVisible()
  await expect(drawer.getByText(item.customerReference)).toHaveCount(0)
  await expect(drawer.getByText(item.instructions.iban)).toBeVisible()
  await expect(drawer.getByText('CHF 125.00', { exact: true })).toBeVisible()
  await drawer.getByRole('button', { name: 'Copy Deposit ID' }).click()
  await expect(drawer.getByText('Copied', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id)
  await drawer.getByRole('button', { name: 'Copy Transfer reference' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(ref)
  await drawer.getByRole('button', { name: 'Activity' }).click()
  await expect(drawer.getByText('operator', { exact: false })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(row).toBeFocused()
})

test('uses server-side queue, amount, currency and date filters from the left navigation on mobile', async ({
  page,
}) => {
  const queries = await workspace(page, { state: 'to-claim' })
  await page.setViewportSize({ width: 450, height: 900 })
  await page.goto('/deposits')
  await page.getByLabel('Deposit currency').selectOption('CHF')
  await page.getByLabel('Deposit status').selectOption('to-claim')
  await page.getByRole('button', { name: 'Filters', exact: true }).click()
  await page.getByLabel('Min. amount').fill('100')
  await page.getByLabel('From date').fill('2026-11-01')
  await expect.poll(() => queries.at(-1)?.get('from')).toBe('2026-11-01')
  expect(queries.at(-1)?.get('minAmount')).toBe('100')
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await page.getByRole('button', { name: 'Open menu' }).click()
  await page.getByRole('link', { name: 'Recovery' }).click()
  await expect(
    page.getByRole('heading', { name: 'Recovery', exact: true }),
  ).toBeVisible()
  await expect.poll(() => queries.at(-1)?.get('queue')).toBe('claims')
})

test('starts and releases an operator review and records provisional acceptance', async ({
  page,
}) => {
  await workspace(page)
  await page.goto('/deposits')
  await page.locator('button.deposit-id').first().click()
  const drawer = page.getByRole('dialog', { name: ref })
  await expect(
    drawer.getByRole('link', { name: 'Download proof' }),
  ).toBeVisible()
  await drawer.getByRole('button', { name: 'Start review' }).click()
  await drawer.getByRole('button', { name: 'Release review' }).click()
  await drawer.getByRole('button', { name: 'Start review' }).click()
  await drawer.getByRole('button', { name: 'Pre-confirm proof' }).click()
  await drawer
    .getByLabel('Decision reason')
    .fill('Proof details checked by operator')
  await drawer.getByRole('button', { name: 'Submit decision' }).click()
  await expect(
    drawer.getByText('Provisionally accepted · awaiting bank receipt'),
  ).toBeVisible()
})

test('imports a simulated receipt, opens the linked deposit, and verifies an overpayment disposition', async ({
  page,
}) => {
  await workspace(page)
  await page.route(/\/api\/operations\/receipts\?/, (route) =>
    route.fulfill({
      json: { items: [receipt], hasNext: false, simulationEnabled: true },
    }),
  )
  await page.route('**/api/operations/receipts', (route) => {
    expect(route.request().postDataJSON()).toMatchObject({
      amount: '130.00',
      currency: 'CHF',
    })
    return route.fulfill({ json: receipt })
  })
  await page.goto('/reconciliation')
  await page.getByRole('button', { name: 'Import simulated receipt' }).click()
  await page.getByLabel('Receipt ID').fill('receipt-2')
  await page.getByLabel('Transfer reference').fill(ref)
  await page.getByLabel('Receiving IBAN').fill(item.instructions.iban)
  await page.getByLabel('Received amount').fill('130.00')
  await page
    .getByRole('combobox', { name: 'Currency', exact: true })
    .selectOption('CHF')
  await page.getByLabel('Received at (local time)').fill('2026-11-26T11:00')
  await page.getByRole('button', { name: 'Queue receipt' }).click()
  await page.getByRole('button', { name: 'Open deposit' }).click()
  const drawer = page.getByRole('dialog', { name: ref })
  await drawer.getByRole('button', { name: 'Start review' }).click()
  await drawer
    .getByRole('button', { name: 'Refund handled externally' })
    .click()
  await drawer
    .getByLabel('Decision reason')
    .fill('Excess returned outside ClearLedger')
  await drawer.getByRole('button', { name: 'Submit decision' }).click()
  const verification = page.getByRole('dialog', {
    name: 'Verify your identity',
  })
  await verification.getByRole('button', { name: 'Send email code' }).click()
  await verification.getByLabel('Email code').fill('123456')
  await verification
    .getByRole('button', { name: 'Verify and continue' })
    .click()
  await expect(drawer.getByText('Confirmation · exception')).toBeVisible()
})

test('shows investigation evidence and verifies a manual reconciliation from the workspace', async ({
  page,
}) => {
  await workspace(page)
  const caseId = '11111111-4444-4444-8444-555555555555'
  const exception = {
    id: caseId,
    depositId: id,
    receiptId: null,
    reasons: ['amount-discrepancy'],
    evidenceVersion: 'version-1',
    resolvedAt: null,
    evidence: {
      deposit: { reference: ref, amountMinor: '12500', currency: 'CHF' },
      transactions: [
        {
          id: receiptId,
          revision: 1,
          amountMinor: '13000',
          currency: 'CHF',
          bookingStatus: 'booked',
          references: [ref],
          reviewReason: null,
        },
      ],
    },
  }
  const bankTransaction = {
    ...receipt,
    source: 'plaid-sandbox',
    bankStatus: 'booked',
    reliableIdentity: true,
    evidenceRevision: 1,
    receivingAccountId: otherId,
  }
  const filters: URLSearchParams[] = []
  await page.route(/\/api\/operations\/reconciliation\?/, (route) => {
    filters.push(new URL(route.request().url()).searchParams)
    return route.fulfill({
      json: {
        cases: [exception],
        deposits: [
          {
            id,
            version: 1,
            reference: ref,
            amountMinor: '12500',
            currency: 'CHF',
            receivingAccountId: otherId,
            status: 'review-required',
            state: 'created',
          },
        ],
        transactions: [bankTransaction],
        hasNext: false,
        next: { cases: false, deposits: true, transactions: false },
        stats: {
          statuses: [{ status: 'review-required', count: 1 }],
          exceptionReasons: [{ reason: 'amount-discrepancy', count: 1 }],
          unmatchedTransactions: 1,
          activity: [],
        },
      },
    })
  })
  await page.route('**/api/operations/reconciliation/' + caseId, (route) =>
    route.fulfill({
      json: {
        ...exception,
        investigations: [
          {
            id: otherId,
            status: 'complete',
            evidenceVersion: 'version-1',
            usedAgent: true,
            dueAt: recorded,
            createdAt: recorded,
            result: {
              assessment: 'contradictory-evidence',
              summary: 'The booked amount exceeds the expected amount.',
              recommendation: 'review-transaction',
              evidence: [{ record: receiptId, version: '1' }],
            },
            trace: [{ tool: 'search_bank_transactions', result: { count: 1 } }],
          },
        ],
      },
    }),
  )
  await page.route(/\/api\/operations\/receipts\?/, (route) =>
    route.fulfill({
      json: { items: [], hasNext: false, simulationEnabled: false },
    }),
  )
  const updated = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      request.url().endsWith('/operations/deposit-changes'),
  )
  await page.route('**/api/operations/deposit-changes', (route) =>
    route.fulfill({ json: {} }),
  )
  await page.goto('/reconciliation')
  const workspaceRegion = page.getByRole('region', {
    name: 'Reconciliation workspace',
  })
  await expect(
    workspaceRegion.getByText('Expected', { exact: true }),
  ).toBeVisible()
  await expect(
    workspaceRegion.getByText('Received', { exact: true }),
  ).toBeVisible()
  await expect(workspaceRegion.getByText(/CHF\s*5\.00 over/)).toBeVisible()
  await expect(
    workspaceRegion.getByRole('heading', { name: 'Unreconciled deposits' }),
  ).toBeHidden()
  await expect(workspaceRegion.getByLabel('From (UTC)')).toBeHidden()
  await workspaceRegion
    .getByRole('searchbox', { name: 'Search exceptions' })
    .fill('amount discrepancy')
  await workspaceRegion
    .getByRole('searchbox', { name: 'Search exceptions' })
    .press('Enter')
  await expect
    .poll(() => filters.at(-1)?.get('search'))
    .toBe('amount discrepancy')
  await page.getByRole('button', { name: 'View investigation' }).click()
  await expect(
    page.getByText('The booked amount exceeds', { exact: false }),
  ).toBeVisible()
  await page.getByText('Tool execution history and evidence').click()
  await expect(page.getByText('search bank transactions')).toBeVisible()
  await page.getByRole('button', { name: 'Activity', exact: true }).click()
  await expect(
    workspaceRegion.getByRole('heading', { name: 'Reconciliation activity' }),
  ).toBeVisible()
  await workspaceRegion.getByLabel('From (UTC)').fill('2026-11-25')
  await workspaceRegion.getByLabel('Through (UTC)').fill('2026-11-27')
  await workspaceRegion.getByRole('button', { name: 'Apply dates' }).click()
  await expect.poll(() => filters.at(-1)?.get('through')).toBe('2026-11-27')
  await page
    .getByRole('button', { name: 'Manual matching', exact: true })
    .click()
  await expect(workspaceRegion.getByLabel('From (UTC)')).toBeHidden()
  await workspaceRegion
    .getByRole('searchbox', { name: 'Search deposits' })
    .fill(ref)
  await workspaceRegion
    .getByRole('searchbox', { name: 'Search deposits' })
    .press('Enter')
  await expect.poll(() => filters.at(-1)?.get('depositSearch')).toBe(ref)
  await expect.poll(() => filters.at(-1)?.get('transactionSearch')).toBe('')
  await workspaceRegion.getByRole('button', { name: 'Next deposits' }).click()
  await expect.poll(() => filters.at(-1)?.get('depositPage')).toBe('2')
  await expect.poll(() => filters.at(-1)?.get('transactionPage')).toBe('1')
  await workspaceRegion
    .getByRole('button', { name: 'Previous deposits' })
    .click()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect
    .poll(() =>
      workspaceRegion.evaluate(
        (region) => region.scrollWidth <= region.clientWidth,
      ),
    )
    .toBe(true)
  await page.getByRole('button', { name: 'Select deposit ' + ref }).click()
  await page
    .getByRole('button', {
      name: 'Select bank transaction ' + receipt.externalId,
    })
    .click()
  await expect(page.getByLabel('Reconciliation reason')).toBeFocused()
  await page
    .getByLabel('Reconciliation reason')
    .fill('Merchant verified the incoming payment')
  await page.getByRole('button', { name: 'Verify reconciliation' }).click()
  const verification = page.getByRole('dialog', {
    name: 'Verify your identity',
  })
  await verification.getByRole('button', { name: 'Send email code' }).click()
  await verification.getByLabel('Email code').fill('123456')
  await verification
    .getByRole('button', { name: 'Verify and continue' })
    .click()
  expect((await updated).postDataJSON()).toMatchObject({
    grant: 'verified',
    change: {
      action: 'reconcile-transaction',
      depositId: id,
      receiptId,
      version: 1,
      evidenceRevision: 1,
      reason: 'Merchant verified the incoming payment',
    },
  })
})

test('protects administration screens from agents', async ({ page }) => {
  await workspace(page)
  await mockSession(page, demoSession)
  await page.goto('/team-access')
  await expect(page.getByText('Admin access required')).toBeVisible()
  await page.goto('/merchant-settings')
  await expect(
    page.getByRole('heading', { name: 'Admin access required' }),
  ).toBeVisible()
  await expect(page.getByRole('link', { name: 'Routing rules' })).toHaveCount(0)
})
