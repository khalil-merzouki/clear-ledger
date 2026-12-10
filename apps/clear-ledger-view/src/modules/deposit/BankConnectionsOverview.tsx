import { CircleAlert, Info, Landmark } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import {
  statusNames,
  useBankConnections,
  type Account,
} from '../merchant-configuration/open-banking'

const shortDate = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})
const fullDate = new Intl.DateTimeFormat('en-GB', {
  dateStyle: 'medium',
  timeStyle: 'short',
})
const localZone = fullDate.resolvedOptions().timeZone

function SyncTime({
  value,
  compact = false,
}: {
  value: string
  compact?: boolean
}) {
  return (
    <time dateTime={value}>
      {(compact ? shortDate : fullDate).format(new Date(value))}
    </time>
  )
}

function NextCheck({ account }: { account: Account }) {
  if (account.status === 'reconnect-required') return 'Reconnect required'
  if (!account.nextCheckAt) return 'No check scheduled'
  if (Date.parse(account.nextCheckAt) <= Date.now()) return 'Due now'
  return <SyncTime value={account.nextCheckAt} />
}

function BankConnectionRow({ account }: { account: Account }) {
  const [open, setOpen] = useState(false)
  const popover = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const detailsId = useId()
  const name = account.label ?? `Account ending ${account.lastFour}`
  const warning =
    account.syncDelayed ||
    account.status === 'reconnect-required' ||
    account.revocation === 'bank-action'

  useEffect(() => {
    if (!open) return
    function dismiss(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !popover.current?.contains(event.target)
      )
        setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      if (popover.current?.contains(document.activeElement))
        trigger.current?.focus()
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <li className="bank-connection-row">
      <div className="bank-connection-account">
        <strong>{name}</strong>
        <p>
          {account.currency}
          {account.label && ` · •••• ${account.lastFour}`}
          {!account.active && ' · Retired'}
        </p>
      </div>
      <p className="bank-connection-last">
        {account.lastSyncAt ? (
          <>
            <span>Last synced</span>
            <SyncTime value={account.lastSyncAt} compact />
          </>
        ) : (
          'No completed sync yet'
        )}
      </p>
      <div className="bank-connection-controls">
        <span className="bank-connection-status" data-status={account.status}>
          {statusNames[account.status]}
        </span>
        <div className="bank-sync-anchor" ref={popover}>
          <button
            type="button"
            className="bank-sync-trigger"
            data-warning={warning}
            aria-label={`Sync details for ${name}${account.syncDelayed ? ' (sync delayed)' : ''}`}
            aria-expanded={open}
            aria-controls={detailsId}
            ref={trigger}
            onClick={() => setOpen(!open)}
          >
            {warning ? (
              <CircleAlert size={18} aria-hidden="true" />
            ) : (
              <Info size={18} aria-hidden="true" />
            )}
          </button>
          <section
            id={detailsId}
            className="bank-sync-details"
            aria-labelledby={detailsId + '-heading'}
            hidden={!open}
          >
            <h3 id={detailsId + '-heading'}>Sync details</h3>
            <dl>
              <div>
                <dt>Last completed sync</dt>
                <dd>
                  {account.lastSyncAt ? (
                    <SyncTime value={account.lastSyncAt} />
                  ) : (
                    'No completed sync yet'
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  {account.syncDelayed ? 'Next retry' : 'Next scheduled check'}
                </dt>
                <dd>
                  <NextCheck account={account} />
                </dd>
              </div>
            </dl>
            <p className="bank-sync-zone">Time zone · {localZone}</p>
            {account.revocation === 'pending' && (
              <p role="status">Provider removal pending</p>
            )}
            {account.revocation === 'bank-action' && (
              <p>Revoke access at the bank.</p>
            )}
          </section>
        </div>
      </div>
    </li>
  )
}

export function BankConnectionsOverview({ enabled }: { enabled: boolean }) {
  const { available, accounts, stale } = useBankConnections(enabled)
  if (!available || !accounts.length) return null
  return (
    <section
      className="table-panel bank-connections"
      aria-labelledby="bank-connection-heading"
    >
      <header className="bank-connections-heading">
        <div>
          <Landmark size={18} aria-hidden="true" />
          <h2 id="bank-connection-heading">Bank connections</h2>
        </div>
        <span>Plaid Sandbox</span>
      </header>
      {stale && (
        <p className="bank-connections-notice" role="status">
          Bank connection status is temporarily unavailable.
        </p>
      )}
      <ul className="bank-connections-list">
        {accounts.map((account) => (
          <BankConnectionRow key={account.id} account={account} />
        ))}
      </ul>
    </section>
  )
}
