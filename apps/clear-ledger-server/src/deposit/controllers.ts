import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  Res,
  Sse,
  StreamableFile,
} from '@nestjs/common'
import { exhaustMap, map, takeWhile, timer } from 'rxjs'
import { z } from 'zod'
import { DATABASE, type IdentityDatabase } from '../user-management/database'
import {
  requireSameOrigin,
  sessionToken,
  type IdentityRequest,
} from '../user-management/http-session'
import { IdentityService } from '../user-management/identity.service'
import { idSchema, input, secretSchema } from '../user-management/schemas'
import { authConfiguration, policy } from '../user-management/security'
import { MerchantCredentials } from './credentials'
import { DepositService } from './deposit.service'
import { proofLimit } from './proof-storage'
import { ProofService } from './proofs'
import { ReconciliationService } from './reconciliation'
import {
  createDeposit,
  depositSensitive,
  idempotencyKey,
  isReconciliationChange,
  leaseRequest,
  listDeposits,
  receiptInput,
  reconciliationFilter,
  reviewDecision,
} from './schemas'

type MerchantRequest = IdentityRequest &
  AsyncIterable<Buffer> & {
    headers: IdentityRequest['headers'] & {
      authorization?: string
      'idempotency-key'?: string
      'content-type'?: string
      'content-length'?: string
      'content-encoding'?: string
    }
  }

const grantBody = z.strictObject({
  change: depositSensitive,
  grant: secretSchema,
  lease: secretSchema.optional(),
})
const decisionBody = z.strictObject({
  decision: reviewDecision,
  lease: secretSchema,
})
const pageSchema = z.strictObject({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
})

async function readUpload(request: MerchantRequest) {
  if (request.headers['content-encoding'])
    throw new BadRequestException('Use an uncompressed request body')
  if (Number(request.headers['content-length']) > proofLimit)
    throw new PayloadTooLargeException()
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of request) {
    length += chunk.length
    if (length > proofLimit) throw new PayloadTooLargeException()
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, length)
}

@Controller('merchant/v1')
export class MerchantDepositController {
  constructor(
    @Inject(MerchantCredentials) private readonly keys: MerchantCredentials,
    @Inject(DepositService) private readonly deposits: DepositService,
    @Inject(ProofService) private readonly proofs: ProofService,
    @Inject(ReconciliationService)
    private readonly reconciliation: ReconciliationService,
  ) {}

  @Post('deposits')
  @Header('Cache-Control', 'no-store')
  async create(
    @Req() request: MerchantRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: { status(code: number): unknown },
  ) {
    const principal = await this.keys.authorize(
      request.headers.authorization,
      'deposit:create',
      request.ip ?? 'local',
    )
    const result = await this.deposits.create(
      principal,
      input(idempotencyKey, request.headers['idempotency-key']),
      input(createDeposit, body),
    )
    response.status(result.replay ? 200 : 201)
    return result.deposit
  }

  @Get('deposits')
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: MerchantRequest, @Query() query: unknown) {
    const principal = await this.keys.authorize(
      request.headers.authorization,
      'deposit:read',
      request.ip ?? 'local',
    )
    return this.deposits.list(
      principal.merchant_id,
      input(listDeposits, query),
      false,
    )
  }

  @Get('deposits/:id')
  @Header('Cache-Control', 'no-store')
  async read(@Req() request: MerchantRequest, @Param('id') id: string) {
    const principal = await this.keys.authorize(
      request.headers.authorization,
      'deposit:read',
      request.ip ?? 'local',
    )
    return this.deposits.read(principal.merchant_id, input(idSchema, id))
  }

  @Post('deposits/:id/proofs')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async upload(@Req() request: MerchantRequest, @Param('id') id: string) {
    const principal = await this.keys.authorize(
      request.headers.authorization,
      'proof:upload',
      request.ip ?? 'local',
    )
    const declared = request.headers['content-type']
    if (
      !declared ||
      !['image/jpeg', 'image/png', 'application/pdf'].includes(declared)
    )
      throw new BadRequestException(
        'Send JPEG, PNG, or PDF bytes as the request body',
      )
    return this.proofs.upload(
      principal,
      input(idSchema, id),
      await readUpload(request),
      declared,
    )
  }

  @Get('deposits/:id/proofs/:proof')
  @Header('Cache-Control', 'no-store')
  async proof(
    @Req() request: MerchantRequest,
    @Param('id') id: string,
    @Param('proof') proof: string,
  ) {
    const principal = await this.keys.authorize(
      request.headers.authorization,
      'deposit:read',
      request.ip ?? 'local',
    )
    return this.proofs.lookup(
      principal.merchant_id,
      input(idSchema, id),
      input(idSchema, proof),
    )
  }

  @Post('simulation/receipts')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async simulate(@Req() request: MerchantRequest, @Body() body: unknown) {
    const key = await this.keys.authorize(
      request.headers.authorization,
      'simulation:receipt',
      request.ip ?? 'local',
    )
    return this.reconciliation.submit({ key }, input(receiptInput, body))
  }
}

@Controller('operations')
export class DepositOperationsController {
  private readonly origin = authConfiguration().origin

  constructor(
    @Inject(DATABASE) private readonly db: IdentityDatabase,
    @Inject(IdentityService) private readonly identity: IdentityService,
    @Inject(DepositService) private readonly deposits: DepositService,
    @Inject(MerchantCredentials) private readonly keys: MerchantCredentials,
    @Inject(ProofService) private readonly proofs: ProofService,
    @Inject(ReconciliationService)
    private readonly reconciliation: ReconciliationService,
  ) {}

  private session(
    request: IdentityRequest,
    mutation = false,
    touch = mutation,
  ) {
    if (mutation) requireSameOrigin(request, this.origin)
    return this.identity.session(sessionToken(request), touch)
  }

  @Sse('deposit-events')
  async events(@Req() request: IdentityRequest) {
    const actor = await this.session(request)
    let previous: string | undefined
    return timer(0, 5000).pipe(
      exhaustMap(async () => {
        const result = await this.db.query<{ current: string }>(
          `
          SELECT (SELECT COALESCE(max(id), 0)::text FROM deposit_events WHERE merchant_id = $1) AS current
          FROM user_sessions s JOIN merchant_users u ON u.id = s.user_id
          WHERE s.digest = $2 AND u.status = 'active' AND u.merchant_id = $1
            AND s.last_seen_at > now() - $3 * interval '1 minute'
            AND s.created_at > now() - $4 * interval '1 hour'
        `,
          [
            actor.merchant_id,
            actor.session_digest,
            policy.idleMinutes,
            policy.sessionHours,
          ],
        )
        return result.rows[0]?.current
      }),
      takeWhile((revision) => revision !== undefined, true),
      map((revision) => {
        if (revision === undefined) return { type: 'expired', data: {} }
        if (revision === previous) return { type: 'heartbeat', data: {} }
        previous = revision
        return { type: 'revision', data: { revision } }
      }),
    )
  }

  @Get('deposits')
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: IdentityRequest, @Query() query: unknown) {
    const actor = await this.session(request)
    return this.deposits.list(
      actor.merchant_id,
      input(listDeposits, query),
      true,
    )
  }

  @Get('deposits/:id')
  @Header('Cache-Control', 'no-store')
  async detail(@Req() request: IdentityRequest, @Param('id') id: string) {
    return this.deposits.detail(
      await this.session(request),
      input(idSchema, id),
    )
  }

  @Post('deposits/:id/lease')
  async lease(
    @Req() request: IdentityRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const lease = input(leaseRequest, body)
    return this.deposits.lease(
      await this.session(request, true, lease.action === 'take'),
      input(idSchema, id),
      lease,
    )
  }

  @Post('deposits/:id/decisions')
  async decision(
    @Req() request: IdentityRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const actor = await this.session(request, true)
    const { decision, lease } = input(decisionBody, body)
    return this.deposits.decide(actor, input(idSchema, id), decision, lease)
  }

  @Get('deposits/:id/proofs/:proof/download')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async download(
    @Req() request: IdentityRequest,
    @Param('id') id: string,
    @Param('proof') proof: string,
    @Query('demo') demo?: string,
  ) {
    const result = await this.proofs.download(
      await this.identity.session(sessionToken(request, demo === '1')),
      input(idSchema, id),
      input(idSchema, proof),
    )
    const extension = {
      'application/pdf': 'pdf',
      'image/jpeg': 'jpg',
      'image/png': 'png',
    }[result.type]
    return new StreamableFile(result.bytes, {
      type: result.type,
      disposition: `attachment; filename="payment-proof.${extension}"`,
    })
  }

  @Post('deposits/:id/proofs/:proof/retry')
  async retryProof(
    @Req() request: IdentityRequest,
    @Param('id') id: string,
    @Param('proof') proof: string,
  ) {
    return this.proofs.retry(
      await this.session(request, true),
      input(idSchema, id),
      input(idSchema, proof),
    )
  }

  @Get('reconciliation')
  @Header('Cache-Control', 'no-store')
  async reconciliationOverview(
    @Req() request: IdentityRequest,
    @Query() query: unknown,
  ) {
    return this.reconciliation.overview(
      await this.session(request),
      input(reconciliationFilter, query),
    )
  }

  @Get('reconciliation/:id')
  @Header('Cache-Control', 'no-store')
  async reconciliationDetails(
    @Req() request: IdentityRequest,
    @Param('id') id: string,
    @Query() query: unknown = {},
  ) {
    return this.reconciliation.exception(
      await this.session(request),
      input(idSchema, id),
      input(pageSchema, query).page,
    )
  }

  @Post('reconciliation/:id/investigations')
  @HttpCode(202)
  async investigate(@Req() request: IdentityRequest, @Param('id') id: string) {
    return this.reconciliation.investigate(
      await this.session(request, true),
      input(idSchema, id),
    )
  }

  @Get('receipts')
  @Header('Cache-Control', 'no-store')
  async receipts(@Req() request: IdentityRequest, @Query() query: unknown) {
    return this.reconciliation.list(
      await this.session(request),
      input(pageSchema, query).page,
    )
  }

  @Post('receipts')
  @HttpCode(202)
  async importReceipt(@Req() request: IdentityRequest, @Body() body: unknown) {
    return this.reconciliation.submit(
      { session: await this.session(request, true) },
      input(receiptInput, body),
    )
  }

  @Post('receipts/:id/retry')
  async retryReceipt(@Req() request: IdentityRequest, @Param('id') id: string) {
    return this.reconciliation.requeue(
      await this.session(request, true),
      input(idSchema, id),
    )
  }

  @Get('deposit-policy')
  @Header('Cache-Control', 'no-store')
  async settings(@Req() request: IdentityRequest) {
    return this.keys.settings(await this.session(request))
  }

  @Post('deposit-changes')
  @Header('Cache-Control', 'no-store')
  async change(@Req() request: IdentityRequest, @Body() body: unknown) {
    const actor = await this.session(request, true)
    const { change, grant, lease } = input(grantBody, body)
    if (change.action === 'dismiss-unmatched')
      return this.reconciliation.dismiss(actor, change, grant)
    if (isReconciliationChange(change))
      return this.reconciliation.applyOperatorChange(actor, change, grant)
    return 'depositId' in change
      ? this.deposits.sensitive(actor, change, grant, lease ?? '')
      : this.keys.change(actor, change, grant)
  }
}
