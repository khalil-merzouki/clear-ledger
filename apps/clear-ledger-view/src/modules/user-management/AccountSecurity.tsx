import { useEffect, useState, type FormEvent } from 'react'
import { startRegistration } from '@simplewebauthn/browser'
import { z } from 'zod'
import { PageHeading } from '../../shared/PageHeading'
import {
  api,
  message,
  passkeySchema,
  passwordSchema,
  post,
  registrationOptions,
} from './api'
import { StepUp, type VerifiedAction } from './StepUp'
import { useSession } from './session'

type Passkey = z.infer<typeof passkeySchema>
const passkeysSchema = z.array(passkeySchema)

export function AccountSecurity() {
  const [keys, setKeys] = useState<Passkey[]>([])
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const email = useSession((state) => state.user?.email)

  useEffect(() => {
    let active = true
    api('account/passkeys', { schema: passkeysSchema })
      .then((keys) => {
        if (active) setKeys(keys)
      })
      .catch((failure: unknown) => {
        if (active) setError(message(failure))
      })
    return () => {
      active = false
    }
  }, [])

  function changePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const parsed = passwordSchema.safeParse(data.get('password'))
    if (!parsed.success) return setError('Use at least 15 characters.')
    if (parsed.data !== data.get('confirmation'))
      return setError('Passwords must match.')
    setError('')
    setVerify({
      title: 'Change your password',
      operation: { kind: 'change-password' },
      execute: async (grant) => {
        await post('account/password', { password: parsed.data, grant })
        form.reset()
        setNotice('Password changed. Your other sessions were signed out.')
      },
    })
  }

  function addPasskey(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const label = String(new FormData(form).get('label') ?? '').trim()
    if (!label) return setError('Enter a name for the passkey.')
    setError('')
    setVerify({
      title: `Add passkey ${label}`,
      operation: { kind: 'add-passkey', label },
      execute: async (grant) => {
        const result = await post(
          'account/passkeys/options',
          { label, grant },
          registrationOptions,
        )
        const credential = await startRegistration({
          optionsJSON: result.options,
        })
        const key = await post(
          'account/passkeys',
          { id: result.id, label, grant, credential },
          passkeySchema,
        )
        setKeys((current) => [...current, key])
        form.reset()
        setNotice('Passkey added.')
      },
    })
  }

  function remove(key: Passkey) {
    setVerify({
      title: `Remove passkey ${key.label}`,
      operation: { kind: 'remove-passkey', credentialId: key.id },
      execute: async (grant) => {
        await api(`account/passkeys/${encodeURIComponent(key.id)}`, {
          method: 'DELETE',
          body: { grant },
        })
        setKeys((current) => current.filter(({ id }) => id !== key.id))
        setNotice('Passkey removed.')
      },
    })
  }

  return (
    <>
      <PageHeading
        title="Security settings"
        description={email ?? 'Manage your credentials.'}
      />
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <section className="table-panel identity-panel">
        <h2>Password</h2>
        <form
          className="identity-form identity-inline"
          onSubmit={changePassword}
        >
          <label>
            New password
            <input
              type="password"
              name="password"
              autoComplete="new-password"
              required
              maxLength={128}
            />
          </label>
          <label>
            Confirm password
            <input
              type="password"
              name="confirmation"
              autoComplete="new-password"
              required
              maxLength={128}
            />
          </label>
          <button className="button primary">Change password</button>
        </form>
      </section>
      <section className="table-panel identity-panel">
        <h2>Passkeys</h2>
        {keys.length ? (
          <ul className="identity-key-list">
            {keys.map((key) => (
              <li key={key.id}>
                <span>{key.label}</span>
                <button className="button" onClick={() => remove(key)}>
                  Remove {key.label}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No passkeys registered.</p>
        )}
        <form className="identity-form identity-inline" onSubmit={addPasskey}>
          <label>
            Passkey name
            <input
              name="label"
              required
              maxLength={80}
              disabled={keys.length >= 10}
            />
          </label>
          <button className="button primary" disabled={keys.length >= 10}>
            Add passkey
          </button>
        </form>
      </section>
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </>
  )
}
