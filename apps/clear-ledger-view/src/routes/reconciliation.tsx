import { createFileRoute } from '@tanstack/react-router'
import { Reconciliation } from '../modules/deposit/Reconciliation'

export const Route = createFileRoute('/reconciliation')({
  component: Reconciliation,
})
