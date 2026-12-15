import { Controller, Get, Header, Inject, Req } from '@nestjs/common'
import { z } from 'zod'
import { DATABASE, type IdentityDatabase } from '../user-management/database'
import {
  sessionToken,
  type IdentityRequest,
} from '../user-management/http-session'
import { IdentityService } from '../user-management/identity.service'
import { aiWorkspaceUsage } from './ledger'

const supportAddress = z.email().max(254)

@Controller('operations/ai-usage')
export class AiGovernanceController {
  constructor(
    @Inject(DATABASE) private readonly db: IdentityDatabase,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async status(@Req() request: IdentityRequest) {
    const session = await this.identity.session(sessionToken(request), false)
    const usage = await aiWorkspaceUsage(
      this.db,
      session.merchant_id,
      session.role === 'admin' && !session.is_demo,
      session.is_demo,
    )
    return {
      ...usage,
      supportEmail:
        supportAddress.safeParse(process.env.AI_SUPPORT_EMAIL?.trim()).data ??
        null,
    }
  }
}
