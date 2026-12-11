import { useEffect, useState } from 'react'
import { AiUsagePercentages } from '../ai-governance/AiUsage'
import { AdminPreview } from '../../shared/AdminPreview'
import { PageHeading } from '../../shared/PageHeading'
import { message } from '../user-management/api'
import { useSession } from '../user-management/session'
import { StepUp, type VerifiedAction } from '../user-management/StepUp'
import {
  listConfiguration,
  saveConfiguration,
  type Configuration,
  type Currency,
  type ProposeChange,
} from './api'
import { DepositIntegration } from './DepositIntegration'
import { ReceivingAccounts } from './ReceivingAccounts'
import {
  BankConnectionControls,
  useBankConnections,
  useManageBankConnection,
} from './open-banking'

function ConfigurationWorkspace({
  merchantId,
  isDemo,
}: {
  merchantId: string
  isDemo: boolean
}) {
  const [configurations, setConfigurations] = useState<Configuration[]>([])
  const [currency, setCurrency] = useState<Currency>('EUR')
  const [action, setAction] = useState<VerifiedAction | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const selected = configurations.find((config) => config.currency === currency)
  const banks = useBankConnections(!isDemo)
  const bankManager = useManageBankConnection(merchantId, banks.refresh)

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

  const hasEuro = configurations.some(
    (entry) =>
      entry.currency === 'EUR' &&
      entry.accounts.some((account) => account.active),
  )
  return (
    <div className="configuration-workspace">
      {!hasEuro && (
        <p className="configuration-result" role="status">
          Set up a current EUR receiving account before accepting deposits.
        </p>
      )}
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
            <span>
              {config.accounts.some((account) => account.active)
                ? 'Account set'
                : config.currency !== 'EUR' && hasEuro
                  ? 'Uses EUR'
                  : 'No account'}
            </span>
          </button>
        ))}
      </nav>
      {notice && (
        <p className="configuration-result" role="status">
          {notice}
        </p>
      )}
      {banks.stale && (
        <p role="status">Bank connection status is temporarily unavailable.</p>
      )}
      {bankManager.feedback}
      <ReceivingAccounts
        key={`${currency}-${selected.revision}`}
        configuration={selected}
        propose={propose}
        bankControls={(id) => {
          const account = banks.accounts.find((entry) => entry.id === id)
          return (
            account && (
              <BankConnectionControls
                account={account}
                busy={bankManager.busy || Boolean(action)}
                manage={bankManager.manage}
              />
            )
          )
        }}
      />
      {action && <StepUp action={action} onClose={() => setAction(null)} />}
    </div>
  )
}

export function MerchantSettings() {
  const user = useSession((state) => state.user)
  return (
    <>
      <PageHeading
        title="Merchant settings"
        description="Manage receiving accounts and deposit integrations."
      />
      <AdminPreview>
        {user?.role === 'admin' && (
          <>
            <AiUsagePercentages />
            <ConfigurationWorkspace
              key={user.merchant.id}
              merchantId={user.merchant.id}
              isDemo={user.isDemo}
            />
            <DepositIntegration key={user.merchant.id} />
          </>
        )}
      </AdminPreview>
    </>
  )
}
