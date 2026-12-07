import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Post,
  Req,
  Res,
} from '@nestjs/common'
import { z } from 'zod'
import { DemoService } from './demo.service'
import {
  requireSameOrigin,
  sessionToken,
  type IdentityRequest,
} from '../user-management/http-session'
import { IdentityService } from '../user-management/identity.service'
import { input, roleSchema, secretSchema } from '../user-management/schemas'
import { publicSession } from '../user-management/identity-store'
import { authConfiguration } from '../user-management/security'

type CookieOptions = {
  httpOnly: boolean
  sameSite: 'strict'
  secure: boolean
  path: string
  maxAge?: number
}
type Response = {
  cookie(name: string, value: string, options: CookieOptions): unknown
  clearCookie(name: string, options: CookieOptions): unknown
}

const roleChange = z.strictObject({ role: roleSchema, grant: secretSchema })

@Controller('demo')
export class DemoController {
  private readonly config = authConfiguration()

  constructor(
    @Inject(DemoService) private readonly demo: DemoService,
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.secure,
      path: '/',
    }
  }

  @Post('session')
  @Header('Cache-Control', 'no-store')
  async start(
    @Req() request: IdentityRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    requireSameOrigin(request, this.config.origin)
    const workspace = await this.demo.start(
      sessionToken(request, true),
      request.ip ?? 'local',
    )
    response.cookie('clearledger_demo_session', workspace.token, {
      ...this.cookieOptions(),
    })
    return publicSession(workspace.session)
  }

  @Get('session')
  @Header('Cache-Control', 'no-store')
  async current(@Req() request: IdentityRequest) {
    const session = await this.identity.session(sessionToken(request, true))
    if (!session.is_demo) throw new ForbiddenException('Demo session required')
    return publicSession(session)
  }

  @Post('role')
  @Header('Cache-Control', 'no-store')
  async switchRole(@Req() request: IdentityRequest, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const session = await this.identity.session(sessionToken(request, true))
    const data = input(roleChange, body)
    return publicSession(
      await this.demo.switchRole(session, data.role, data.grant),
    )
  }

  @Post('restart')
  @Header('Cache-Control', 'no-store')
  async restart(@Req() request: IdentityRequest) {
    requireSameOrigin(request, this.config.origin)
    const session = await this.identity.session(sessionToken(request, true))
    return publicSession(await this.demo.restart(session))
  }

  @Post('exit')
  @Header('Cache-Control', 'no-store')
  async exit(
    @Req() request: IdentityRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    requireSameOrigin(request, this.config.origin)
    try {
      const session = await this.identity.session(sessionToken(request, true))
      await this.demo.end(session)
    } finally {
      response.clearCookie('clearledger_demo_session', this.cookieOptions())
    }
    return { exited: true }
  }
}
