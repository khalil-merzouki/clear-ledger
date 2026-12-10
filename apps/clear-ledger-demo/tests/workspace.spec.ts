import { createServer, type Server } from 'node:http'
import { expect, test } from '@playwright/test'
import { today } from '../src/contracts'

const depositId = 'c0d26fd9-be48-4da7-a890-f153c198d841'
const accountId = 'c0d26fd9-be48-4da7-a890-f153c198d842'
const itemId = 'c0d26fd9-be48-4da7-a890-f153c198d843'
const reference = 'CLF10203040506070809101112'
const depositPath = '/api/merchant/v1/deposits'
const accountsPath = '/api/merchant/v1/sandbox/plaid/accounts'
type Call = {
  path: string
  method: string
  body: unknown
  secret?: string
  key?: string
  authorization?: string
}
let ledger: Server
let calls: Call[]
let connected: boolean
let confirmed: boolean

test.beforeAll(async () => {
  ledger = createServer(async (req, res) => {
    const data: Buffer[] = []
    for await (const chunk of req) data.push(Buffer.from(chunk))
    const path = req.url ?? ''
    const method = req.method ?? ''
    const call: Call = {
      path,
      method,
      body: data.length ? JSON.parse(Buffer.concat(data).toString()) : null,
      key: req.headers['idempotency-key']?.toString(),
      secret: req.headers['x-clearledger-demo-secret']?.toString(),
      authorization: req.headers.authorization,
    }
    calls.push(call)
    const account = {
      id: accountId,
      currency: 'EUR',
      lastFour: '0001',
      label: 'Madrid test',
      status: connected ? 'connected' : 'disconnected',
    }
    let response: unknown
    if (path === accountsPath && method === 'POST') {
      connected = true
      response = { id: itemId }
    } else if (path === accountsPath) {
      response = {
        receivingAccount: account,
        items: connected ? [{ ...account, accountId, id: itemId }] : [],
      }
    } else if (path === accountsPath + '/' + itemId + '/transactions') {
      response = { requestId: 'plaid-request', syncRequested: true }
      confirmed =
        (call.body as { description?: string }).description?.startsWith(
          reference,
        ) ?? false
    } else if (path === depositPath || path === depositPath + '/' + depositId) {
      response = {
        id: depositId,
        state: confirmed ? 'confirmed' : 'created',
        amount: '125.00',
        currency: 'EUR',
        instructions: {
          receivingAccountId: accountId,
          accountCurrency: 'EUR',
          iban: 'ES8999990000150000000001',
          bic: 'TESTESMM',
          label: 'Madrid test',
          reference,
        },
      }
    } else {
      res.statusCode = 404
      response = { message: 'Unexpected test request' }
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(response))
  })
  await new Promise<void>((resolve, reject) => {
    ledger.once('error', reject)
    ledger.listen(4191, '127.0.0.1', resolve)
  })
})

test.beforeEach(() => {
  calls = []
  connected = false
  confirmed = false
})

test.afterAll(async () => {
  await new Promise<void>((resolve) => ledger.close(() => resolve()))
})

test('creates a routed deposit, connects a Sandbox account, and posts an editable prefill', async ({
  page,
}) => {
  await page.goto('/')
  await expect(page.getByLabel('Merchant')).toHaveValue('northstar')
  await page.getByRole('button', { name: 'Create deposit' }).click()
  await expect(
    page.getByText('Enter a reference.', { exact: true }),
  ).toHaveCount(2)
  expect(calls.filter((call) => call.method === 'POST')).toHaveLength(0)
  await page.getByLabel('Deposit amount').fill('125.00')
  await page.getByLabel('Order reference').fill('order-123')
  await page.getByLabel('Customer reference').fill('customer-123')
  await page.getByRole('button', { name: 'Create deposit' }).click()
  await expect(page.getByText(reference, { exact: true })).toBeVisible()
  await expect(page.getByText('Madrid test · •••• 0001')).toBeVisible()
  await page.getByRole('button', { name: 'Create Sandbox account' }).click()
  await expect(
    page.getByText('Northstar Commerce · EUR · •••• 0001'),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Post booked credit' }).click()
  await expect(
    page.getByText('Enter a description or transfer reference.'),
  ).toBeVisible()
  await page
    .getByLabel('Transfer reference', { exact: true })
    .fill('customer-0001')
  await expect(
    page.getByText(
      'Enter the CL… transfer reference from the deposit instructions.',
    ),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Prefill transaction' }).click()
  await expect(page.getByLabel('Credit amount')).toHaveValue('125.00')
  await expect(
    page.getByLabel('Transfer reference', { exact: true }),
  ).toHaveValue(reference)
  await expect(page.getByLabel('Booking date')).toHaveValue(today())
  await page.getByLabel('Description').fill('customer-0001')
  await page.getByRole('button', { name: 'Post booked credit' }).click()
  await expect(page.getByText('Credit posted.', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: 'Refresh status' }).click()
  await expect(page.getByText('Confirmed', { exact: true })).toBeVisible()

  const writes = calls.filter((entry) => entry.method === 'POST')
  expect(writes).toMatchObject([
    {
      path: depositPath,
      key: expect.any(String),
      secret: undefined,
      authorization: 'Bearer cl_' + 'k'.repeat(43),
    },
    { path: accountsPath, body: { accountId }, secret: 's'.repeat(32) },
    {
      path: accountsPath + '/' + itemId + '/transactions',
      body: {
        amount: '125.00',
        currency: 'EUR',
        description: reference + ' customer-0001',
        date: today(),
      },
      secret: 's'.repeat(32),
    },
  ])
  await page.reload()
  await expect(
    page.getByText('Northstar Commerce · EUR · •••• 0001'),
  ).toBeVisible()
})

test('rejects invalid or cross-origin form data before forwarding it', async ({
  request,
  baseURL,
}) => {
  const profile = await request.get('/api/profiles')
  expect(await profile.json()).toEqual([
    { id: 'northstar', name: 'Northstar Commerce' },
  ])
  const route = '/api/profiles/northstar/accounts/' + itemId + '/transactions'
  const crossOrigin = await request.post(route, {
    headers: { Origin: 'https://other.example' },
    data: {},
  })
  expect(crossOrigin.status()).toBe(403)
  const invalid = await request.post(route, {
    headers: { Origin: baseURL ?? '' },
    data: {
      amount: '0.00',
      currency: 'EUR',
      description: 'credit',
      date: today(),
    },
  })
  expect(invalid.status()).toBe(400)
  expect(calls).toHaveLength(0)
})
