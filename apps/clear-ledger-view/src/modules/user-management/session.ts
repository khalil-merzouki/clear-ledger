import { create } from 'zustand'
import { ApiError, api, post, sessionSchema, type Session } from './api'

type SessionState = {
  user: Session | null
  status: 'loading' | 'ready' | 'error'
  refresh: () => Promise<Session | null>
  signOut: () => Promise<void>
  setUser: (user: Session) => void
  clearUser: () => void
}

let generation = 0

export const useSession = create<SessionState>((set) => ({
  user: null,
  status: 'loading',
  refresh: async () => {
    const request = ++generation
    try {
      const user = await api('auth/session', { schema: sessionSchema })
      if (request === generation) set({ user, status: 'ready' })
      return user
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        if (request === generation) set({ user: null, status: 'ready' })
        return null
      }
      if (request === generation) set({ status: 'error' })
      return null
    }
  },
  signOut: async () => {
    await post('auth/logout', {})
    generation++
    set({ user: null, status: 'ready' })
  },
  setUser: (user) => set({ user, status: 'ready' }),
  clearUser: () => set({ user: null, status: 'ready' }),
}))

export const roleLabels = {
  agent: 'Agent',
  supervisor: 'Supervisor',
  admin: 'Admin',
} as const

export const onboardingInviteKey = (merchantId: string) =>
  'clearledger_invite_team_' + merchantId
