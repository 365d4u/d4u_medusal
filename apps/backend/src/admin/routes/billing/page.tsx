import {defineRouteConfig} from '@medusajs/admin-sdk'
export default function Billing(){return <iframe title="Invoices" src="/invoices/new/?admin=1" style={{width:'100%',height:'calc(100vh - 115px)',minHeight:650,border:0,borderRadius:12}}/>}
export const config=defineRouteConfig({label:'Invoices'})
