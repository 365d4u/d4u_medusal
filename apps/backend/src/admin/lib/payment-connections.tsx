import { useEffect, useState } from 'react'
import { adminApi, FieldRow, SaveBar } from './management-ui'

export default function PaymentConnections() {
  const [provider,setProvider]=useState('paypal'),[dirty,setDirty]=useState(false)
  const [data, setData] = useState<any>(), [form, setForm] = useState<any>()
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const reset = (connections: any) => setForm({ ...connections, paypal: { ...connections.paypal, client_secret: '' }, ocean: { ...connections.ocean, secure_code: '' }, applepay: { ...connections.applepay, secure_code: '' } })
  async function load() {
    setBusy(true); setError(''); setNotice('')
    try { const result = await adminApi('payment-connections'); setData(result); reset(result.connections); setDirty(false) }
    catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }
  useEffect(() => { load() }, [])
  function change(group: string, key: string, value: any) {
    setForm((previous: any) => ({ ...previous, [group]: { ...previous[group], [key]: value } })); setNotice(''); setDirty(true)
  }
  async function save(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setNotice('')
    try {
      const result = await adminApi('payment-connections', form)
      setData((previous: any) => ({ ...previous, connections: result.connections })); reset(result.connections)
      setDirty(false); setNotice('Payment accounts saved. New payments use the updated configuration.')
    } catch (e: any) { setError(e.message) } finally { setBusy(false) }
  }
  function field(group: string, key: string, title: string, secret = false, required = false) {
    const saved = !!data.connections[group][key + '_configured']
    return <FieldRow title={title+(required?' *':'')} hint={secret?'Leave blank to keep the saved secret.':undefined}><input style={{width:'100%'}} type={secret?'password':'text'} value={form[group][key]} onChange={e=>change(group,key,e.target.value)} autoComplete={secret?'new-password':'off'} spellCheck={false} required={required&&form[group].enabled&&(!secret||!saved)} maxLength={8192} placeholder={secret?(saved?'Configured — leave blank to keep':'Not configured'):undefined}/></FieldRow>
  }
  function enabled(group:string,title:string){return <FieldRow title="Connection"><input type="checkbox" checked={form[group].enabled} onChange={e=>change(group,'enabled',e.target.checked)}/> Enable {title}</FieldRow>}
  function environment(group:string){return <FieldRow title="Environment"><select value={form[group].environment} onChange={e=>change(group,'environment',e.target.value)}><option value="sandbox">Sandbox / Test</option><option value="production">Live / Production</option></select></FieldRow>}
  return <section aria-label="Payment accounts">
    {error&&<p role="alert" className="notice error">{error}</p>}{notice&&<p role="status" className="notice">{notice}</p>}
    {!form?<p>{busy?'Loading accounts…':<button onClick={load}>Retry</button>}</p>:<form onSubmit={save}>
      {!data.can_edit&&<p className="notice">Read only. An administrator can update these accounts.</p>}
      <div className="settings-split"><nav aria-label="Payment providers" className="settings-menu">{[{id:'paypal',label:'PayPal'},{id:'ocean',label:'Credit card'},{id:'applepay',label:'Apple Pay'}].map(item=><button type="button" key={item.id} aria-current={provider===item.id} onClick={()=>setProvider(item.id)}>{item.label}</button>)}</nav>
      <section style={{minWidth:0}}><fieldset disabled={busy||!data.can_edit}>
        {provider==='paypal'&&<><h2>PayPal</h2>{enabled('paypal','PayPal')}{environment('paypal')}{field('paypal','app_name','App name / note')}{field('paypal','client_id','Client ID',false,true)}{field('paypal','client_secret','Client Secret',true,true)}{field('paypal','webhook_id','Webhook ID',false,true)}<p className="muted">Use a Client ID, secret and webhook from the same REST App and environment.</p></>}
        {provider==='ocean'&&<><h2>Oceanpayment · Credit card</h2>{enabled('ocean','credit card payments')}{environment('ocean')}{field('ocean','account','Merchant account',false,true)}{field('ocean','terminal','Terminal',false,true)}{field('ocean','secure_code','Secure Code',true,true)}{field('ocean','public_key','Public Key (optional)')}</>}
        {provider==='applepay'&&<><h2>Apple Pay</h2>{enabled('applepay','Apple Pay')}<p className="muted">Uses the credit card merchant account and environment, with a separate terminal and secret.</p><FieldRow title="Merchant account"><input readOnly value={form.ocean.account||'Not configured'}/></FieldRow><FieldRow title="Environment"><input readOnly value={form.ocean.environment==='production'?'Live / Production':'Sandbox / Test'}/></FieldRow>{field('applepay','terminal','Apple Pay terminal',false,true)}{field('applepay','secure_code','Secure Code',true,true)}<p className="muted">Register the website domain with Oceanpayment before enabling Apple Pay.</p></>}
        <SaveBar busy={busy} dirty={dirty} label="Save payment accounts"><button type="button" onClick={()=>{reset(data.connections);setDirty(false);setError('');setNotice('Unsaved changes discarded.')}}>Discard changes</button></SaveBar>
      </fieldset>
      <details><summary>Webhooks & setup notes</summary><p className="muted">After switching apps or environments, retain the old credentials and callbacks to process existing payments. Payment providers must also be linked under Settings → Regions.</p><FieldRow title="PayPal webhook" hint="Subscribe to PAYMENT.CAPTURE.COMPLETED."><input readOnly value={data.webhooks.paypal}/></FieldRow><FieldRow title="Oceanpayment callback"><input readOnly value={data.webhooks.ocean}/></FieldRow><FieldRow title="Website URL"><input readOnly value={data.storefront_url}/></FieldRow></details>
      </section></div>
    </form>}
  </section>
}
