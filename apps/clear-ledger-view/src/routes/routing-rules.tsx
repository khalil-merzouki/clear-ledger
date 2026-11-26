import { createFileRoute } from '@tanstack/react-router'
import { MerchantSettings } from '../modules/merchant-configuration/MerchantSettings'

export const Route = createFileRoute('/routing-rules')({
  component: () => <MerchantSettings routing />,
})
