import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { z } from 'zod'
import {
  createAccountInput,
  depositForm,
  transactionForm,
} from '../src/contracts'

export const demoPort = 4180
export const demoTestPort = 4181
const ledgerHosts = new Set(['localhost', '127.0.0.1', '[::1]', 'server'])
const keyFormat = /^cl_[A-Za-z0-9_-]{43}$/
const secretFormat = /^[A-Za-z0-9_-]{32,128}$/
const merchantSettings = z
  .array(
    z.strictObject({
      id: z.string().regex(/^[a-z0-9-]{1,40}$/),
      name: z.string().trim().min(1).max(80),
      apiKey: z.string().regex(keyFormat),
    }),
  )
  .max(25)
const ledgerError = z.object({ message: z.string() })
const sandboxPath = '/api/merchant/v1/sandbox/plaid/accounts'
const depositPath = '/api/merchant/v1/deposits'
const id = z.uuid()

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

function settings(env: Record<string, string>) {
  let profiles
  try {
    profiles = merchantSettings.parse(JSON.parse(env.DEMO_MERCHANTS || '[]'))
  } catch {
    throw new Error(
      'DEMO_MERCHANTS must be a JSON array of valid merchant profiles.',
    )
  }
  const merchants = new Map(profiles.map((profile) => [profile.id, profile]))
  if (merchants.size !== profiles.length)
    throw new Error('Merchant profile IDs must be unique.')
  const ledger = new URL(env.DEMO_LEDGER_URL || 'http://localhost:8080')
  if (
    ledger.protocol !== 'http:' ||
    !ledgerHosts.has(ledger.hostname) ||
    ledger.href !== ledger.origin + '/'
  )
    throw new Error('DEMO_LEDGER_URL must be a loopback HTTP origin.')
  const secret = env.DEMO_BRIDGE_SECRET || ''
  if (secret && !secretFormat.test(secret))
    throw new Error(
      'DEMO_BRIDGE_SECRET must contain 32–128 URL-safe characters.',
    )
  return { merchants, ledger, secret }
}

async function body<T>(req: IncomingMessage, schema: z.ZodType<T>) {
  if (req.headers['content-type'] !== 'application/json')
    throw new RequestError(415, 'Send JSON form data.')
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk)
    length += bytes.length
    if (length > 8192) throw new RequestError(413, 'Form data is too large.')
    chunks.push(bytes)
  }
  let submitted: unknown
  try {
    submitted = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'Send valid JSON form data.')
  }
  const parsed = schema.safeParse(submitted)
  if (!parsed.success)
    throw new RequestError(400, parsed.error.issues[0].message)
  return parsed.data
}

function respond(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

export function demoApi(env: Record<string, string>, port: number): Plugin {
  const { merchants, ledger, secret } = settings(env)
  const localHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`])

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const host = req.headers.host ?? ''
    if (!localHosts.has(host))
      throw new RequestError(403, 'Use the local demo address.')
    const method = req.method
    const path = req.url ?? ''
    if (method === 'POST' && req.headers.origin !== `http://${host}`)
      throw new RequestError(403, 'Submit forms from the local demo app.')
    if (method === 'GET' && path === '/api/profiles') {
      respond(
        res,
        200,
        Array.from(merchants.values(), ({ id, name }) => ({ id, name })),
      )
      return
    }

    const match =
      /^\/api\/profiles\/([a-z0-9-]+)\/(deposits|accounts)(?:\/([a-f0-9-]+))?(\/transactions)?$/.exec(
        path,
      )
    if (!match) throw new RequestError(404, 'Demo operation unavailable.')
    const [, profile, resource, record, transactions] = match
    if (record && !id.safeParse(record).success)
      throw new RequestError(404, 'Demo operation unavailable.')
    const merchant = merchants.get(profile)
    if (!merchant) throw new RequestError(404, 'Merchant profile unavailable.')
    const headers: Record<string, string> = {
      Authorization: 'Bearer ' + merchant.apiKey,
    }
    let payload: unknown
    let upstreamPath: string
    if (resource === 'deposits' && !transactions) {
      upstreamPath = depositPath + (record ? '/' + record : '')
      if (method === 'POST' && !record) {
        const key = req.headers['idempotency-key']
        if (typeof key !== 'string' || !id.safeParse(key).success)
          throw new RequestError(400, 'Deposit submission key is missing.')
        headers['Idempotency-Key'] = key
        payload = await body(req, depositForm)
      } else if (method !== 'GET' || !record)
        throw new RequestError(404, 'Demo operation unavailable.')
    } else if (resource === 'accounts') {
      if (!secret)
        throw new RequestError(
          503,
          'Set DEMO_BRIDGE_SECRET to use Plaid Sandbox.',
        )
      headers['X-ClearLedger-Demo-Secret'] = secret
      upstreamPath = sandboxPath
      if (method === 'POST' && record && transactions) {
        upstreamPath += '/' + record + '/transactions'
        payload = await body(req, transactionForm)
      } else if (method === 'POST' && !record && !transactions) {
        payload = await body(req, createAccountInput)
      } else if (method !== 'GET' || record || transactions)
        throw new RequestError(404, 'Demo operation unavailable.')
    } else throw new RequestError(404, 'Demo operation unavailable.')

    if (payload) headers['Content-Type'] = 'application/json'
    let upstream: Response
    try {
      upstream = await fetch(new URL(upstreamPath, ledger), {
        method,
        headers,
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(45_000),
        redirect: 'error',
      })
    } catch {
      const message = transactions
        ? 'ClearLedger did not confirm the transaction. Check ClearLedger before submitting it again.'
        : 'Could not reach ClearLedger. Check that the local stack is running.'
      throw new RequestError(502, message)
    }
    const value: unknown = await upstream.json().catch(() => null)
    if (!upstream.ok) {
      if (upstream.status === 404 && upstreamPath === sandboxPath)
        throw new RequestError(
          503,
          'Enable the local Plaid Sandbox endpoint in ClearLedger and restart the API.',
        )
      const error = ledgerError.safeParse(value)
      throw new RequestError(
        upstream.status,
        error.success
          ? error.data.message
          : 'ClearLedger could not complete this request.',
      )
    }
    respond(res, upstream.status, value)
  }

  function middleware(
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) {
    if (!req.url?.startsWith('/api/')) return next()
    void handle(req, res).catch((error: unknown) => {
      if (error instanceof RequestError)
        respond(res, error.status, { message: error.message })
      else
        respond(res, 500, {
          message: 'The demo app could not complete this request.',
        })
    })
  }

  return {
    name: 'clearledger-demo-api',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}
