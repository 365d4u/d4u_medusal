import {Navigate} from 'react-router-dom'
import {useStaffAccess} from '../../lib/staff-boundary'
export default function PreviousStaffHome(){const access=useStaffAccess();return <Navigate to={access?.grant.super_admin?'/orders':'/billing'} replace/>}
