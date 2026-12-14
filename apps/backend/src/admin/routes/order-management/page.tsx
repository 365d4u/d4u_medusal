import { Navigate, useLocation } from 'react-router-dom'

export default function PreviousOrderManagement() {
  const { search } = useLocation()
  return <Navigate to={'/order-center' + search} replace />
}
