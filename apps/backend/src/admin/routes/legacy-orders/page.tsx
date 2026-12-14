import { Navigate, useLocation } from 'react-router-dom'
import { StaffBoundary } from '../../lib/staff-boundary'

export default function PreviousLegacyOrders() {
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  params.set('view', 'legacy')
  params.set('source', 'wordpress')
  const id = params.get('id')
  if (id && !id.startsWith('legacy:')) params.set('id', 'legacy:' + id)
  return (
    <StaffBoundary>
      <Navigate to={'/order-center?' + params} replace />
    </StaffBoundary>
  )
}
