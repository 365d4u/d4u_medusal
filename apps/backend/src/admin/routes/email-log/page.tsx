import { Navigate, useLocation } from 'react-router-dom'

export default function EmailLogRedirect() {
  const { search, hash } = useLocation()
  return <Navigate to={`/settings/email-log${search}${hash}`} replace />
}
