import { Link } from '@tanstack/react-router'
import { DepositIntegration } from './DepositIntegration'
import { useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { AdminPreview } from '../../shared/AdminPreview'
import { PageHeading } from '../../shared/PageHeading'
import { message } from '../user-management/api'
import { useSession } from '../user-management/session'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import {
  listConfiguration,
  routingFields,
  saveConfiguration,
  testRouting,
  type Configuration,
  type Currency,
  type ProposeChange,
  type RoutingResult,
} from './api'
import { accountName, ReceivingAccounts } from './ReceivingAccounts'
import { RoutingRules, TrustOptions } from './RoutingRules'

function TestRouting({ configuration }: { configuration: Configuration }) {
  const [result, setResult] = useState<RoutingResult>()
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({})
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = routingFields.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    setResult(undefined)
    setError('')
    setErrors(values.success ? {} : z.flattenError(values.error).fieldErrors)
    if (!values.success) return
    setBusy(true)
    try {
      setResult(await testRouting(configuration.currency, values.data))
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section
      className="table-panel identity-panel configuration-panel"
      aria-labelledby="test-routing-heading"
    >
      <h2 id="test-routing-heading">Test routing</h2>
      <p className="configuration-hint">
        Preview which account would receive a deposit in{' '}
        {configuration.currency}.
      </p>
      <form
        className="configuration-form identity-form"
        onSubmit={submit}
        noValidate
      >
        <label>
          Deposit amount
          <input
            name="amount"
            inputMode="decimal"
            required
            aria-invalid={Boolean(errors.amount)}
          />
          {errors.amount && (
            <span className="error" role="alert">
              {errors.amount[0]}
            </span>
          )}
        </label>
        <label>
          Customer trust
          <select
            name="trust"
            defaultValue=""
            aria-invalid={Boolean(errors.trust)}
          >
            <option value="">Trust not supplied</option>
            <TrustOptions />
          </select>
          {errors.trust && (
            <span className="error" role="alert">
              {errors.trust[0]}
            </span>
          )}
        </label>
        <button className="button" disabled={busy}>
          Test routing
        </button>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <p className="configuration-result" role="status">
          {result.kind === 'currency-disabled'
            ? 'This currency is disabled. No payment instructions would be issued.'
            : result.kind === 'no-eligible-account'
              ? 'No eligible receiving account. No payment instructions would be issued.'
              : 'account' in result && (
                  <>
                    <strong>{accountName(result.account)}</strong> ·{' '}
                    {result.kind === 'rule'
                      ? `Matched rule ${result.priority}`
                      : 'Currency default'}{' '}
                    · IBAN ending {result.account.iban.slice(-4)}
                  </>
                )}
        </p>
      )}
    </section>
  )
}

function ConfigurationWorkspace({ routing }: { routing: boolean }) {
  const [configurations, setConfigurations] = useState<Configuration[]>([])
  const [currency, setCurrency] = useState<Currency>('EUR')
  const [action, setAction] = useState<VerifiedAction | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const selected = configurations.find((config) => config.currency === currency)

  useEffect(() => {
    const controller = new AbortController()
    listConfiguration(controller.signal)
      .then(setConfigurations)
      .catch((failure) => {
        if (!controller.signal.aborted) setError(message(failure))
      })
    return () => controller.abort()
  }, [reload])

  if (error)
    return (
      <div className="configuration-panel" role="alert">
        <p>{error}</p>
        <button
          className="button"
          onClick={() => {
            setError('')
            setReload(reload + 1)
          }}
        >
          Retry
        </button>
      </div>
    )
  if (!selected) return <p role="status">Loading merchant configuration…</p>

  const propose: ProposeChange = (title, details) => {
    const change = { ...details, currency, revision: selected.revision }
    setNotice('')
    setAction({
      title: `${title} (${currency})`,
      operation: { kind: 'merchant-configuration', change },
      execute: async (grant) => {
        const updated = await saveConfiguration(change, grant)
        setConfigurations((current) =>
          current.map((config) =>
            config.currency === updated.currency ? updated : config,
          ),
        )
        setNotice(`${currency} configuration updated.`)
      },
    })
  }

  const defaultAccount = selected.accounts.find(
    ({ id }) => id === selected.defaultAccountId,
  )
  return (
    <div className="configuration-workspace">
      <nav
        className="configuration-currencies"
        aria-label="Configuration currencies"
      >
        {configurations.map((config) => (
          <button
            className="button configuration-currency"
            key={config.currency}
            aria-pressed={currency === config.currency}
            onClick={() => {
              setCurrency(config.currency)
              setNotice('')
            }}
          >
            <strong>{config.currency}</strong>
            <span>{config.enabled ? 'Enabled' : 'Disabled'}</span>
          </button>
        ))}
      </nav>
      {!routing && (
        <section
          className="table-panel identity-panel configuration-panel configuration-section-heading"
          aria-label={`${currency} currency settings`}
        >
          <div>
            <h2>{currency} settings</h2>
            <p className="configuration-hint">
              {defaultAccount?.active
                ? `Default: ${accountName(defaultAccount)}`
                : 'No active default selected'}
            </p>
          </div>
          <div className="configuration-actions">
            <button
              className="button"
              onClick={() => {
                setNotice('')
                setConfigurations([])
                setReload(reload + 1)
              }}
            >
              Refresh
            </button>
            <button
              className="button primary"
              disabled={!selected.enabled && !defaultAccount?.active}
              onClick={() =>
                propose(
                  selected.enabled
                    ? 'Disable currency for new deposits'
                    : 'Enable currency for new deposits',
                  { kind: 'currency-status', enabled: !selected.enabled },
                )
              }
            >
              {selected.enabled ? 'Disable currency' : 'Enable currency'}
            </button>
          </div>
        </section>
      )}
      {notice && (
        <p className="configuration-result" role="status">
          {notice}
        </p>
      )}
      {routing ? (
        <>
          <RoutingRules
            key={`rules-${currency}-${selected.revision}`}
            configuration={selected}
            propose={propose}
          />
          <TestRouting
            key={`test-${currency}-${selected.revision}`}
            configuration={selected}
          />
        </>
      ) : (
        <ReceivingAccounts
          key={`accounts-${currency}-${selected.revision}`}
          configuration={selected}
          propose={propose}
        />
      )}
      {action && <StepUp action={action} onClose={() => setAction(null)} />}
    </div>
  )
}

export function MerchantSettings({ routing = false }: { routing?: boolean }) {
  const user = useSession((state) => state.user)
  return (
    <>
      <PageHeading
        title={routing ? 'Routing rules' : 'Merchant settings'}
        description={
          routing
            ? 'Manage and test routing priority by currency.'
            : 'Manage currencies, receiving accounts, and deposit integrations.'
        }
      >
        {user?.role === 'admin' && (
          <Link
            className="button"
            to={routing ? '/merchant-settings' : '/routing-rules'}
          >
            {routing ? 'Merchant settings' : 'Routing rules'}
          </Link>
        )}
      </PageHeading>
      <AdminPreview>
        {user?.role === 'admin' && (
          <>
            <ConfigurationWorkspace key={user.merchant.id} routing={routing} />
            {!routing && <DepositIntegration key={user.merchant.id} />}
          </>
        )}
      </AdminPreview>
    </>
  )
}
