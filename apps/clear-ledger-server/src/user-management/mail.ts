import nodemailer from 'nodemailer'
import { authConfiguration } from './security'

export class IdentityMail {
  private readonly config = authConfiguration()
  private readonly smtp = new URL(this.config.smtpUrl)
  private readonly transport = nodemailer.createTransport({
    host: this.smtp.hostname,
    port: Number(
      this.smtp.port || (this.smtp.protocol === 'smtps:' ? '465' : '587'),
    ),
    secure: this.smtp.protocol === 'smtps:',
    requireTLS: this.config.secure && this.smtp.protocol !== 'smtps:',
    auth: this.smtp.username
      ? {
          user: decodeURIComponent(this.smtp.username),
          pass: decodeURIComponent(this.smtp.password),
        }
      : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  })

  async link(kind: 'activation' | 'reset', email: string, linkToken: string) {
    const url = new URL(
      kind === 'activation' ? '/activate' : '/reset-password',
      this.config.origin,
    )
    url.hash = new URLSearchParams({ token: linkToken }).toString()
    return this.send(
      email,
      kind === 'activation'
        ? 'Activate your ClearLedger account'
        : 'Reset your ClearLedger password',
      `Open this single-use link within one hour:\n\n${url.href}`,
    )
  }

  async code(kind: 'login' | 'step', email: string, code: string) {
    return this.send(
      email,
      kind === 'login'
        ? 'ClearLedger sign-in code'
        : 'ClearLedger verification code',
      `Your code is ${code}. It expires in 10 minutes.`,
    )
  }

  private async send(to: string, subject: string, text: string) {
    try {
      await this.transport.sendMail({
        from: this.config.mailFrom,
        to,
        subject,
        text,
      })
      return 'sent' as const
    } catch {
      console.error('User management email delivery failed')
      return 'retry' as const
    }
  }
}
