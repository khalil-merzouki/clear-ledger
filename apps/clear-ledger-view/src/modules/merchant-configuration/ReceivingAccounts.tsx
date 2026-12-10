import { useState, type FormEvent, type ReactNode } from 'react'
import { z } from 'zod'
import {
  accountFields,
  accountLabel,
  type Account,
  type Configuration,
  type ProposeChange,
} from './api'

function accountName(account: Account) {
  return account.label ?? `Account ending ${account.iban.slice(-4)}`
}

export function ReceivingAccounts({
  configuration,
  propose,
  bankControls,
}: {
  configuration: Configuration
  propose: ProposeChange
  bankControls(id: string): ReactNode
}) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState('')
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({})
  const { accounts, currency } = configuration
  const current = accounts.find((account) => account.active)

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = accountFields.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    setErrors(result.success ? {} : z.flattenError(result.error).fieldErrors)
    if (!result.success) return
    const name = `receiving account ending ${result.data.iban.slice(-4)}`
    if (current)
      propose(`Replace ${accountName(current)} with ${name}`, {
        kind: 'replace-account',
        accountId: current.id,
        ...result.data,
      })
    else propose(`Add ${name}`, { kind: 'add-account', ...result.data })
  }

  function relabel(event: FormEvent<HTMLFormElement>, account: Account) {
    event.preventDefault()
    const result = accountLabel.safeParse(
      new FormData(event.currentTarget).get('label'),
    )
    setErrors(result.success ? {} : { label: [result.error.issues[0].message] })
    if (result.success)
      propose(`Change the display label for ${accountName(account)}`, {
        kind: 'relabel-account',
        accountId: account.id,
        label: result.data,
      })
  }

  return (
    <section
      className="table-panel identity-panel configuration-panel"
      aria-labelledby="receiving-heading"
    >
      <div className="configuration-section-heading">
        <h2 id="receiving-heading">Receiving accounts</h2>
        <button
          className="button"
          onClick={() => {
            setAdding(!adding)
            setEditing('')
            setErrors({})
          }}
        >
          {adding ? 'Cancel' : current ? 'Replace account' : 'Add account'}
        </button>
      </div>
      {adding && (
        <form
          className="configuration-form identity-form"
          noValidate
          onSubmit={add}
          aria-label={
            current ? 'Replace receiving account' : 'New receiving account'
          }
        >
          <label>
            IBAN
            <input
              name="iban"
              required
              maxLength={80}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(errors.iban)}
            />
            {errors.iban && (
              <span className="error" role="alert">
                {errors.iban[0]}
              </span>
            )}
          </label>
          <label>
            BIC / SWIFT
            <input
              name="bic"
              required
              maxLength={80}
              spellCheck={false}
              autoComplete="off"
              aria-invalid={Boolean(errors.bic)}
            />
            {errors.bic && (
              <span className="error" role="alert">
                {errors.bic[0]}
              </span>
            )}
          </label>
          <label>
            Display label (optional)
            <input
              name="label"
              maxLength={80}
              aria-invalid={Boolean(errors.label)}
            />
            {errors.label && (
              <span className="error" role="alert">
                {errors.label[0]}
              </span>
            )}
          </label>
          <button className="button primary">
            {current ? 'Review replacement' : 'Review new account'}
          </button>
        </form>
      )}
      {accounts.length ? (
        <ul className="configuration-list">
          {accounts.map((account) => {
            const name = accountName(account)
            return (
              <li key={account.id}>
                <div className="configuration-item">
                  <div>
                    <strong>{name}</strong>
                    <span className="configuration-tag">
                      {account.active ? 'Current' : 'Retired'}
                    </span>
                    <details className="configuration-bank">
                      <summary>Bank details · {account.iban.slice(-4)}</summary>
                      <dl>
                        <dt>IBAN</dt>
                        <dd>{account.iban}</dd>
                        <dt>BIC / SWIFT</dt>
                        <dd>{account.bic}</dd>
                      </dl>
                    </details>
                    {bankControls(account.id)}
                  </div>
                  <div className="configuration-actions">
                    <button
                      className="button"
                      onClick={() => {
                        setEditing(editing === account.id ? '' : account.id)
                        setAdding(false)
                        setErrors({})
                      }}
                    >
                      Edit label
                    </button>
                    {!account.active && (
                      <button
                        className="button"
                        onClick={() =>
                          propose(
                            current
                              ? `Replace ${accountName(current)} with ${name}`
                              : `Use ${name}`,
                            { kind: 'select-account', accountId: account.id },
                          )
                        }
                      >
                        Use this account
                      </button>
                    )}
                    {account.active && currency !== 'EUR' && (
                      <button
                        className="button"
                        onClick={() =>
                          propose(`Retire ${name}`, {
                            kind: 'retire-account',
                            accountId: account.id,
                          })
                        }
                      >
                        Retire account
                      </button>
                    )}
                  </div>
                </div>
                {editing === account.id && (
                  <form
                    className="configuration-form identity-form"
                    onSubmit={(event) => relabel(event, account)}
                    aria-label="Edit receiving account label"
                  >
                    <label>
                      Display label (optional)
                      <input
                        name="label"
                        maxLength={80}
                        defaultValue={account.label ?? ''}
                        aria-invalid={Boolean(errors.label)}
                      />
                      {errors.label && (
                        <span className="error" role="alert">
                          {errors.label[0]}
                        </span>
                      )}
                    </label>
                    <button className="button primary">
                      Review label change
                    </button>
                  </form>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <p className="configuration-hint">
          No receiving account has been added for {currency}.
        </p>
      )}
    </section>
  )
}
