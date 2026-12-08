import { createFileRoute } from '@tanstack/react-router'
import { MerchantSetup } from '../modules/user-management/Onboarding'

export const Route = createFileRoute('/merchant-setup')({
  component: MerchantSetup,
})
