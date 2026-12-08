import { createFileRoute } from '@tanstack/react-router'
import { Signup } from '../modules/user-management/Onboarding'

export const Route = createFileRoute('/signup')({ component: Signup })
