import { StaffBoundary } from '../../lib/staff-boundary'
import PaymentConnections from '../../lib/payment-connections'
import {defineRouteConfig} from '@medusajs/admin-sdk'
import {useEffect,useState} from 'react'
import {adminApi,Fields,Frame,label,Tabs,TabPanel,FieldRow,SaveBar} from '../../lib/management-ui'
export default function SettingsRoute() {
  return <StaffBoundary><Settings /></StaffBoundary>
}

function Settings(){
 const [tab,setTab]=useState('payments'),[settings,setSettings]=useState<any>(),[records,setRecords]=useState<any[]>([]),[selected,setSelected]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[dirty,setDirty]=useState<string[]>([])
 const [loaded,setLoaded]=useState<string[]>([])
 async function load(section:string){try{const d=await adminApi(section);if(section==='payments')setSettings(d.settings);else {setRecords(d.records);setSelected(previous=>previous||d.records[0]?.key||'')}setLoaded(previous=>[...previous,section]);setError('')}catch(e:any){setError(e.message)}}
 useEffect(()=>{load('payments');load('website')},[])
 const changed=(key:string)=>{setDirty(previous=>[...new Set([...previous,key])]);setNotice('')}
 async function save(section:string,body:any,key:string){setBusy(true);setError('');try{await adminApi(section,body);const fresh=await adminApi(section);if(section==='payments')setSettings(fresh.settings);else setRecords(previous=>previous.map(record=>record.key===key?fresh.records.find((r:any)=>r.key===key)||record:record));setDirty(previous=>previous.filter(v=>v!==key));setNotice('Settings saved.')}catch(e:any){setError(e.message)}finally{setBusy(false)}}
 const record=records.find(r=>r.key===selected)
 return <Frame title="Store settings" subtitle="Manage checkout and website content.">
 <Tabs value={tab} onChange={setTab} items={[{id:'payments',label:'Payment methods'},{id:'connections',label:'Payment accounts'},{id:'website',label:'Website content'}]}/>
 {error&&<p className="notice error" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
 <TabPanel id="payments" active={tab}>{settings?<><h2>Checkout payment methods</h2><p className="muted">Enable methods and arrange the order customers see at checkout.</p>
 <fieldset disabled={busy}><div className="scroll"><table><thead><tr><th>Enabled</th><th>Checkout label</th><th>Order</th></tr></thead><tbody>{settings.methods.map((m:any,i:number)=><tr key={m.id}><td><input type="checkbox" aria-label={'Enable '+m.label} checked={m.enabled} onChange={e=>{setSettings({...settings,methods:settings.methods.map((a:any,j:number)=>j===i?{...a,enabled:e.target.checked}:a)});changed('payments')}}/></td><td><input aria-label={m.id+' label'} value={m.label} onChange={e=>{setSettings({...settings,methods:settings.methods.map((a:any,j:number)=>j===i?{...a,label:e.target.value}:a)});changed('payments')}}/>{m.id.includes('applepay')&&<small className="muted" style={{display:'block'}}>Requires an eligible device and a registered domain.</small>}</td><td><button disabled={!i} onClick={()=>{const methods=[...settings.methods];[methods[i-1],methods[i]]=[methods[i],methods[i-1]];setSettings({...settings,methods});changed('payments')}}>Move up</button><button disabled={i===settings.methods.length-1} onClick={()=>{const methods=[...settings.methods];[methods[i+1],methods[i]]=[methods[i],methods[i+1]];setSettings({...settings,methods});changed('payments')}}>Move down</button></td></tr>)}</tbody></table></div>
 <h2>Credit card & Apple Pay limit</h2><FieldRow title="Amount limit"><input type="checkbox" checked={settings.ocean.enabled} onChange={e=>{setSettings({...settings,ocean:{...settings.ocean,enabled:e.target.checked}});changed('payments')}}/> Apply the limit at checkout</FieldRow><FieldRow title="Limit (USD)" hint="Credit card and Apple Pay are unavailable at or above this amount."><input type="number" min="0.01" step="0.01" value={settings.ocean.threshold} onChange={e=>{setSettings({...settings,ocean:{...settings.ocean,threshold:Number(e.target.value)}});changed('payments')}}/></FieldRow>
 <SaveBar busy={busy} dirty={dirty.includes('payments')} onSave={()=>save('payments',settings,'payments')}/></fieldset></>:<p>{loaded.includes('payments')?'No payment settings.':'Loading payment settings…'}</p>}</TabPanel>
 <TabPanel id="connections" active={tab}><PaymentConnections/></TabPanel>
 <TabPanel id="website" active={tab}>{records.length?<div className="settings-split"><nav aria-label="Website sections" className="settings-menu">{records.map(r=><button key={r.key} aria-current={selected===r.key} onClick={()=>setSelected(r.key)}>{label(r.key)}{dirty.includes(r.key)?' *':''}</button>)}</nav><section style={{minWidth:0}}>{record&&<><h2>{label(record.key)}</h2><fieldset disabled={busy}><Fields key={record.key} value={record.value} onChange={(value:any)=>{setRecords(previous=>previous.map(r=>r.key===record.key?{...r,value}:r));changed(record.key)}}/><SaveBar busy={busy} dirty={dirty.includes(record.key)} onSave={()=>save('website',{key:record.key,value:record.value,revision:record.version},record.key)}/></fieldset></>}</section></div>:<p>{loaded.includes('website')?'No website content.':'Loading website content…'}</p>}</TabPanel>
 </Frame>
}
export const config=defineRouteConfig({label:'Store settings'})
