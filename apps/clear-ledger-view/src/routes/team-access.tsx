import { createFileRoute } from '@tanstack/react-router'
import { TeamAccess } from '../modules/user-management/TeamAccess'

export const Route = createFileRoute('/team-access')({ component: TeamAccess })
