import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common'
import { z } from 'zod'
import {
  readCookie,
  requireSameOrigin,
  sessionToken,
  type IdentityRequest as Request,
} from './http-session'
import { IdentityService } from './identity.service'
import { publicSession } from './identity-store'
import { merchantSetupSchema } from './onboarding.schemas'
import { authConfiguration, policy, sessionCookie } from './security'
import {
  assertion,
  attestation,
  codeSchema,
  credentialId,
  emailSchema,
  idSchema,
  input,
  labelSchema,
  operationSchema,
  passwordSchema,
  roleSchema,
  secretSchema,
} from './schemas'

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
const idBody = z.object({ id: idSchema })
const codeBody = idBody.extend({ code: codeSchema })
const assertionBody = idBody.extend({ credential: assertion })
const passwordBody = z.object({ token: secretSchema, password: passwordSchema })
const emailBody = z.object({ email: emailSchema })
const signupBrowserCookie = 'clearledger_signup_browser'
const signupSetupCookie = 'clearledger_signup_setup'
const hours = (value: number) => value * 60 * 60 * 1000
const grantBody = z.object({ grant: secretSchema })

@Controller()
export class IdentityController {
  private readonly config = authConfiguration()

  constructor(
    @Inject(IdentityService) private readonly identity: IdentityService,
  ) {}

  private session(request: Request) {
    return this.identity.session(sessionToken(request))
  }

  private cookieOptions(): CookieOptions {
    return {
      httpOnly: true,
      sameSite: 'strict',
      secure: this.config.secure,
      path: '/',
    }
  }

  private setSession(response: Response, value: string) {
    response.cookie(sessionCookie, value, {
      ...this.cookieOptions(),
      maxAge: policy.sessionHours * 60 * 60 * 1000,
    })
    return { authenticated: true }
  }

  private signupCookie(request: Request, name: string) {
    return secretSchema.safeParse(readCookie(request, name)).data
  }

  private setSignupCookie(
    response: Response,
    name: string,
    value: string,
    maxAge: number,
  ) {
    response.cookie(name, value, { ...this.cookieOptions(), maxAge })
  }

  @Post('auth/signup')
  async signup(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(emailBody.extend({ password: passwordSchema }), body)
    const browser = await this.identity.onboarding.signUp(
      data.email,
      data.password,
      request.ip ?? 'local',
      this.signupCookie(request, signupBrowserCookie),
    )
    this.setSignupCookie(response, signupBrowserCookie, browser, hours(7 * 24))
    return { accepted: true }
  }

  @Post('auth/signup/resend')
  async resendSignup(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    await this.identity.onboarding.resend(
      input(emailBody, body).email,
      request.ip ?? 'local',
    )
    return { accepted: true }
  }

  @Post('auth/signup/confirm')
  async confirmSignup(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      z.object({
        token: secretSchema,
        password: z.string().min(1).max(128).optional(),
      }),
      body,
    )
    const result = await this.identity.onboarding.confirm(
      data.token,
      request.ip ?? 'local',
      this.signupCookie(request, signupBrowserCookie),
      data.password,
    )
    if (!result.passwordRequired) {
      this.setSignupCookie(response, signupSetupCookie, result.setup, hours(24))
      response.clearCookie(signupBrowserCookie, this.cookieOptions())
    }
    return { passwordRequired: result.passwordRequired }
  }

  @Post('auth/signup/recover')
  async recoverSignup(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(passwordBody, body)
    const browser = await this.identity.onboarding.recover(
      data.token,
      data.password,
      request.ip ?? 'local',
    )
    this.setSignupCookie(response, signupBrowserCookie, browser, hours(7 * 24))
    response.clearCookie(signupSetupCookie, this.cookieOptions())
    return { reset: true }
  }

  @Header('Cache-Control', 'no-store')
  @Get('auth/signup/setup')
  signupSetup(@Req() request: Request) {
    return this.identity.onboarding.checkSetup(
      this.signupCookie(request, signupSetupCookie),
    )
  }

  @Post('auth/signup/setup')
  async createMerchant(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const session = await this.identity.onboarding.complete(
      this.signupCookie(request, signupSetupCookie),
      input(merchantSetupSchema, body),
    )
    response.clearCookie(signupSetupCookie, this.cookieOptions())
    return this.setSession(response, session)
  }

  @Header('Cache-Control', 'no-store')
  @Get('auth/session')
  async current(@Req() request: Request) {
    return publicSession(await this.session(request))
  }

  @Post('auth/logout')
  async logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    requireSameOrigin(request, this.config.origin)
    await this.identity.signOut(sessionToken(request))
    response.clearCookie(sessionCookie, this.cookieOptions())
    return { authenticated: false }
  }

  @Post('auth/activate')
  async activate(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(passwordBody, body)
    await this.identity.consumeLink('activation', data.token, data.password)
    return { activated: true }
  }

  @Post('auth/password/start')
  startPassword(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      emailBody.extend({ password: z.string().min(1).max(128) }),
      body,
    )
    return this.identity.startPassword(
      data.email,
      data.password,
      request.ip ?? 'local',
    )
  }

  @Post('auth/password/resend')
  resendLogin(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    return this.identity.resendCode(
      input(idBody, body).id,
      'login',
      request.ip ?? 'local',
    )
  }

  @Post('auth/password/verify')
  async verifyLogin(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(codeBody, body)
    if (await this.identity.onboarding.isResumeChallenge(data.id)) {
      const setup = await this.identity.onboarding.verifyResume(
        data.id,
        data.code,
      )
      this.setSignupCookie(response, signupSetupCookie, setup, hours(24))
      return { authenticated: false, setupRequired: true }
    }
    return this.setSession(
      response,
      await this.identity.verifyCode(data.id, data.code, 'login'),
    )
  }

  @Post('auth/reset/request')
  async requestReset(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    await this.identity.requestReset(
      input(emailBody, body).email,
      request.ip ?? 'local',
    )
    return { accepted: true }
  }

  @Post('auth/reset/complete')
  async reset(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(passwordBody, body)
    await this.identity.consumeLink('reset', data.token, data.password)
    response.clearCookie(sessionCookie, this.cookieOptions())
    return { reset: true }
  }

  @Post('auth/passkey/options')
  startPasskey(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    return this.identity.startPasskeyLogin(
      input(emailBody, body).email,
      request.ip ?? 'local',
    )
  }

  @Post('auth/passkey/verify')
  async verifyPasskey(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(assertionBody, body)
    return this.setSession(
      response,
      await this.identity.verifyPasskey(data.id, data.credential),
    )
  }

  @Post('auth/step-up/start')
  async step(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      z.object({
        operation: operationSchema,
        method: z.enum(['email', 'passkey']),
      }),
      body,
    )
    return this.identity.startStep(
      await this.session(request),
      data.operation,
      data.method,
    )
  }

  @Post('auth/step-up/cancel')
  async cancelStep(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      z.object({ id: idSchema.optional(), grant: secretSchema.optional() }),
      body,
    )
    await this.identity.cancelStep(
      await this.session(request),
      data.id,
      data.grant,
    )
    return { cancelled: true }
  }

  @Post('auth/step-up/resend')
  async resendStep(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    return this.identity.resendCode(
      input(idBody, body).id,
      'step',
      request.ip ?? 'local',
      await this.session(request),
    )
  }

  @Post('auth/step-up/email')
  async verifyStepEmail(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(codeBody, body)
    return {
      grant: await this.identity.verifyCode(
        data.id,
        data.code,
        'step',
        await this.session(request),
      ),
    }
  }

  @Post('auth/step-up/passkey')
  async verifyStepPasskey(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(assertionBody, body)
    return {
      grant: await this.identity.verifyPasskey(
        data.id,
        data.credential,
        await this.session(request),
      ),
    }
  }

  @Post('account/password')
  async changePassword(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(grantBody.extend({ password: passwordSchema }), body)
    return this.setSession(
      response,
      await this.identity.changePassword(
        await this.session(request),
        data.password,
        data.grant,
      ),
    )
  }

  @Header('Cache-Control', 'no-store')
  @Get('account/passkeys')
  async listPasskeys(@Req() request: Request) {
    return this.identity.listPasskeys(await this.session(request))
  }

  @Post('account/passkeys/options')
  async registerOptions(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(grantBody.extend({ label: labelSchema }), body)
    return this.identity.registrationOptions(
      await this.session(request),
      data.label,
      data.grant,
    )
  }

  @Post('account/passkeys')
  async register(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      grantBody.extend({
        id: idSchema,
        label: labelSchema,
        credential: attestation,
      }),
      body,
    )
    return this.identity.registerPasskey(
      await this.session(request),
      data.id,
      data.credential,
      data.label,
      data.grant,
    )
  }

  @Delete('account/passkeys/:id')
  async removePasskey(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    await this.identity.removePasskey(
      await this.session(request),
      input(credentialId, id),
      input(grantBody, body).grant,
    )
    return { removed: true }
  }

  @Header('Cache-Control', 'no-store')
  @Get('users')
  async users(@Req() request: Request) {
    return this.identity.listUsers(await this.session(request))
  }

  @Post('users/invitations')
  async invite(@Req() request: Request, @Body() body: unknown) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      emailBody.extend({ role: roleSchema, grant: secretSchema.optional() }),
      body,
    )
    return this.identity.invite(
      await this.session(request),
      data.email,
      data.role,
      data.grant,
    )
  }

  @Post('users/:id/invitation')
  async resendInvitation(@Req() request: Request, @Param('id') id: string) {
    requireSameOrigin(request, this.config.origin)
    return this.identity.sendUserLink(
      await this.session(request),
      input(idSchema, id),
      'activation',
    )
  }

  @Post('users/:id/reset')
  async adminReset(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    return this.identity.sendUserLink(
      await this.session(request),
      input(idSchema, id),
      'reset',
      input(grantBody, body).grant,
    )
  }

  @Patch('users/:id/role')
  async role(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(grantBody.extend({ role: roleSchema }), body)
    return this.identity.changeRole(
      await this.session(request),
      input(idSchema, id),
      data.role,
      data.grant,
    )
  }

  @Patch('users/:id/status')
  async status(
    @Req() request: Request,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    requireSameOrigin(request, this.config.origin)
    const data = input(
      grantBody.extend({ status: z.enum(['active', 'disabled']) }),
      body,
    )
    return this.identity.changeStatus(
      await this.session(request),
      input(idSchema, id),
      data.status,
      data.grant,
    )
  }
}
