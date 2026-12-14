import { Navigate, useLocation } from 'react-router-dom'

export default function StoreSettingsRedirect() {
  const { search, hash } = useLocation()
  return <Navigate to={`/settings/store-settings${search}${hash}`} replace />
}
