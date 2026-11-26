import { useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { PageHeading } from '../../shared/PageHeading'
import {
  api,
  deliverySchema,
  emailSchema,
  merchantUser,
  message,
  post,
  roleSchema,
  type MerchantUser,
  type Role,
} from './api'
import { roleLabels, useSession } from './session'
import { StepUp, type VerifiedAction } from './StepUp'

type Notice = { text: string; error?: boolean }
const roster = z.array(merchantUser)
const invitation = deliverySchema.extend({ user: merchantUser })

export function TeamAccess() {
  const user = useSession((state) => state.user)
  if (user?.role !== 'admin')
    return (
      <>
        <PageHeading title="Team access" description="Manage merchant users." />
        <p className="empty">Admin access required</p>
      </>
    )
  return <TeamDirectory />
}

function TeamDirectory() {
  const session = useSession((state) => state.user)
  const refreshSession = useSession((state) => state.refresh)
  const [users, setUsers] = useState<MerchantUser[]>([])
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<MerchantUser | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [verify, setVerify] = useState<VerifiedAction | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    api('users', { schema: roster })
      .then((users) => {
        if (active) setUsers(users)
      })
      .catch((failure: unknown) => {
        if (active) setNotice({ text: message(failure), error: true })
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  function delivery(state: 'sent' | 'retry', success: string) {
    setNotice(
      state === 'sent'
        ? { text: success }
        : {
            text: 'The account change was saved. Email delivery failed. You can retry sending it.',
            error: true,
          },
    )
  }

  async function direct(action: () => Promise<void>) {
    setBusy(true)
    setNotice(null)
    try {
      await action()
    } catch (failure) {
      setNotice({ text: message(failure), error: true })
    } finally {
      setBusy(false)
    }
  }

  function save(updated: MerchantUser) {
    setUsers((current) =>
      current.map((user) => (user.id === updated.id ? updated : user)),
    )
    setSelected(updated)
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    const email = emailSchema.safeParse(values.get('email'))
    const role = roleSchema.safeParse(values.get('role'))
    if (!email.success || !role.success)
      return setNotice({ text: 'Enter a valid email and role.', error: true })
    const execute = async (grant?: string) => {
      const result = await post(
        'users/invitations',
        { email: email.data, role: role.data, grant },
        invitation,
      )
      setUsers((current) =>
        [...current, result.user].sort((a, b) =>
          a.email.localeCompare(b.email),
        ),
      )
      form.reset()
      delivery(result.delivery, 'Invitation sent.')
    }
    if (role.data === 'admin')
      setVerify({
        title: `Invite ${email.data} as an admin`,
        operation: { kind: 'invite-admin', email: email.data },
        execute,
      })
    else void direct(execute)
  }

  function changeRole(target: MerchantUser, role: Role) {
    setVerify({
      title: `Change the role for ${target.email} to ${roleLabels[role]}`,
      operation: { kind: 'change-role', userId: target.id, role },
      execute: async (grant) => {
        const updated = await api(`users/${target.id}/role`, {
          method: 'PATCH',
          body: { role, grant },
          schema: merchantUser,
        })
        save(updated)
        setNotice({ text: 'Role updated.' })
        if (target.id === session?.id) await refreshSession()
      },
    })
  }

  function changeStatus(target: MerchantUser) {
    const disable = target.status === 'active'
    setVerify({
      title: `${disable ? 'Disable' : 'Reactivate'} ${target.email}`,
      operation: {
        kind: disable ? 'disable-user' : 'reactivate-user',
        userId: target.id,
      },
      execute: async (grant) => {
        const updated = await api(`users/${target.id}/status`, {
          method: 'PATCH',
          body: { status: disable ? 'disabled' : 'active', grant },
          schema: merchantUser,
        })
        save(updated)
        setNotice({
          text: disable ? 'Account disabled.' : 'Account reactivated.',
        })
        if (target.id === session?.id) await refreshSession()
      },
    })
  }

  function reset(target: MerchantUser) {
    setVerify({
      title: `Send a password reset link to ${target.email}`,
      operation: { kind: 'reset-user', userId: target.id },
      execute: async (grant) => {
        const result = await post(
          `users/${target.id}/reset`,
          { grant },
          deliverySchema,
        )
        delivery(result.delivery, 'Password reset email sent.')
      },
    })
  }

  const activeAdmins = users.filter(
    ({ role, status }) => role === 'admin' && status === 'active',
  ).length
  const selectedIsLastAdmin =
    selected?.role === 'admin' &&
    selected.status === 'active' &&
    activeAdmins === 1

  return (
    <>
      <PageHeading
        title="Team access"
        description="Invite and manage users at your merchant."
      />
      <section className="table-panel identity-panel">
        <h2>Invite a team member</h2>
        <form className="identity-form identity-inline" onSubmit={invite}>
          <label>
            Email
            <input name="email" type="email" autoComplete="off" required />
          </label>
          <label>
            Role
            <select name="role">
              {Object.entries(roleLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button className="button primary" disabled={busy}>
            Send invitation
          </button>
        </form>
        {notice && (
          <p
            className={notice.error ? 'error' : ''}
            role={notice.error ? 'alert' : 'status'}
          >
            {notice.text}
          </p>
        )}
      </section>
      <section
        className="table-panel admin-preview table-scroll"
        aria-label="Merchant users"
      >
        {loading ? (
          <p className="empty" role="status">
            Loading team…
          </p>
        ) : (
          <table className="deposit-table">
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((user) => (
                <tr key={user.id}>
                  <td>
                    {user.email}
                    {user.id === session?.id && ' (you)'}
                  </td>
                  <td>{roleLabels[user.role]}</td>
                  <td>
                    <span className="account-status" data-status={user.status}>
                      {user.status}
                    </span>
                  </td>
                  <td>
                    <button
                      className="button"
                      aria-label={`Manage ${user.email}`}
                      onClick={() => setSelected(user)}
                    >
                      Manage
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      {selected && (
        <section className="table-panel identity-panel">
          <div className="identity-dialog-heading">
            <h2>{selected.email}</h2>
            <button className="text-button" onClick={() => setSelected(null)}>
              Close user details
            </button>
          </div>
          <form
            className="identity-form identity-inline"
            key={`${selected.id}:${selected.role}`}
            onSubmit={(event) => {
              event.preventDefault()
              const role = roleSchema.safeParse(
                new FormData(event.currentTarget).get('role'),
              )
              if (role.success && role.data !== selected.role)
                changeRole(selected, role.data)
            }}
          >
            <label>
              New role
              <select
                name="role"
                defaultValue={selected.role}
                disabled={selectedIsLastAdmin}
              >
                {Object.entries(roleLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <button className="button" disabled={selectedIsLastAdmin}>
              Change role
            </button>
          </form>
          {selectedIsLastAdmin && (
            <p>The merchant must retain an active administrator.</p>
          )}
          <div className="identity-actions">
            {selected.status === 'pending' ? (
              <button
                className="button"
                disabled={busy}
                onClick={() =>
                  void direct(async () => {
                    const result = await post(
                      `users/${selected.id}/invitation`,
                      {},
                      deliverySchema,
                    )
                    delivery(result.delivery, 'Invitation resent.')
                  })
                }
              >
                Resend invitation
              </button>
            ) : (
              <>
                <button
                  className="button"
                  disabled={selectedIsLastAdmin}
                  onClick={() => changeStatus(selected)}
                >
                  {selected.status === 'active'
                    ? 'Disable user'
                    : 'Reactivate user'}
                </button>
                <button className="button" onClick={() => reset(selected)}>
                  Send password reset
                </button>
              </>
            )}
          </div>
        </section>
      )}
      {verify && <StepUp action={verify} onClose={() => setVerify(null)} />}
    </>
  )
}
