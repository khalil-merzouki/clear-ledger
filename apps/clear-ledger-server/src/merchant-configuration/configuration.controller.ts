import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Inject,
  Param,
  Patch,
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
import { ConfigurationService } from './configuration.service'
import { configurationChangeSchema, type ConfigurationChange } from './schemas'

const mutationSchema = z.strictObject({
  change: configurationChangeSchema,
  grant: secretSchema,
})

@Controller('merchant-configuration')
export class ConfigurationController {
  private readonly origin = authConfiguration().origin

  constructor(
    @Inject(ConfigurationService)
    private readonly configuration: ConfigurationService,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  @Header('Cache-Control', 'no-store')
  @Get()
  async list(@Req() request: IdentityRequest) {
    return this.configuration.list(
      await this.identity.session(sessionToken(request)),
    )
  }

  @Header('Cache-Control', 'no-store')
  @Post('currencies/:currency/accounts')
  addAccount(
    @Req() request: IdentityRequest,
    @Param('currency') currency: string,
    @Body() body: unknown,
  ) {
    return this.mutate(request, currency, body, ['add-account'])
  }

  @Header('Cache-Control', 'no-store')
  @Patch('currencies/:currency/accounts/:id')
  updateAccount(
    @Req() request: IdentityRequest,
    @Param('currency') currency: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.mutate(
      request,
      currency,
      body,
      [
        'relabel-account',
        'replace-account',
        'retire-account',
        'select-account',
      ],
      id,
    )
  }

  private async mutate(
    request: IdentityRequest,
    currency: string,
    body: unknown,
    kinds: ConfigurationChange['kind'][],
    id?: string,
  ) {
    requireSameOrigin(request, this.origin)
    const session = await this.identity.session(sessionToken(request))
    const { change, grant } = input(mutationSchema, body)
    const target = 'accountId' in change ? change.accountId : undefined
    if (
      change.currency !== currency ||
      !kinds.includes(change.kind) ||
      (id !== undefined && target !== id)
    )
      throw new BadRequestException('The change must match the URL')
    return this.configuration.change(session, change, grant)
  }
}
