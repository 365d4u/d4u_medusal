import {FormEvent, useEffect, useRef, useState} from 'react'
import {FieldRow, Frame} from './management-ui'
import {useStaffAccess} from './staff-boundary'

type Choice = {id:string; label:string}
type Draft = {
  title:string; status:string; description:string; subtitle:string; handle:string;
  material:string; discountable:boolean; type_id:string; collection_id:string;
  categories:Choice[]; tags:Choice[];
}
const choice = (item:any):Choice => ({id:item.id, label:item.name || item.title || item.value || item.id})
function fromProduct(product:any):Draft {
  return {
    title:product.title || '', status:product.status || 'draft', description:product.description || '',
    subtitle:product.subtitle || '', handle:product.handle || '', material:product.material || '',
    discountable:!!product.discountable, type_id:product.type_id || product.type?.id || '',
    collection_id:product.collection_id || product.collection?.id || '',
    categories:(product.categories || []).map(choice), tags:(product.tags || []).map(choice),
  }
}
const equal = (a:unknown,b:unknown) => JSON.stringify(a) === JSON.stringify(b)

// Search and pagination keep large catalogs usable without loading every tag.
function ReferencePicker({title,endpoint,resultKey,value,onChange,multiple=false,initial=[]}:any) {
  const [search,setSearch]=useState(''), [page,setPage]=useState(0), [retry,setRetry]=useState(0)
  const [items,setItems]=useState<Choice[]>([]), [count,setCount]=useState(0), [loading,setLoading]=useState(false), [error,setError]=useState('')
  const labels=useRef(new Map<string,string>(initial.map((c:Choice)=>[c.id,c.label])))
  const selected:Choice[]=multiple ? value : value ? [{id:value,label:labels.current.get(value) || value}] : []
  useEffect(()=>{
    const controller=new AbortController()
    setLoading(true);setError('')
    const timer=setTimeout(async()=>{
      try {
        const query=new URLSearchParams({limit:'30',offset:String(page*30)})
        if(search.trim())query.set('q',search.trim())
        const response=await fetch(`/admin/${endpoint}?${query}`,{credentials:'include',signal:controller.signal})
        const body=await response.json()
        if(!response.ok)throw Error(body.message || 'Unable to load options')
        if(controller.signal.aborted)return
        const next:Choice[]=body[resultKey].map(choice)
        next.forEach(item=>labels.current.set(item.id,item.label))
        setItems(previous=>page?[...new Map([...previous,...next].map(c=>[c.id,c])).values()]:next)
        setCount(body.count ?? next.length)
      }catch(e:any){if(!controller.signal.aborted)setError(e.message)}
      finally{if(!controller.signal.aborted)setLoading(false)}
    },search?200:0)
    return()=>{clearTimeout(timer);controller.abort()}
  },[endpoint,resultKey,search,page,retry])
  const choices=[...new Map([...selected,...items].map(c=>[c.id,c])).values()]
  return <div className="d4u-reference"><h3>{title}</h3>
    <input type="search" aria-label={`Search ${title.toLowerCase()}`} placeholder={`Search ${title.toLowerCase()}…`} value={search} onChange={e=>{setSearch(e.target.value);setPage(0);setItems([])}}/>
    {multiple ? <>
      {selected.length>0&&<div className="d4u-selected">{selected.map(item=><button type="button" key={item.id} aria-label={`Remove ${item.label} from ${title.toLowerCase()}`} onClick={()=>onChange(value.filter((c:Choice)=>c.id!==item.id))}>{item.label} <span aria-hidden="true">×</span></button>)}</div>}
      <div className="d4u-choice-list" role="group" aria-label={title}>
        {choices.map(item=><label key={item.id}><input type="checkbox" checked={selected.some(c=>c.id===item.id)} onChange={e=>onChange(e.target.checked?[...selected,item]:selected.filter(c=>c.id!==item.id))}/>{item.label}</label>)}
        {!loading&&!choices.length&&!error&&<p className="muted">No matches.</p>}
      </div>
    </> : <select aria-label={title} value={value} onChange={e=>onChange(e.target.value)}><option value="">None</option>{choices.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}</select>}
    {loading&&<small className="muted" role="status">Loading…</small>}
    {error&&<p className="error" role="alert">{error} <button type="button" onClick={()=>setRetry(v=>v+1)}>Retry</button></p>}
    {!loading&&items.length<count&&<button type="button" onClick={()=>setPage(p=>p+1)}>Load more</button>}
  </div>
}

export default function ProductGeneralEditor({product,updateProduct}:any) {
  const access=useStaffAccess(),canEdit=!!access?.grant?.super_admin
  const [draft,setDraft]=useState<Draft>(()=>fromProduct(product)),[baseline,setBaseline]=useState<Draft>(()=>fromProduct(product))
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const saving=useRef(false),formRef=useRef<HTMLFormElement>(null)
  const dirty=!equal(draft,baseline)
  useEffect(()=>{
    if(!dirty&&!busy){const next=fromProduct(product);setDraft(next);setBaseline(next)}
  },[product,busy])
  useEffect(()=>{
    if(!dirty)return
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=''}
    window.addEventListener('beforeunload',warn)
    return()=>window.removeEventListener('beforeunload',warn)
  },[dirty])
  const update=<K extends keyof Draft>(key:K,value:Draft[K])=>{setDraft(previous=>({...previous,[key]:value}));setNotice('');setError('')}
  async function save(event:FormEvent) {
    event.preventDefault()
    if(!canEdit || saving.current || !dirty)return
    if(!draft.title.trim() || !draft.handle.trim()){setError('Title and handle are required.');return}
    if(draft.handle.includes('/') || /\s/.test(draft.handle)){setError('Use a handle without spaces or slashes.');return}
    saving.current=true;setBusy(true);setError('');setNotice('')
    const submitted={...draft,title:draft.title.trim(),handle:draft.handle.trim()}
    const payload:Record<string,any>={}
    // Send only changed fields. Never replace metadata, prices or unrelated data.
    for(const key of Object.keys(submitted) as (keyof Draft)[]) {
      if(equal(submitted[key],baseline[key]))continue
      if(key==='categories'||key==='tags')payload[key]=submitted[key].map(({id})=>({id}))
      else if(['description','subtitle','material','type_id','collection_id'].includes(key))payload[key]=submitted[key] || null
      else payload[key]=submitted[key]
    }
    try {
      await updateProduct(payload)
      setDraft(submitted);setBaseline(submitted);setNotice('Product saved.')
    }catch(e:any){setError(e.message || 'Unable to save this product. Your changes are still here.')}
    finally{saving.current=false;setBusy(false)}
  }
  return <Frame title="Product details" subtitle="Edit the fields below, then save your changes.">
    <form ref={formRef} onSubmit={save} onKeyDown={e=>{if((e.ctrlKey||e.metaKey)&&e.key==='s'){e.preventDefault();formRef.current?.requestSubmit()}}}>
      {!canEdit&&<p className="notice">Read only. An administrator can edit this product.</p>}
      {error&&<p className="notice error" role="alert">{error}</p>}{notice&&<p className="notice" role="status">{notice}</p>}
      <fieldset disabled={busy||!canEdit}>
        <div className="d4u-general-columns"><section className="d4u-general-fields" aria-label="Product details">
          <FieldRow title="Title"><input required value={draft.title} onChange={e=>update('title',e.target.value)}/></FieldRow>
          <FieldRow title="Description"><textarea rows={12} value={draft.description} onChange={e=>update('description',e.target.value)}/></FieldRow>
          <FieldRow title="Subtitle"><input value={draft.subtitle} onChange={e=>update('subtitle',e.target.value)}/></FieldRow>
          <FieldRow title="Handle" hint="The product URL name, without slashes."><input required spellCheck={false} value={draft.handle} onChange={e=>update('handle',e.target.value)}/></FieldRow>
          <FieldRow title="Material"><input value={draft.material} onChange={e=>update('material',e.target.value)}/></FieldRow>
          <FieldRow title="Allow discounts"><input type="checkbox" checked={draft.discountable} onChange={e=>update('discountable',e.target.checked)}/> Allow discounts on this product</FieldRow>
        </section><aside className="d4u-general-organize" aria-label="Organize product">
          <FieldRow title="Status"><select value={draft.status} onChange={e=>update('status',e.target.value)}>{['draft','published','proposed','rejected'].map(status=><option key={status} value={status}>{status[0].toUpperCase()+status.slice(1)}</option>)}</select></FieldRow>
          <ReferencePicker title="Categories" endpoint="product-categories" resultKey="product_categories" multiple value={draft.categories} onChange={(value:Choice[])=>update('categories',value)}/>
          <ReferencePicker title="Tags" endpoint="product-tags" resultKey="product_tags" multiple value={draft.tags} onChange={(value:Choice[])=>update('tags',value)}/>
          <ReferencePicker title="Type" endpoint="product-types" resultKey="product_types" value={draft.type_id} initial={product.type?[choice(product.type)]:[]} onChange={(value:string)=>update('type_id',value)}/>
          <ReferencePicker title="Collection" endpoint="collections" resultKey="collections" value={draft.collection_id} initial={product.collection?[choice(product.collection)]:[]} onChange={(value:string)=>update('collection_id',value)}/>
        </aside></div>
        <div className="save-bar"><button className="primary" type="submit" disabled={busy||!dirty}>{busy?'Saving…':'Save changes'}</button><button type="button" disabled={busy||!dirty} onClick={()=>{const next=fromProduct(product);setDraft(next);setBaseline(next);setError('');setNotice('')}}>Discard changes</button><small role="status">{dirty?'Unsaved changes':'All changes saved'}</small></div>
      </fieldset>
    </form>
  </Frame>
}
