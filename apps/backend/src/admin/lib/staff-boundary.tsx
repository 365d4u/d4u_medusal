import {createContext,useContext,useEffect,useState,ReactNode} from 'react'
import {Navigate,useLocation,Link} from 'react-router-dom'
const Access=createContext<any>(null)
function allowed(data:any,path:string){
  if(!data?.grant?.enabled)return false
  if(data.grant.super_admin||path==='/staff-home')return true
  return Array.isArray(data.pages)&&Array.isArray(data.grant.pages)&&data.pages.some((p:any)=>data.grant.pages.includes(p.id)&&Array.isArray(p.paths)&&p.paths.some((prefix:string)=>path===prefix||path.startsWith(prefix+'/')))
}
function defaultLanding(data:any):{path:string;label:string}{
  if(data?.grant?.super_admin)return {path:'/orders',label:'Orders'}
  const granted=Array.isArray(data?.grant?.pages)?data.grant.pages:[]
  const pages=Array.isArray(data?.pages)?data.pages:[]
  for(const page of pages){
    if(granted.includes(page.id)&&Array.isArray(page.paths)){
      const firstPath=page.paths.find((p:any)=>typeof p==='string'&&p.startsWith('/'))
      if(firstPath)return {path:firstPath,label:page.label||page.id}
    }
  }
  return {path:'/billing',label:'Invoices'}
}
export function StaffBoundary({children}:{children:ReactNode}){
  const location=useLocation(),[data,setData]=useState<any>(null),[error,setError]=useState(0)
  useEffect(()=>{let active=true;const refresh=()=>fetch('/admin/staff-access/me',{credentials:'include',cache:'no-store'}).then(async r=>{if(!r.ok)throw r.status;return r.json()}).then(d=>{if(active){setData(d);setError(0)}}).catch(e=>{if(active){setData(null);setError(Number(e)||503)}});refresh();window.addEventListener('focus',refresh);return()=>{active=false;window.removeEventListener('focus',refresh)}},[location.pathname])
  if(error===401)return <Navigate to="/login" replace/>
  if(error)return <div style={{padding:32}}>Backend access has not been allocated or is unavailable. Contact your administrator. <a href="/app/login">Return to sign in</a></div>
  if(!data)return <div style={{padding:32}}>Checking staff access…</div>
  const path=location.pathname.replace(/^\/app(?=\/|$)/,'')||'/'
  const landing=defaultLanding(data)
  if(path==='/'||path==='/staff-home'){
    if(allowed(data,landing.path))return <Navigate to={landing.path} replace/>
    return <div style={{padding:32}}>No backend pages have been assigned to your account. Contact your administrator.</div>
  }
  if(!allowed(data,path)){
    return <div style={{padding:32}}>You have not been assigned this page.{allowed(data,landing.path)?<> <Link to={landing.path}>Go to {landing.label}</Link></>:' Contact your administrator.'}</div>
  }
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
