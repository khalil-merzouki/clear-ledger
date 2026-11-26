import { ShieldCheck } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSession } from '../modules/user-management/session'

export function AdminPreview({ children }: { children: ReactNode }) {
  const role = useSession((state) => state.user?.role)
  if (role !== 'admin')
    return (
      <div className="admin-preview empty">
        <span>
          <ShieldCheck size={25} />
        </span>
        <h3>Admin access required</h3>
        <p>Only administrators can view merchant settings.</p>
      </div>
    )

  return children
}
