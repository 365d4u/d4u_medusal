import { Navigate } from 'react-router-dom'

export default function Invoices() {
  return <Navigate to="/order-center?order_kind=invoice" replace />
}
