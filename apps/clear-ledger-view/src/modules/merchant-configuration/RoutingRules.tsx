import { ArrowDown, ArrowUp } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { z } from 'zod'
import {
  ruleConditions,
  trustSchema,
  type Configuration,
  type ProposeChange,
  type Rule,
} from './api'
import { accountName } from './ReceivingAccounts'

export function TrustOptions() {
  return (
    <>
      {trustSchema.options.map((trust) => (
        <option key={trust} value={trust}>
          {trust === 'vip' ? 'VIP' : trust[0].toUpperCase() + trust.slice(1)}
        </option>
      ))}
    </>
  )
}

const decimal = (value: number | null | undefined) =>
  value == null ? '' : (value / 100).toFixed(2)

function RuleForm({
  rule,
  accounts,
  propose,
}: {
  rule?: Rule
  accounts: Configuration['accounts']
  propose: ProposeChange
}) {
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({})
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const conditions = ruleConditions.safeParse(Object.fromEntries(data))
    const accountId = z.uuid().safeParse(data.get('accountId'))
    if (!conditions.success || (!rule && !accountId.success)) {
      setErrors({
        ...(conditions.success
          ? {}
          : z.flattenError(conditions.error).fieldErrors),
        ...(!rule && !accountId.success
          ? { accountId: ['Select an active receiving account.'] }
          : {}),
      })
      return
    }
    setErrors({})
    if (rule)
      propose(`Update routing rule ${rule.priority}`, {
        kind: 'edit-rule',
        ruleId: rule.id,
        conditions: conditions.data,
      })
    else if (accountId.success)
      propose('Create an inactive routing rule', {
        kind: 'add-rule',
        accountId: accountId.data,
        conditions: conditions.data,
      })
  }

  return (
    <form
      className="configuration-form identity-form"
      onSubmit={submit}
      noValidate
      aria-label={rule ? 'Edit routing rule' : 'New routing rule'}
    >
      {!rule && (
        <label>
          Target account
          <select
            name="accountId"
            required
            defaultValue=""
            aria-invalid={Boolean(errors.accountId)}
          >
            <option value="">Select an account</option>
            {accounts
              .filter(({ active }) => active)
              .map((account) => (
                <option key={account.id} value={account.id}>
                  {accountName(account)}
                </option>
              ))}
          </select>
          {errors.accountId && (
            <span className="error" role="alert">
              {errors.accountId[0]}
            </span>
          )}
        </label>
      )}
      <div className="configuration-field">
        <label>
          Minimum amount
          <input
            name="minAmount"
            inputMode="decimal"
            defaultValue={decimal(rule?.minMinor)}
            aria-invalid={Boolean(errors.minAmount)}
            aria-describedby={
              errors.minAmount ? 'routing-minimum-error' : undefined
            }
          />
        </label>
        {errors.minAmount && (
          <span id="routing-minimum-error" className="error" role="alert">
            {errors.minAmount[0]}
          </span>
        )}
      </div>
      <label>
        Maximum amount
        <input
          name="maxAmount"
          inputMode="decimal"
          defaultValue={decimal(rule?.maxMinor)}
          aria-invalid={Boolean(errors.maxAmount)}
        />
        {errors.maxAmount && (
          <span className="error" role="alert">
            {errors.maxAmount[0]}
          </span>
        )}
      </label>
      <label>
        Trust level
        <select
          name="trust"
          defaultValue={rule?.trust ?? ''}
          aria-invalid={Boolean(errors.trust)}
        >
          <option value="">Any trust level</option>
          <TrustOptions />
        </select>
        {errors.trust && (
          <span className="error" role="alert">
            {errors.trust[0]}
          </span>
        )}
      </label>
      <button className="button primary">
        {rule ? 'Review rule changes' : 'Review new rule'}
      </button>
    </form>
  )
}

export function RoutingRules({
  configuration,
  propose,
}: {
  configuration: Configuration
  propose: ProposeChange
}) {
  const { accounts, rules } = configuration
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState('')
  const [order, setOrder] = useState(rules)
  const dirty = order.some((rule, index) => rule.id !== rules[index].id)

  function move(index: number, offset: number) {
    const next = [...order]
    const other = index + offset
    const moved = next[index]
    next[index] = next[other]
    next[other] = moved
    setOrder(next)
  }

  return (
    <section
      className="table-panel identity-panel configuration-panel"
      aria-labelledby="routing-heading"
    >
      <div className="configuration-section-heading">
        <div>
          <h2 id="routing-heading">Routing rules</h2>
          <p className="configuration-hint">
            The first matching active rule wins.
          </p>
        </div>
        <button
          className="button"
          disabled={!accounts.some(({ active }) => active)}
          onClick={() => {
            setAdding(!adding)
            setEditing('')
          }}
        >
          {adding ? 'Cancel new rule' : 'Add rule'}
        </button>
      </div>
      {adding && <RuleForm accounts={accounts} propose={propose} />}
      {order.length ? (
        <ol className="configuration-list">
          {order.map((rule, index) => {
            const target = accounts.find(({ id }) => id === rule.accountId)
            return (
              <li key={rule.id} aria-label={`Routing rule ${index + 1}`}>
                <div className="configuration-item">
                  <div className="configuration-rule-label">
                    <strong>
                      {index + 1}.{' '}
                      {target ? accountName(target) : 'Unavailable account'}
                    </strong>
                    <span className="configuration-tag">
                      {rule.active ? 'Active' : 'Inactive'}
                    </span>
                    <p className="configuration-hint">
                      {rule.minMinor !== null &&
                        `Min ${decimal(rule.minMinor)} · `}
                      {rule.maxMinor !== null &&
                        `Max ${decimal(rule.maxMinor)} · `}
                      {rule.trust === 'vip'
                        ? 'VIP trust'
                        : rule.trust
                          ? `${rule.trust} trust`
                          : 'Any trust'}
                    </p>
                  </div>
                  <div className="configuration-actions">
                    {order.length > 1 && (
                      <>
                        <button
                          className="icon-button"
                          aria-label={`Move rule ${index + 1} up`}
                          disabled={index === 0}
                          onClick={() => move(index, -1)}
                        >
                          <ArrowUp size={17} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`Move rule ${index + 1} down`}
                          disabled={index === order.length - 1}
                          onClick={() => move(index, 1)}
                        >
                          <ArrowDown size={17} />
                        </button>
                      </>
                    )}
                    <button
                      className="button"
                      disabled={dirty}
                      onClick={() => {
                        setEditing(editing === rule.id ? '' : rule.id)
                        setAdding(false)
                      }}
                    >
                      Edit conditions
                    </button>
                    <button
                      className="button"
                      disabled={dirty || (!rule.active && !target?.active)}
                      onClick={() =>
                        propose(
                          `${rule.active ? 'Deactivate' : 'Activate'} routing rule ${index + 1}`,
                          {
                            kind: 'rule-status',
                            ruleId: rule.id,
                            active: !rule.active,
                          },
                        )
                      }
                    >
                      {rule.active ? 'Deactivate rule' : 'Activate rule'}
                    </button>
                  </div>
                </div>
                {editing === rule.id && (
                  <RuleForm rule={rule} accounts={accounts} propose={propose} />
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="configuration-hint">
          No routing rules. New deposits use the active default when this
          currency is enabled.
        </p>
      )}
      {dirty && (
        <div className="configuration-actions configuration-order">
          <button
            className="button primary"
            onClick={() =>
              propose('Save the new routing priority', {
                kind: 'rule-order',
                ruleIds: order.map(({ id }) => id),
              })
            }
          >
            Review priority changes
          </button>
          <button className="button" onClick={() => setOrder(rules)}>
            Reset order
          </button>
        </div>
      )}
    </section>
  )
}
