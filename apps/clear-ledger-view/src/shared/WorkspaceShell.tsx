import { Link, Outlet } from '@tanstack/react-router'
import {
  ArrowDownUp,
  Building2,
  ChevronRight,
  ChevronsUpDown,
  Flag,
  Inbox,
  Landmark,
  Menu,
  Users,
} from 'lucide-react'
import { useState } from 'react'
import { AiBudgetWarning } from '../modules/ai-governance/AiUsage'
import { message, type Session } from '../modules/user-management/api'
import {
  onboardingInviteKey,
  roleLabels,
  useSession,
} from '../modules/user-management/session'
import { DemoToolbar } from './DemoToolbar'

const navSections = [
  {
    label: 'Operations',
    items: [
      { path: '/deposits', label: 'Deposits', icon: Inbox },
      { path: '/reconciliation', label: 'Reconciliation', icon: ArrowDownUp },
      { path: '/recovery', label: 'Recovery', icon: Flag },
    ],
  },
  {
    label: 'Administration',
    items: [
      {
        path: '/merchant-settings',
        label: 'Merchant settings',
        icon: Building2,
      },
      { path: '/team-access', label: 'Team access', icon: Users },
    ],
  },
] as const

export function WorkspaceShell({
  pathname,
  reviewCount,
  user,
}: {
  pathname: string
  reviewCount: number
  user: Session
}) {
  const signOut = useSession((state) => state.signOut)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mobile, setMobile] = useState(false)
  const inviteKey = onboardingInviteKey(user.merchant.id)
  const [dismissedInvite, setDismissedInvite] = useState('')
  const offerInvite =
    user.role === 'admin' &&
    !user.isDemo &&
    dismissedInvite !== inviteKey &&
    sessionStorage.getItem(inviteKey) === 'true'
  function dismissInvite() {
    sessionStorage.removeItem(inviteKey)
    setDismissedInvite(inviteKey)
  }
  const currentSection = navSections.find((section) =>
    section.items.some((item) => item.path === pathname),
  )
  const current = currentSection?.items.find((item) => item.path === pathname)
  const closeMenu = () => setMobile(false)

  return (
    <div className="app">
      {mobile && (
        <button
          className="mobile-overlay"
          aria-label="Close menu"
          onClick={closeMenu}
        />
      )}
      <aside className={`sidebar ${mobile ? 'mobile-open' : ''}`}>
        <Link
          className="brand"
          to="/deposits"
          onClick={closeMenu}
          aria-label="ClearLedger deposits"
        >
          <span className="brand-icon">
            <Landmark size={23} strokeWidth={1.8} />
          </span>
          <span>
            ClearLedger<small>MERCHANT OPERATIONS</small>
          </span>
        </Link>
        <div className="tenant">
          <span className="tenant-icon">
            <Building2 size={17} />
          </span>
          <div>
            <strong>{user.merchant.name}</strong>
            <small>Merchant workspace</small>
          </div>
        </div>
        <nav aria-label="Main menu">
          {navSections.map((section) => (
            <div className="nav-section" key={section.label}>
              <p>{section.label}</p>
              {section.items.map(({ path, label, icon: Icon }) =>
                (path === '/team-access' || path === '/merchant-settings') &&
                (user.role !== 'admin' || user.isDemo) ? (
                  <div
                    className="nav-disabled"
                    key={path}
                    aria-disabled="true"
                    title="Not available in demo"
                  >
                    <Icon size={18} />
                    <span>{label}</span>
                    <small>Not available</small>
                  </div>
                ) : (
                  <Link
                    key={path}
                    to={path}
                    activeOptions={{ exact: true }}
                    onClick={closeMenu}
                  >
                    <Icon size={18} />
                    <span>{label}</span>
                    {path === '/deposits' && reviewCount > 0 && (
                      <span className="nav-count">{reviewCount}</span>
                    )}
                  </Link>
                ),
              )}
            </div>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <details className="profile">
            <summary>
              <span className="profile-avatar">
                {user.isDemo ? 'DE' : user.email.slice(0, 2).toUpperCase()}
              </span>
              <span className="profile-name">
                <strong>{user.isDemo ? 'Demo operator' : user.email}</strong>
                <small>{roleLabels[user.role]}</small>
              </span>
              <ChevronsUpDown size={15} />
            </summary>
            <div className="role-options">
              {!user.isDemo && (
                <>
                  <Link
                    to="/security"
                    onClick={(event) => {
                      const details = event.currentTarget.closest('details')
                      if (details) details.open = false
                      closeMenu()
                    }}
                  >
                    Security settings
                  </Link>
                  <button
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true)
                      setError('')
                      try {
                        await signOut()
                      } catch (failure) {
                        setError(message(failure))
                      } finally {
                        setBusy(false)
                      }
                    }}
                  >
                    Sign out
                  </button>
                </>
              )}
              {user.isDemo && <p>Demo data resets when this session ends.</p>}
              {error && <p role="alert">{error}</p>}
            </div>
          </details>
        </div>
      </aside>
      <div className="min-w-0">
        {user.isDemo && <DemoToolbar />}
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button mobile-menu"
              aria-label="Open menu"
              onClick={() => setMobile(true)}
            >
              <Menu size={22} />
            </button>
            {currentSection && (
              <>
                <span className="breadcrumb-section">
                  {currentSection.label}
                </span>
                <ChevronRight size={14} />
              </>
            )}
            <strong>
              {current?.label ??
                (pathname === '/security'
                  ? 'Security settings'
                  : 'ClearLedger')}
            </strong>
          </div>
        </header>
        <main className="content">
          <AiBudgetWarning />
          {offerInvite && pathname === '/deposits' && (
            <section className="onboarding-invite" aria-label="Workspace setup">
              <strong>Your merchant workspace is ready</strong>
              <div>
                <Link
                  className="button primary"
                  to="/team-access"
                  onClick={dismissInvite}
                >
                  Invite teammates
                </Link>
                <button
                  className="button"
                  type="button"
                  onClick={dismissInvite}
                >
                  Skip for now
                </button>
              </div>
            </section>
          )}
          <Outlet />
        </main>
      </div>
    </div>
  )
}
