import {
  createRootRoute,
  Navigate,
  Outlet,
  useLocation,
} from '@tanstack/react-router'
import { useEffect } from 'react'
import { AiUsageProvider } from '../modules/ai-governance/AiUsage'
import { useDepositUpdates } from '../modules/deposit/deposit-store'
import { AuthCard } from '../modules/user-management/AuthPages'
import type { Session } from '../modules/user-management/api'
import { useSession } from '../modules/user-management/session'
import { WorkspaceShell } from '../shared/WorkspaceShell'

export const Route = createRootRoute({ component: Root })
const publicPaths = new Set([
  '/',
  '/demo',
  '/login',
  '/signup',
  '/confirm-signup',
  '/merchant-setup',
  '/recover-signup',
  '/activate',
  '/forgot-password',
  '/reset-password',
])

function Root() {
  const pathname = useLocation({ select: (location) => location.pathname })
  const { user, status, refresh } = useSession()
  const publicPage = publicPaths.has(pathname)

  useEffect(() => {
    if (publicPage) return
    void refresh()
    const onFocus = () => void refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [pathname, publicPage, refresh])

  if (publicPage) return <Outlet />
  if (status === 'loading')
    return (
      <AuthCard title="ClearLedger">
        <p role="status">Checking your session…</p>
      </AuthCard>
    )
  if (status === 'error')
    return (
      <AuthCard title="Connection unavailable">
        <p role="alert">ClearLedger could not check your session.</p>
        <button className="button primary" onClick={() => void refresh()}>
          Retry
        </button>
      </AuthCard>
    )
  if (!user)
    return (
      <Navigate
        to={
          typeof window !== 'undefined' &&
          window.sessionStorage.getItem('clearledger_demo_mode') === 'true'
            ? '/demo'
            : '/login'
        }
        replace
      />
    )
  if (
    user.isDemo &&
    ['/merchant-settings', '/team-access', '/security'].includes(pathname)
  )
    return <Navigate to="/deposits" replace />
  return <TenantWorkspace pathname={pathname} user={user} />
}

function TenantWorkspace({
  pathname,
  user,
}: {
  pathname: string
  user: Session
}) {
  const reviewCount = useDepositUpdates((state) => state.reviewCount)
  useEffect(() => {
    if (user.isDemo) return
    const updates = useDepositUpdates.getState()
    updates.setCount(0)
    let stream: EventSource | undefined
    let disposed = false
    function connect() {
      if (disposed) return
      stream = new EventSource('/api/operations/deposit-events')
      stream.addEventListener('revision', updates.invalidate)
      stream.addEventListener('expired', () => {
        stream?.close()
        void useSession
          .getState()
          .refresh()
          .then((current) => {
            if (current) connect()
          })
      })
    }
    connect()
    return () => {
      disposed = true
      stream?.close()
    }
  }, [user.isDemo, user.merchant.id])
  return (
    <AiUsageProvider key={`${user.id}:${user.merchant.id}`} role={user.role}>
      <WorkspaceShell
        pathname={pathname}
        user={user}
        reviewCount={reviewCount}
      />
    </AiUsageProvider>
  )
}
