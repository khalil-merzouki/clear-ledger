import {
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Post,
  Req,
} from '@nestjs/common'
import { z } from 'zod'
import {
  requireSameOrigin,
  sessionToken,
  type IdentityRequest,
} from '../user-management/http-session'
import { IdentityService } from '../user-management/identity.service'
import { input, secretSchema } from '../user-management/schemas'
import { authConfiguration } from '../user-management/security'
import { BankConnections } from './connections'

const grantSchema = z.strictObject({ grant: secretSchema })
const beginSchema = grantSchema.extend({
  action: z.enum(['connect', 'reconnect']),
})
const attemptSchema = z.strictObject({ attemptId: z.uuid() })
const completeSchema = attemptSchema.extend({
  publicToken: z.string().min(1).max(2048).optional(),
})

@Controller('open-banking')
export class OpenBankingController {
  private readonly origin = authConfiguration().origin

  constructor(
    @Inject(BankConnections) private readonly connections: BankConnections,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: IdentityRequest) {
    return this.connections.list(
      await this.identity.session(sessionToken(request)),
    )
  }

  @Post(':accountId/link')
  @Header('Cache-Control', 'no-store')
  async begin(
    @Req() request: IdentityRequest,
    @Param('accountId') id: string,
    @Body() body: unknown,
  ) {
    const session = await this.mutate(request)
    const { action, grant } = input(beginSchema, body)
    return this.connections.begin(
      session,
      { action, accountId: input(z.uuid(), id) },
      grant,
    )
  }

  @Post(':accountId/complete')
  @Header('Cache-Control', 'no-store')
  async complete(
    @Req() request: IdentityRequest,
    @Param('accountId') id: string,
    @Body() body: unknown,
  ) {
    const session = await this.mutate(request)
    const { attemptId, publicToken } = input(completeSchema, body)
    return this.connections.complete(
      session,
      input(z.uuid(), id),
      attemptId,
      publicToken,
    )
  }

  @Post(':accountId/cancel')
  @Header('Cache-Control', 'no-store')
  async cancel(
    @Req() request: IdentityRequest,
    @Param('accountId') id: string,
    @Body() body: unknown,
  ) {
    const session = await this.mutate(request)
    const { attemptId } = input(attemptSchema, body)
    return this.connections.cancel(session, input(z.uuid(), id), attemptId)
  }

  @Post(':accountId/disconnect')
  @Header('Cache-Control', 'no-store')
  async disconnect(
    @Req() request: IdentityRequest,
    @Param('accountId') id: string,
    @Body() body: unknown,
  ) {
    const session = await this.mutate(request)
    const { grant } = input(grantSchema, body)
    return this.connections.disconnect(
      session,
      { action: 'disconnect', accountId: input(z.uuid(), id) },
      grant,
    )
  }

  private mutate(request: IdentityRequest) {
    requireSameOrigin(request, this.origin)
    return this.identity.session(sessionToken(request))
  }
}
