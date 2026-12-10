import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  Inject,
  Injectable,
  NotFoundException,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { IncomingHttpHeaders } from 'node:http'
import { z } from 'zod'
import { MerchantCredentials } from '../deposit/credentials'
import { currency, positive } from '../deposit/schemas'
import {
  logEvent,
  principalLock,
  simulationEnabled,
  type Principal,
} from '../deposit/store'
import type { Currency } from '../merchant-configuration/schemas'
import {
  DATABASE,
  transaction,
  type IdentityDatabase,
  type IdentityQuery,
} from '../user-management/database'
import { input } from '../user-management/schemas'
import { queueRemoval } from './connections'
import {
  BANK_PROVIDER,
  BankProviderError,
  sandboxBankProvider,
  type BankItem,
  type BankProvider,
  type SandboxBankProvider,
  type SandboxCredit,
} from './provider'

const resetAttempt = 'attempt_id = NULL, attempt_expires_at = NULL'
const claimLost = () =>
  new ConflictException('The receiving account changed. Refresh and try again.')
const postFailed = () =>
  new ServiceUnavailableException(
    'Plaid did not confirm the transaction. Check ClearLedger before submitting it again.',
  )
const secretFormat = /^[A-Za-z0-9_-]{32,128}$/
const institutionFormat = /^ins_[A-Za-z0-9_]{1,60}$/
const firstPlatypusBank = 'ins_109508'
const hash = (value: string) => createHash('sha256').update(value).digest()
const bookingDate = z.iso.date().refine((value) => {
  const today = Date.parse(new Date().toISOString().slice(0, 10))
  const age = today - Date.parse(value)
  return age >= 0 && age <= 730 * 86_400_000
}, 'Use today or a date within the previous 730 days')
const creditInput = z.strictObject({
  amount: positive,
  currency,
  description: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\p{Cc}]+$/u),
  date: bookingDate,
})

type ReceivingAccount = {
  id: string
  label: string | null
  currency: Currency
  iban: string
  bic: string
}
type ConnectionStatus =
  'connected' | 'disconnected' | 'reconnect-required' | 'awaiting-consent'
type SandboxRequest = { headers: IncomingHttpHeaders; ip?: string }

async function receivingAccount(
  db: IdentityQuery,
  merchant: string,
  lock = false,
) {
  const result = await db.query<ReceivingAccount>(
    'SELECT id, label, currency, iban, bic FROM receiving_accounts WHERE merchant_id = $1 AND currency = $2 AND active' +
      (lock ? ' FOR SHARE' : ''),
    [merchant, 'EUR'],
  )
  return result.rows[0]
}

@Injectable()
export class SandboxDemo {
  constructor(
    @Inject(DATABASE) private readonly db: IdentityDatabase,
    @Inject(BANK_PROVIDER) private readonly bank: BankProvider | null,
  ) {}

  private provider() {
    const provider = sandboxBankProvider(this.bank)
    if (!provider)
      throw new ServiceUnavailableException(
        'Plaid Sandbox is not configured in ClearLedger.',
      )
    return provider
  }

  async list(merchant: string) {
    const provider = this.provider()
    const [available, items] = await Promise.all([
      this.db.query<ReceivingAccount & { status: ConnectionStatus }>(
        `SELECT a.id, a.label, a.iban, a.currency, a.bic,
          CASE WHEN c.attempt_expires_at > now() THEN 'awaiting-consent'
            ELSE coalesce(c.status, 'disconnected') END AS status
         FROM receiving_accounts a LEFT JOIN bank_connections c ON c.account_id = a.id
         WHERE a.merchant_id = $1 AND a.currency = 'EUR' AND a.active`,
        [merchant],
      ),
      this.db.query<{
        id: string
        accountId: string
        label: string | null
        currency: Currency
        lastFour: string
        status: ConnectionStatus
      }>(
        `SELECT s.id, s.account_id AS "accountId", a.label, s.currency, right(a.iban, 4) AS "lastFour",
            CASE WHEN c.item_id = s.item_id THEN c.status ELSE 'disconnected' END AS status
         FROM sandbox_demo_items s JOIN receiving_accounts a ON a.id = s.account_id
           JOIN bank_connections c ON c.account_id = s.account_id
         WHERE s.merchant_id = $1 ORDER BY s.created_at DESC, s.id`,
        [merchant],
      ),
    ])
    const account = available.rows[0]
    return {
      receivingAccount:
        account && provider.supports(account)
          ? {
              id: account.id,
              label: account.label,
              currency: account.currency,
              lastFour: account.iban.slice(-4),
              status: account.status,
            }
          : null,
      items: items.rows,
    }
  }

  async create(key: Principal, accountId: string, institution: string) {
    const provider = this.provider()
    const attempt = randomUUID()
    const account = await transaction(this.db, async (db) => {
      await principalLock(db, key, 'deposit:create')
      const current = await receivingAccount(db, key.merchant_id, true)
      if (!current || current.id !== accountId || !provider.supports(current))
        throw new UnprocessableEntityException(
          'Configure a current Spanish EUR receiving account in ClearLedger.',
        )
      await db.query(
        `INSERT INTO bank_connections (account_id, merchant_id, provider, currency)
         VALUES ($1, $2, $3, $4) ON CONFLICT (account_id) DO NOTHING`,
        [accountId, key.merchant_id, provider.name, current.currency],
      )
      const reserved = await db.query(
        `UPDATE bank_connections SET attempt_id = $4, attempt_session = NULL,
           attempt_expires_at = now() + interval '2 minutes', attempt_finishing = false, attempt_update = false
         WHERE account_id = $1 AND merchant_id = $2 AND provider = $3 AND status = 'disconnected'
           AND item_id IS NULL AND (attempt_expires_at IS NULL OR attempt_expires_at <= now())`,
        [accountId, key.merchant_id, provider.name, attempt],
      )
      if (!reserved.rowCount)
        throw new ConflictException(
          'This receiving account already has a connection or a connection attempt.',
        )
      return current
    })

    let item: BankItem | undefined
    try {
      item = await provider.createSandboxItem(institution, account)
      const matches = new Set(
        (await provider.accounts(item))
          .filter(
            (entry) =>
              entry.iban === account.iban &&
              entry.currency === account.currency,
          )
          .map((entry) => entry.id),
      )
      if (matches.size !== 1)
        throw new UnprocessableEntityException(
          'Plaid did not return exactly one account with the configured IBAN and currency.',
        )
      const [providerAccount] = matches
      return await this.attach(
        key,
        account,
        attempt,
        provider,
        item,
        providerAccount,
      )
    } catch (error) {
      await transaction(this.db, async (db) => {
        await db.query(
          `UPDATE bank_connections SET ${resetAttempt} WHERE account_id = $1 AND attempt_id = $2`,
          [accountId, attempt],
        )
        if (item) await queueRemoval(db, accountId, provider, item)
      })
      if (error instanceof BankProviderError)
        throw error.kind === 'permanent'
          ? new UnprocessableEntityException(
              'Plaid could not create the account. Check the configured Sandbox institution.',
            )
          : new ServiceUnavailableException(
              'Plaid Sandbox could not create or verify the account.',
            )
      throw error
    }
  }

  private async attach(
    key: Principal,
    account: ReceivingAccount,
    attempt: string,
    provider: SandboxBankProvider,
    item: BankItem,
    providerAccount: string,
  ) {
    return transaction(this.db, async (db) => {
      await principalLock(db, key, 'deposit:create')
      const current = await receivingAccount(db, key.merchant_id, true)
      if (current?.id !== account.id) throw claimLost()
      const attached = await db.query(
        `UPDATE bank_connections c SET status = 'connected', item_id = $4, access_token = $5,
          provider_account_id = $6, next_sync_at = now(), sync_run_id = NULL, sync_run_until = NULL,
          cursor = NULL, history_ready = false, initial_sync = true, failures = 0, last_sync_at = NULL,
          fresh_link_required = false, sandbox_sync_until = NULL, ${resetAttempt},
          history_from = coalesce((
            SELECT (min(d.created_at) AT TIME ZONE 'UTC')::date FROM deposits d
            WHERE d.merchant_id = c.merchant_id AND d.receiving_account_id = c.account_id
              AND d.state IN ('created', 'pre-confirmed', 'to-claim')
          ), (now() AT TIME ZONE 'UTC')::date)
         WHERE account_id = $1 AND merchant_id = $2 AND attempt_id = $3
           AND attempt_expires_at > now() AND status = 'disconnected' AND item_id IS NULL`,
        [
          account.id,
          key.merchant_id,
          attempt,
          item.id,
          provider.seal(item.token),
          providerAccount,
        ],
      )
      if (!attached.rowCount) throw claimLost()
      const saved = await db.query<{ id: string }>(
        `INSERT INTO sandbox_demo_items (merchant_id, currency, account_id, item_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [key.merchant_id, account.currency, account.id, item.id],
      )
      await logEvent(
        db,
        key.merchant_id,
        null,
        'api:' + key.id,
        'bank-connected',
        account.id,
      )
      return saved.rows[0]
    })
  }

  async post(key: Principal, id: string, credit: SandboxCredit) {
    const provider = this.provider()
    const target = await transaction(this.db, async (db) => {
      await principalLock(db, key, 'deposit:create')
      const selected = await db.query<{
        account_id: string
        item_id: string
        access_token: string | null
        provider_account_id: string | null
        connected: boolean
      }>(
        `SELECT s.account_id, s.item_id, c.access_token, c.provider_account_id,
            coalesce(c.item_id = s.item_id AND c.status = 'connected' AND c.provider = $3, false) AS connected
         FROM sandbox_demo_items s JOIN bank_connections c ON c.account_id = s.account_id
         WHERE s.merchant_id = $1 AND s.id = $2`,
        [key.merchant_id, id, provider.name],
      )
      const result = selected.rows[0]
      if (!result) throw new NotFoundException('Sandbox account unavailable')
      if (
        !result.connected ||
        !result.access_token ||
        !result.provider_account_id
      )
        throw new ConflictException(
          'This Sandbox account is no longer connected.',
        )
      return {
        accountId: result.account_id,
        item: {
          id: result.item_id,
          token: provider.unseal(result.access_token),
        },
        providerAccount: result.provider_account_id,
      }
    })
    let requestId: string
    try {
      requestId = await provider.postSandboxCredit(
        target.item,
        target.providerAccount,
        credit,
      )
    } catch (error) {
      if (!(error instanceof BankProviderError)) throw error
      if (error.kind === 'permanent')
        throw new UnprocessableEntityException(
          'Plaid rejected this transaction. Check the amount, currency, and booking date.',
        )
      if (error.kind === 'temporary') {
        await this.scheduleSync(
          target.accountId,
          key.merchant_id,
          target.item.id,
        )
        throw postFailed()
      }
      throw new ConflictException(
        'Plaid authorization is unavailable for this Sandbox account.',
      )
    }
    const syncRequested = await this.scheduleSync(
      target.accountId,
      key.merchant_id,
      target.item.id,
    )
    return { requestId, syncRequested }
  }

  private async scheduleSync(account: string, merchant: string, item: string) {
    const result = await this.db.query(
      `UPDATE bank_connections SET next_sync_at = now(), sandbox_sync_until = now() + interval '1 minute'
       WHERE account_id = $1 AND merchant_id = $2 AND item_id = $3 AND status = 'connected'`,
      [account, merchant, item],
    )
    return Boolean(result.rowCount)
  }
}

@Controller('merchant/v1/sandbox/plaid')
export class SandboxDemoController {
  constructor(
    @Inject(SandboxDemo) private readonly sandbox: SandboxDemo,
    @Inject(MerchantCredentials) private readonly keys: MerchantCredentials,
  ) {}

  private async authorize(request: SandboxRequest) {
    const secret = process.env.PLAID_DEMO_BRIDGE_SECRET ?? ''
    const institution =
      process.env.PLAID_DEMO_INSTITUTION_ID || firstPlatypusBank
    if (!simulationEnabled() || !secretFormat.test(secret))
      throw new NotFoundException()
    const presented = request.headers['x-clearledger-demo-secret']
    if (
      typeof presented !== 'string' ||
      !timingSafeEqual(hash(secret), hash(presented))
    )
      throw new UnauthorizedException('Sandbox demo credentials required')
    if (!institutionFormat.test(institution))
      throw new ServiceUnavailableException(
        'Configure a Sandbox institution in ClearLedger.',
      )
    const key = await this.keys.authorize(
      request.headers.authorization,
      'deposit:create',
      request.ip ?? 'local',
    )
    return { key, institution }
  }

  @Get('accounts')
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: SandboxRequest) {
    const { key } = await this.authorize(request)
    return this.sandbox.list(key.merchant_id)
  }

  @Post('accounts')
  @Header('Cache-Control', 'no-store')
  async create(@Req() request: SandboxRequest, @Body() body: unknown) {
    const { key, institution } = await this.authorize(request)
    const { accountId } = input(z.strictObject({ accountId: z.uuid() }), body)
    return this.sandbox.create(key, accountId, institution)
  }

  @Post('accounts/:id/transactions')
  @Header('Cache-Control', 'no-store')
  async post(
    @Req() request: SandboxRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const { key } = await this.authorize(request)
    return this.sandbox.post(key, input(z.uuid(), id), input(creditInput, body))
  }
}
