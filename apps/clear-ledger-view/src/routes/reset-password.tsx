import { createFileRoute } from '@tanstack/react-router'
import { PasswordLink } from '../modules/user-management/AuthPages'

export const Route = createFileRoute('/reset-password')({
  component: () => <PasswordLink kind="reset" />,
})
