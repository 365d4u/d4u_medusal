import { Navigate, useLocation } from 'react-router-dom'

export default function StaffAccessRedirect() {
  const { search, hash } = useLocation()
  return <Navigate to={`/settings/staff-access${search}${hash}`} replace />
}
