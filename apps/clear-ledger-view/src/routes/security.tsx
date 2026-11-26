import { createFileRoute } from '@tanstack/react-router'
import { AccountSecurity } from '../modules/user-management/AccountSecurity'

export const Route = createFileRoute('/security')({
  component: AccountSecurity,
})
