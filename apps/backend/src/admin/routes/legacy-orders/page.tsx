import {Navigate,useLocation} from 'react-router-dom'
export default function PreviousLegacyOrders(){const {search}=useLocation(),params=new URLSearchParams(search);params.set('source','wordpress');const id=params.get('id');if(id&&!id.startsWith('legacy:'))params.set('id','legacy:'+id);return <Navigate to={'/orders?'+params} replace/>}
