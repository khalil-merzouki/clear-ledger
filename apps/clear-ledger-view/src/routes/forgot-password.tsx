import { createFileRoute } from '@tanstack/react-router'
import { ForgotPassword } from '../modules/user-management/AuthPages'

export const Route = createFileRoute('/forgot-password')({
  component: ForgotPassword,
})
