import { defineWidgetConfig } from '@medusajs/admin-sdk'
import { useEffect,useState } from 'react'
const FeishuLogin=()=>{
 const [enabled,setEnabled]=useState(false)
 useEffect(()=>{fetch('/api/staff/feishu/config').then(r=>r.json()).then(c=>setEnabled(c.enabled===true)).catch(()=>{})},[])
 return enabled?<div>{new URLSearchParams(location.search).has('sso_error')&&<p role="alert" className="mb-3 text-sm">Feishu sign-in could not be completed. Please try again from the Feishu application.</p>}<p className="mb-3 text-sm">Sign in with Feishu to create and view invoices. No account assignment is required.</p><a href="/api/staff/feishu/start?target=admin" className="bg-ui-bg-base border-ui-border-base text-ui-fg-base block rounded-md border px-3 py-2 text-center text-sm">Sign in with Feishu</a></div>:null
}
export const config=defineWidgetConfig({zone:'login.before'})
export default FeishuLogin
