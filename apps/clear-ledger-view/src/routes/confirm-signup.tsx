import { createFileRoute } from '@tanstack/react-router'
import { ConfirmSignup } from '../modules/user-management/Onboarding'

export const Route = createFileRoute('/confirm-signup')({
  component: ConfirmSignup,
})
