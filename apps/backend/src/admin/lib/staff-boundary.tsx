import {createContext,useContext,useEffect,useState,ReactNode} from 'react'
import {Navigate,useLocation,Link} from 'react-router-dom'
const Access=createContext<any>(null)
function allowed(data:any,path:string){
  if(!data?.grant?.enabled)return false
  if(data.grant.super_admin||path==='/staff-home')return true
  return data.pages.some((p:any)=>data.grant.pages.includes(p.id)&&p.paths.some((prefix:string)=>path===prefix||path.startsWith(prefix+'/')))
}
export function StaffBoundary({children}:{children:ReactNode}){
  const location=useLocation(),[data,setData]=useState<any>(null),[error,setError]=useState(0)
  useEffect(()=>{let active=true;const refresh=()=>fetch('/admin/staff-access/me',{credentials:'include',cache:'no-store'}).then(async r=>{if(!r.ok)throw r.status;return r.json()}).then(d=>{if(active){setData(d);setError(0)}}).catch(e=>{if(active){setData(null);setError(Number(e)||503)}});refresh();window.addEventListener('focus',refresh);return()=>{active=false;window.removeEventListener('focus',refresh)}},[location.pathname])
  if(error===401)return <Navigate to="/login" replace/>
  if(error)return <div style={{padding:32}}>Backend access has not been allocated or is unavailable. Contact your administrator. <a href="/app/login">Return to sign in</a></div>
  if(!data)return <div style={{padding:32}}>Checking staff access…</div>
  const path=location.pathname.replace(/^\/app(?=\/|$)/,'')||'/'
  if(path==='/'||path==='/staff-home')return <Navigate to={data.grant.super_admin?'/orders':'/billing'} replace/>
  if(!allowed(data,path))return <div style={{padding:32}}>You have not been assigned this page. <Link to="/billing">Go to Invoices</Link></div>
  return <Access.Provider value={data}>{children}</Access.Provider>
}
export function StaffNav({component:Component,...props}:any){
  const access=useContext(Access)
  const hidden=(to:string)=>['/promotions','/campaigns','/price-lists','/staff-home','/order-management','/legacy-orders'].some(p=>to===p||to?.startsWith(p+'/'))
  if(hidden(props.to))return null
  if(!allowed(access,props.to))return null
  return <Component {...props} items={props.items?.filter((item:any)=>!hidden(item.to)&&allowed(access,item.to))}/>
}
export function useStaffAccess(){return useContext(Access)}
