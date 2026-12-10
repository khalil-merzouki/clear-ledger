import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { currencies } from '../merchant-configuration/schemas'
import {
  BankProviderError,
  type ImportedBankTransaction,
  type BankItem,
  type BankProvider,
  type SandboxBankProvider,
  type SandboxCredit,
} from './provider'

const text = z.string().min(1)
const optionalText = z.string().nullish()
const authResponse = z.object({
  accounts: z.array(
    z.object({
      account_id: text,
      balances: z.object({ iso_currency_code: z.string().nullable() }),
    }),
  ),
  numbers: z.object({
    international: z.array(z.object({ account_id: text, iban: optionalText })),
  }),
})
const transaction = z.object({
  account_id: text,
  transaction_id: optionalText,
  amount: z.number(),
  pending: z.boolean(),
  pending_transaction_id: optionalText,
  datetime: z.iso.datetime({ offset: true }).nullish(),
  authorized_datetime: z.iso.datetime({ offset: true }).nullish(),
  date: z.iso.date(),
  iso_currency_code: optionalText,
  original_description: optionalText,
  name: optionalText,
  payment_meta: z
    .object({ reference_number: optionalText, reason: optionalText })
    .nullish(),
})
const pageResponse = z.object({
  added: z.array(transaction),
  modified: z.array(transaction),
  removed: z.array(z.object({ account_id: text, transaction_id: text })),
  next_cursor: z.string(),
  has_more: z.boolean(),
  transactions_update_status: z.string().optional(),
})

const reconnectCodes = new Set([
  'ITEM_LOGIN_REQUIRED',
  'ACCESS_NOT_GRANTED',
  'USER_SETUP_REQUIRED',
  'USER_PERMISSION_REVOKED',
  'NO_ACCOUNTS',
  'INVALID_ACCOUNT_ID',
  'ITEM_NOT_SUPPORTED',
])
const missingCodes = new Set(['ITEM_NOT_FOUND', 'INVALID_ACCESS_TOKEN'])
const temporaryCodes = new Set([
  'PRODUCT_NOT_READY',
  'INSTITUTION_DOWN',
  'INSTITUTION_NOT_RESPONDING',
  'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION',
])

function providerError(response: Response, body: unknown) {
  const parsed = z.object({ error_code: text }).safeParse(body)
  const code = parsed.success ? parsed.data.error_code : ''
  if (missingCodes.has(code)) return new BankProviderError('missing')
  if (reconnectCodes.has(code)) return new BankProviderError('reauthorize')
  const retry = response.headers.get('retry-after')
  const delay =
    Number(retry) || (retry ? (Date.parse(retry) - Date.now()) / 1000 : 0)
  if (
    response.status === 429 ||
    response.status >= 500 ||
    temporaryCodes.has(code)
  )
    return new BankProviderError(
      'temporary',
      Math.max(0, Math.ceil(delay) || 0),
    )
  return new BankProviderError('permanent')
}

function normalizeTransaction(
  row: z.infer<typeof transaction>,
): ImportedBankTransaction | undefined {
  if (row.amount >= 0) return
  const currency = z.enum(currencies).safeParse(row.iso_currency_code)
  const amount = Math.round(-row.amount * 100)
  if (
    !currency.success ||
    amount < 1 ||
    amount > 999999999999 ||
    Math.abs(row.amount + amount / 100) > 0.0000001
  )
    return
  const sources = [
    row.payment_meta?.reference_number,
    row.payment_meta?.reason,
    row.original_description || row.name,
  ]
  const references = [
    ...new Set(
      sources.flatMap(
        (source) =>
          source
            ?.toUpperCase()
            .match(/(?<![A-Z0-9])CL[A-Z0-9]{23,25}(?![A-Z0-9])/g) ?? [],
      ),
    ),
  ]
  return {
    id: row.transaction_id?.trim() || null,
    references,
    reportedReference: row.payment_meta?.reference_number?.trim().slice(0, 120),
    amountMinor: amount,
    currency: currency.data,
    date: row.date,
    timestamp: row.datetime ?? null,
    authorizedAt: row.authorized_datetime ?? null,
    pending: row.pending,
    direction: 'credit',
    pendingId: row.pending_transaction_id ?? undefined,
  }
}

export class PlaidSandbox implements SandboxBankProvider {
  readonly name = 'plaid'

  constructor(
    private readonly clientId: string,
    private readonly secret: string,
    private readonly redirectUri: string,
    private readonly key: Buffer,
    private readonly request: typeof fetch = fetch,
  ) {}

  supports(account: { iban: string; currency: string }) {
    return account.currency === 'EUR' && account.iban.startsWith('ES')
  }

  private async post<T>(path: string, payload: object, schema: z.ZodType<T>) {
    let response: Response
    let body: unknown
    try {
      response = await this.request('https://sandbox.plaid.com' + path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'PLAID-CLIENT-ID': this.clientId,
          'PLAID-SECRET': this.secret,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(12000),
      })
      body = await response.json().catch(() => null)
    } catch {
      throw new BankProviderError('temporary')
    }
    if (!response.ok) throw providerError(response, body)
    const parsed = schema.safeParse(body)
    if (!parsed.success) throw new BankProviderError('temporary')
    return parsed.data
  }

  async link(user: string, days: number, item?: BankItem) {
    const response = await this.post(
      '/link/token/create',
      {
        client_name: 'ClearLedger',
        country_codes: ['ES'],
        language: 'en',
        redirect_uri: this.redirectUri,
        user: { client_user_id: user },
        ...(item
          ? { access_token: item.token }
          : {
              products: ['auth', 'transactions'],
              transactions: { days_requested: days },
            }),
      },
      z.object({ link_token: text }),
    )
    return response.link_token
  }

  async exchange(publicToken: string) {
    const result = await this.post(
      '/item/public_token/exchange',
      { public_token: publicToken },
      z.object({ item_id: text, access_token: text }),
    )
    return { id: result.item_id, token: result.access_token }
  }

  async createSandboxItem(
    institution: string,
    account: {
      iban: string
      bic: string
      currency: (typeof currencies)[number]
    },
  ) {
    const result = await this.post(
      '/sandbox/public_token/create',
      {
        institution_id: institution,
        initial_products: ['auth', 'transactions'],
        options: {
          override_username: 'user_custom',
          override_password: JSON.stringify({
            override_accounts: [
              {
                type: 'depository',
                subtype: 'checking',
                currency: account.currency,
                numbers: {
                  international_iban: account.iban,
                  international_bic: account.bic,
                },
                transactions: [],
              },
            ],
          }),
        },
      },
      z.object({ public_token: text }),
    )
    return this.exchange(result.public_token)
  }

  async postSandboxCredit(
    item: BankItem,
    accountId: string,
    credit: SandboxCredit,
  ) {
    const result = await this.post(
      '/sandbox/transactions/create',
      {
        access_token: item.token,
        transactions: [
          {
            account_id: accountId,
            amount: -credit.amount / 100,
            iso_currency_code: credit.currency,
            description: credit.description,
            date_transacted: credit.date,
            date_posted: credit.date,
          },
        ],
      },
      z.object({ request_id: text }),
    )
    return result.request_id
  }

  async accounts(item: BankItem) {
    const auth = await this.post(
      '/auth/get',
      { access_token: item.token },
      authResponse,
    )
    return auth.numbers.international.flatMap((number) => {
      const account = auth.accounts.find(
        (entry) => entry.account_id === number.account_id,
      )
      return account && number.iban
        ? [
            {
              id: account.account_id,
              iban: number.iban.replace(/\s/g, '').toUpperCase(),
              currency: account.balances.iso_currency_code,
            },
          ]
        : []
    })
  }

  async check(item: BankItem) {
    const result = await this.post(
      '/item/get',
      { access_token: item.token },
      z.object({
        item: z.object({
          error: z.object({ error_code: text }).nullish(),
          consent_expiration_time: z.iso.datetime({ offset: true }).nullish(),
        }),
      }),
    )
    const code = result.item.error?.error_code ?? ''
    if (missingCodes.has(code)) throw new BankProviderError('missing')
    if (
      reconnectCodes.has(code) ||
      (result.item.consent_expiration_time &&
        Date.parse(result.item.consent_expiration_time) <= Date.now())
    )
      throw new BankProviderError('reauthorize')
    if (code) throw new BankProviderError('temporary')
  }

  async page(item: BankItem, account: string, cursor: string | null) {
    const response = await this.post(
      '/transactions/sync',
      {
        access_token: item.token,
        cursor: cursor ?? undefined,
        count: 100,
        options: { account_id: account, include_original_description: true },
      },
      pageResponse,
    )
    const transactions: ImportedBankTransaction[] = []
    const invalidated: string[] = []
    const removed = response.removed
      .filter((row) => row.account_id === account)
      .map((row) => row.transaction_id)
    for (const row of [...response.added, ...response.modified]) {
      if (row.account_id !== account) continue
      const transaction = normalizeTransaction(row)
      if (transaction) transactions.push(transaction)
      else if (row.transaction_id) invalidated.push(row.transaction_id)
    }
    return {
      transactions,
      removed,
      invalidated,
      cursor: response.next_cursor,
      more: response.has_more,
      historyReady:
        response.transactions_update_status === 'HISTORICAL_UPDATE_COMPLETE',
    }
  }

  async remove(item: BankItem) {
    await this.post(
      '/item/remove',
      { access_token: item.token },
      z.object({ request_id: text }),
    )
  }

  seal(token: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, nonce)
    const ciphertext = Buffer.concat([
      cipher.update(token, 'utf8'),
      cipher.final(),
    ])
    return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString(
      'base64url',
    )
  }

  unseal(value: string) {
    const bytes = Buffer.from(value, 'base64url')
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      bytes.subarray(0, 12),
    )
    decipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]).toString('utf8')
  }
}

export function createBankProvider(): BankProvider | null {
  const {
    PLAID_CLIENT_ID,
    PLAID_SANDBOX_SECRET,
    PLAID_REDIRECT_URI,
    OPEN_BANKING_ENCRYPTION_KEY,
  } = process.env
  if (!PLAID_CLIENT_ID && !PLAID_SANDBOX_SECRET) return null
  const key = Buffer.from(OPEN_BANKING_ENCRYPTION_KEY ?? '', 'base64')
  const origin = new URL(process.env.APP_ORIGIN ?? 'http://localhost:8080')
  const redirect = new URL(PLAID_REDIRECT_URI || '/merchant-settings', origin)
  if (
    !PLAID_CLIENT_ID ||
    !PLAID_SANDBOX_SECRET ||
    key.length !== 32 ||
    redirect.origin !== origin.origin ||
    redirect.pathname !== '/merchant-settings' ||
    redirect.username ||
    redirect.password ||
    redirect.search ||
    redirect.hash
  )
    throw new Error('Invalid Plaid Sandbox configuration')
  return new PlaidSandbox(
    PLAID_CLIENT_ID,
    PLAID_SANDBOX_SECRET,
    redirect.href,
    key,
  )
}
