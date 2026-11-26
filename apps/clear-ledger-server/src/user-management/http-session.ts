import { ForbiddenException } from '@nestjs/common'
import { sessionCookie } from './security'

export type IdentityRequest = {
  headers: { origin?: string; cookie?: string }
  ip?: string
}

export function sessionToken(request: IdentityRequest) {
  return request.headers.cookie
    ?.split(';')
    .map((entry) => entry.trim())
    .find((entry) => entry.startsWith(`${sessionCookie}=`))
    ?.slice(sessionCookie.length + 1)
}

export function requireSameOrigin(request: IdentityRequest, origin: string) {
  if (request.headers.origin !== origin)
    throw new ForbiddenException('Untrusted request origin')
}
