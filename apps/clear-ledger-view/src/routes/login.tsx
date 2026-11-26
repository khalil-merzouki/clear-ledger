import { createFileRoute } from '@tanstack/react-router'
import { Login } from '../modules/user-management/AuthPages'

export const Route = createFileRoute('/login')({ component: Login })
