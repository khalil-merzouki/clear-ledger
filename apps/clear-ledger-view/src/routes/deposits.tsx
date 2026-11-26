import { createFileRoute } from '@tanstack/react-router'
import { DepositWorkspace } from '../modules/deposit/DepositWorkspace'

export const Route = createFileRoute('/deposits')({
  component: () => <DepositWorkspace page="deposits" />,
})
