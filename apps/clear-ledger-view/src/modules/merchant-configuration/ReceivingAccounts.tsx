import { useState, type FormEvent } from 'react'
import { z } from 'zod'
import {
  accountFields,
  accountLabel,
  type Account,
  type Configuration,
  type ProposeChange,
} from './api'

export function accountName(account: Account) {
  return account.label ?? `Account ending ${account.iban.slice(-4)}`
}

export function ReceivingAccounts({
  configuration,
  propose,
}: {
  configuration: Configuration
  propose: ProposeChange
}) {
  const [adding, setAdding] = useState(false)
  const [editing, setEditing] = useState('')
  const [errors, setErrors] = useState<Record<string, string[] | undefined>>({})
  const { accounts, rules, defaultAccountId, enabled } = configuration

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = accountFields.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    )
    setErrors(result.success ? {} : z.flattenError(result.error).fieldErrors)
    if (result.success)
      propose(`Add receiving account ending ${result.data.iban.slice(-4)}`, {
        kind: 'add-account',
        ...result.data,
      })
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
          {adding ? 'Cancel new account' : 'Add account'}
        </button>
      </div>
      {adding && (
        <form
          className="configuration-form identity-form"
          noValidate
          onSubmit={add}
          aria-label="New receiving account"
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
          <button className="button primary">Review new account</button>
        </form>
      )}
      {accounts.length ? (
        <ul className="configuration-list">
          {accounts.map((account) => {
            const name = accountName(account)
            const isDefault = defaultAccountId === account.id
            const blockedReason = rules.some(
              (rule) => rule.active && rule.accountId === account.id,
            )
              ? 'Deactivate the routing rules targeting this account first.'
              : isDefault && enabled
                ? 'Choose another default or disable this currency first.'
                : ''
            return (
              <li key={account.id}>
                <div className="configuration-item">
                  <div>
                    <strong>{name}</strong>
                    <span className="configuration-tag">
                      {account.active ? 'Active' : 'Inactive'}
                    </span>
                    {isDefault && (
                      <span className="configuration-tag default">Default</span>
                    )}
                    <details className="configuration-bank">
                      <summary>Bank details · {account.iban.slice(-4)}</summary>
                      <dl>
                        <dt>IBAN</dt>
                        <dd>{account.iban}</dd>
                        <dt>BIC / SWIFT</dt>
                        <dd>{account.bic}</dd>
                      </dl>
                    </details>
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
                    {!isDefault && account.active && (
                      <button
                        className="button"
                        onClick={() =>
                          propose(`Make ${name} the default`, {
                            kind: 'set-default',
                            accountId: account.id,
                          })
                        }
                      >
                        Set as default
                      </button>
                    )}
                    <button
                      className="button"
                      disabled={account.active && Boolean(blockedReason)}
                      onClick={() =>
                        propose(
                          `${account.active ? 'Deactivate' : 'Reactivate'} ${name}`,
                          {
                            kind: 'account-status',
                            accountId: account.id,
                            active: !account.active,
                          },
                        )
                      }
                    >
                      {account.active
                        ? 'Deactivate account'
                        : 'Reactivate account'}
                    </button>
                  </div>
                </div>
                {account.active && blockedReason && (
                  <p className="configuration-hint">{blockedReason}</p>
                )}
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
          Add a receiving account to set this currency’s first default.
        </p>
      )}
    </section>
  )
}
