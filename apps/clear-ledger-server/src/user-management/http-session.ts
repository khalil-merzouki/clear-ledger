import { ForbiddenException } from '@nestjs/common'
import { sessionCookie } from './security'

export type IdentityRequest = {
  headers: {
    origin?: string
    cookie?: string
    'x-clearledger-demo-session'?: string
  }
  ip?: string
}

export const demoSessionCookie = 'clearledger_demo_session'

export function sessionToken(request: IdentityRequest, demo = false) {
  const name =
    demo || request.headers['x-clearledger-demo-session'] === 'true'
      ? demoSessionCookie
      : sessionCookie
  return readCookie(request, name)
}

export function readCookie(request: IdentityRequest, name: string) {
  return request.headers.cookie
    ?.split(';')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${name}=`))
    ?.slice(name.length + 1)
}

export function requireSameOrigin(request: IdentityRequest, origin: string) {
  if (request.headers.origin !== origin)
    throw new ForbiddenException('Untrusted request origin')
}
