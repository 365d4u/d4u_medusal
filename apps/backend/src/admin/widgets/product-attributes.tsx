import {defineWidgetConfig} from '@medusajs/admin-sdk'
import {useEffect,useState} from 'react'
import {adminApi,Frame,MediaUpload,label,FieldRow,SaveBar,Tabs,TabPanel} from '../lib/management-ui'
export default function ProductAttributes({data}:any){
 const [tab,setTab]=useState('descriptions'),[dirty,setDirty]=useState(false)
 const [value,setValue]=useState<any>(),[message,setMessage]=useState(''),[busy,setBusy]=useState(false)
 const text=['specifications','short_description','personal_summary','checkout_summary','cd_no'],flags=['is_semi','is_ready_to_ship','semi_deposit','full_payment_only','show_on_checkout']
 useEffect(()=>{if(data?.id)adminApi('product-attributes?id='+encodeURIComponent(data.id)).then(d=>{const attrs=d.attributes||{};const fullPaymentOnly=attrs.semi_full_payment_only!==undefined?Boolean(attrs.semi_full_payment_only):Boolean(attrs.full_payment_only);setValue({...Object.fromEntries(text.map(k=>[k,''])),...Object.fromEntries(flags.map(k=>[k,false])),sort:0,video:'',...attrs,full_payment_only:fullPaymentOnly,semi_full_payment_only:fullPaymentOnly})}).catch(e=>setMessage(e.message))},[data?.id])
 const update=(key:string,next:any)=>{setValue(key==='full_payment_only'?{...value,full_payment_only:Boolean(next),semi_full_payment_only:Boolean(next)}:{...value,[key]:next});setDirty(true);setMessage('')}
 return <Frame title="365D content"><Tabs value={tab} onChange={setTab} items={[{id:'descriptions',label:'Descriptions'},{id:'selling',label:'Selling options'},{id:'video',label:'Video'}]}/><p className="notice" role="status">{message}</p>{value&&<fieldset disabled={busy}>
 <TabPanel id="descriptions" active={tab}>{text.map(k=><FieldRow key={k} title={label(k)}>{k==='cd_no'?<input value={value[k]} onChange={e=>update(k,e.target.value)}/>:<textarea rows={k==='specifications'?5:3} value={value[k]} onChange={e=>update(k,e.target.value)}/>}</FieldRow>)}</TabPanel>
 <TabPanel id="selling" active={tab}>{flags.map(k=><FieldRow key={k} title={label(k)}><input type="checkbox" checked={!!value[k]} onChange={e=>update(k,e.target.checked)}/></FieldRow>)}<FieldRow title="Sort order"><input type="number" value={value.sort} onChange={e=>update('sort',Number(e.target.value))}/></FieldRow></TabPanel>
 <TabPanel id="video" active={tab}><FieldRow title="Product video URL"><input value={value.video||''} onChange={e=>update('video',e.target.value)}/></FieldRow><FieldRow title="Upload video"><MediaUpload video onChange={(url:string)=>update('video',url)}/></FieldRow></TabPanel>
 <SaveBar busy={busy} dirty={dirty} onSave={async()=>{setBusy(true);try{await adminApi('product-attributes',{id:data.id,attributes:value});setDirty(false);setMessage('Product content saved.')}catch(e:any){setMessage(e.message)}finally{setBusy(false)}}}><a className="action" href={'/app/product-reviews?product_id='+encodeURIComponent(data.metadata?.legacy?.id||data.id)}>Product comments</a></SaveBar></fieldset>}</Frame>
}
export const config=defineWidgetConfig({zone:'product.details.after'})
