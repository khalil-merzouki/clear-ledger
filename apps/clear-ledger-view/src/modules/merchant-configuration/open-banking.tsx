import { useCallback, useEffect, useState } from 'react'
import { z } from 'zod'
import { formatDate } from '../deposit/deposits'
import { api, message, post } from '../user-management/api'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'

const endpoint = 'open-banking'
const accountSchema = z.object({
  id: z.uuid(),
  label: z.string().nullable(),
  currency: z.string(),
  lastFour: z.string(),
  active: z.boolean(),
  status: z.enum([
    'disconnected',
    'awaiting-consent',
    'connected',
    'reconnect-required',
  ]),
  lastSyncAt: z.string().nullable(),
  syncDelayed: z.boolean(),
  revocation: z.enum(['pending', 'bank-action']).nullable(),
})
const dataSchema = z.object({
  enabled: z.boolean(),
  accounts: z.array(accountSchema),
})
const linkSchema = z.object({ attemptId: z.uuid(), linkToken: z.string() })
const savedLink = linkSchema.extend({
  accountId: z.uuid(),
  merchantId: z.uuid(),
})
type Account = z.infer<typeof accountSchema>
type Link = z.infer<typeof savedLink>
export type BankAction = 'connect' | 'reconnect' | 'disconnect'

const statusNames: Record<Account['status'], string> = {
  disconnected: 'Disconnected',
  'awaiting-consent': 'Awaiting bank consent',
  connected: 'Connected',
  'reconnect-required': 'Reconnect required',
}

const storageKey = 'clearledger_plaid_link'

type LinkHandler = { open(): void; destroy(): void }
type LinkOptions = {
  token: string
  receivedRedirectUri?: string
  onSuccess(token: string | null): void
  onExit(error: unknown): void
}
type PlaidLink = { create(options: LinkOptions): LinkHandler }
declare global {
  interface Window {
    Plaid?: PlaidLink
  }
}

let sdk: Promise<PlaidLink> | undefined
function loadPlaid() {
  if (window.Plaid) return Promise.resolve(window.Plaid)
  sdk ??= new Promise<PlaidLink>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js'
    script.async = true
    script.onload = () => {
      if (window.Plaid) resolve(window.Plaid)
      else reject(new Error('Plaid Link did not load'))
    }
    script.onerror = () => reject(new Error('Plaid Link did not load'))
    document.head.appendChild(script)
  }).catch((failure: unknown) => {
    sdk = undefined
    throw failure
  })
  return sdk
}

function readRedirect(merchantId: string): { link?: Link; uri?: string } {
  const uri = new URL(window.location.href)
  if (!uri.searchParams.has('oauth_state_id')) return {}
  try {
    const link = savedLink.safeParse(
      JSON.parse(sessionStorage.getItem(storageKey) ?? 'null'),
    )
    if (link.success && link.data.merchantId === merchantId)
      return { link: link.data, uri: uri.href }
  } catch {
    // Browser storage can be unavailable after a bank redirect.
  }
  return { uri: uri.href }
}

function clearRedirect() {
  const uri = new URL(window.location.href)
  if (uri.searchParams.has('oauth_state_id')) {
    uri.searchParams.delete('oauth_state_id')
    history.replaceState(history.state, '', uri)
  }
  try {
    sessionStorage.removeItem(storageKey)
  } catch {
    // Link completion is already recorded on the server.
  }
}

export function useBankConnections(enabled: boolean) {
  const [data, setData] = useState<z.infer<typeof dataSchema>>()
  const [error, setError] = useState(false)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    async function read() {
      try {
        const result = await api(endpoint, {
          schema: dataSchema,
          signal: controller.signal,
        })
        if (!controller.signal.aborted) {
          setData(result)
          setError(false)
        }
      } catch {
        if (!controller.signal.aborted) setError(true)
      }
    }
    void read()
    const timer = window.setInterval(() => {
      void read()
    }, 15000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [enabled, revision])
  return {
    accounts: enabled ? (data?.accounts ?? []) : [],
    available: enabled && data?.enabled === true,
    stale: error && data?.enabled === true,
    refresh,
  }
}

function BankStatus({ account }: { account: Account }) {
  return (
    <div>
      <span className="configuration-tag">{statusNames[account.status]}</span>
      {account.syncDelayed && (
        <span className="configuration-tag">Sync delayed</span>
      )}
      {account.lastSyncAt && (
        <p>Last completed sync · {formatDate(account.lastSyncAt)}</p>
      )}
      {account.revocation === 'pending' && <p>Provider removal pending</p>}
      {account.revocation === 'bank-action' && (
        <p>Revoke access at the bank.</p>
      )}
    </div>
  )
}

export function BankConnectionControls({
  account,
  busy,
  manage,
}: {
  account: Account
  busy: boolean
  manage(account: Account, action: BankAction): void
}) {
  return (
    <>
      <BankStatus account={account} />
      <small>Plaid Sandbox</small>
      <div className="configuration-actions">
        {account.status !== 'connected' && (
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              manage(
                account,
                account.status === 'reconnect-required'
                  ? 'reconnect'
                  : 'connect',
              )
            }
          >
            {account.status === 'reconnect-required'
              ? 'Reconnect bank account'
              : account.status === 'awaiting-consent'
                ? 'Restart bank connection'
                : 'Connect bank account'}
          </button>
        )}
        {account.status !== 'disconnected' && (
          <button
            className="button"
            disabled={busy}
            onClick={() => manage(account, 'disconnect')}
          >
            Disconnect bank account
          </button>
        )}
      </div>
    </>
  )
}

export function useManageBankConnection(
  merchantId: string,
  refresh: () => void,
) {
  const [redirect] = useState(() => readRedirect(merchantId))
  const [link, setLink] = useState(redirect.link)
  const [action, setAction] = useState<VerifiedAction | null>(null)
  const [error, setError] = useState(
    redirect.uri && !redirect.link
      ? 'This bank consent attempt ended. Start a new connection.'
      : '',
  )
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (redirect.uri && !redirect.link) clearRedirect()
  }, [redirect])
  useEffect(() => {
    if (!link || action) return
    let active = true
    let settled = false
    let handler: LinkHandler | undefined
    const path = endpoint + '/' + link.accountId
    async function finish(proceed: boolean, token?: string, failure?: string) {
      if (!active || settled) return
      settled = true
      try {
        await post(path + (proceed ? '/complete' : '/cancel'), {
          attemptId: link?.attemptId,
          ...(proceed ? { publicToken: token } : {}),
        })
        if (active) {
          if (failure) setError(failure)
          else
            setNotice(
              proceed
                ? 'Bank account connected.'
                : 'Bank connection cancelled.',
            )
        }
      } catch (issue) {
        if (active) setError(message(issue))
      } finally {
        clearRedirect()
        if (active) {
          setLink(undefined)
          refresh()
        }
      }
    }
    void loadPlaid()
      .then((plaid) => {
        if (!active) return
        handler = plaid.create({
          token: link.linkToken,
          receivedRedirectUri:
            link === redirect.link ? redirect.uri : undefined,
          onSuccess: (token) => {
            void finish(true, token ?? undefined)
          },
          onExit: (failure) => {
            void finish(
              false,
              undefined,
              failure
                ? 'Plaid could not complete bank consent. Try again.'
                : undefined,
            )
          },
        })
        handler.open()
      })
      .catch(() => {
        void finish(false, undefined, 'Plaid Link could not load. Try again.')
      })
    return () => {
      active = false
      handler?.destroy()
    }
  }, [action, link, redirect, refresh])

  function manage(account: Account, operation: BankAction) {
    const path = endpoint + '/' + account.id
    const change = { action: operation, accountId: account.id }
    const verb = {
      connect: 'Connect',
      reconnect: 'Reconnect',
      disconnect: 'Disconnect',
    }[operation]
    setError('')
    setNotice('')
    setAction({
      title: `${verb} ${account.label ?? 'account ending ' + account.lastFour}`,
      operation: { kind: 'open-banking', change },
      execute: async (grant) => {
        if (operation === 'disconnect') {
          await post(path + '/disconnect', { grant })
          setNotice('Bank account disconnected.')
        } else {
          const result = await post(
            path + '/link',
            { action: operation, grant },
            linkSchema,
          )
          const pending = { ...result, accountId: account.id, merchantId }
          sessionStorage.setItem(storageKey, JSON.stringify(pending))
          setLink(pending)
        }
        refresh()
      },
    })
  }

  return {
    busy: Boolean(link || action),
    manage,
    feedback: (
      <>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="configuration-result" role="status">
            {notice}
          </p>
        )}
        {action && <StepUp action={action} onClose={() => setAction(null)} />}
      </>
    ),
  }
}

export function BankConnectionsOverview({ enabled }: { enabled: boolean }) {
  const { available, accounts, stale } = useBankConnections(enabled)
  if (!available || !accounts.length) return null
  return (
    <section
      className="configuration-panel"
      aria-labelledby="bank-connection-heading"
    >
      <h2 id="bank-connection-heading">Bank connections</h2>
      <p>Plaid Sandbox</p>
      {stale && (
        <p role="status">Bank connection status is temporarily unavailable.</p>
      )}
      <ul className="configuration-list">
        {accounts.map((account) => (
          <li key={account.id}>
            <div className="configuration-item">
              <span>
                <strong>
                  {account.label ?? `Account ending ${account.lastFour}`}
                </strong>
                {' · '}
                {account.currency}
                {!account.active && ' · Retired'}
              </span>
              <BankStatus account={account} />
            </div>
          </li>
        ))}
      </ul>
    </section>
  )
}
