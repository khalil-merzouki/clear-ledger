import { createFileRoute } from '@tanstack/react-router'
import { PasswordLink } from '../modules/user-management/AuthPages'

export const Route = createFileRoute('/recover-signup')({
  component: () => <PasswordLink kind="signup-recovery" />,
})
