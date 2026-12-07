import {Children,cloneElement,isValidElement,useId,useState} from 'react'
import './admin-ui.css'
export async function adminApi(section:string,body?:any){const r=await fetch('/admin/store-management/'+section,{credentials:'include',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});const data=await r.json();if(!r.ok)throw Error(data.message||'Request failed');return data}
export const label=(key:string)=>key.replace(/_/g,' ').replace(/\b\w/g,c=>c.toUpperCase())
export function AdminStyles(){return null}
export function Frame({title,subtitle,children}:any){return <div className="d4u-admin"><header className="d4u-admin-heading"><h1>{title}</h1>{subtitle&&<p>{subtitle}</p>}</header>{children}</div>}
export function Tabs({items,value,onChange,label:ariaLabel='Sections'}:{items:{id:string;label:string}[];value:string;onChange:(id:string)=>void;label?:string}){
 const id=useId()
 return <div role="tablist" aria-label={ariaLabel} className="d4u-tabs">{items.map((item,index)=><button type="button" role="tab" key={item.id} id={`${id}-${item.id}`} aria-selected={value===item.id} tabIndex={value===item.id?0:-1} onClick={()=>onChange(item.id)} onKeyDown={e=>{let target=index;if(e.key==='ArrowRight')target=(index+1)%items.length;else if(e.key==='ArrowLeft')target=(index+items.length-1)%items.length;else if(e.key==='Home')target=0;else if(e.key==='End')target=items.length-1;else return;e.preventDefault();onChange(items[target].id);(e.currentTarget.parentElement?.children[target] as HTMLElement)?.focus()}}>{item.label}</button>)}</div>
}
export function TabPanel({id,active,children}:any){return <section role="tabpanel" aria-label={label(id)} className="d4u-tab-panel" hidden={id!==active}>{children}</section>}
export function FieldRow({title,hint,children}:any){const id=useId();return <label className="form-row"><span id={id}>{title}</span><div>{Children.map(children,child=>isValidElement<any>(child)&&typeof child.type==='string'&&['input','select','textarea'].includes(child.type)?cloneElement(child,{'aria-labelledby':id}):child)}{hint&&<small className="muted">{hint}</small>}</div></label>}
export function SaveBar({busy,dirty,onSave,children,label:text='Save changes'}:any){return <div className="save-bar"><button type={onSave?'button':'submit'} className="primary" disabled={busy} onClick={onSave}>{busy?'Saving…':text}</button>{children}{dirty&&<small>Unsaved changes</small>}</div>}
export function MediaUpload({onChange,video=false}:{onChange:(url:string,type:'video'|'image')=>void;video?:boolean}){
 const [status,setStatus]=useState(''),[error,setError]=useState('')
 return <>
  <input aria-label={video?'Upload video':'Upload media'} type="file" accept={(video?'':'image/jpeg,image/png,image/webp,image/gif,')+'video/mp4,video/quicktime,.mp4,.m4v,.mov'}
   disabled={!!status} onChange={async e=>{
    const input=e.currentTarget,file=input.files?.[0]
    if(!file)return
    input.value=''
    setStatus('Preparing media…')
    setError('')
    try{
     if(file.size>50*1024*1024)throw Error('Maximum size: 50 MB')
     if(video || file.type.startsWith('video/') || /\.(mp4|m4v|mov)$/i.test(file.name)){
      const {uploadR2Video}=await import('../../../../storefront/public/assets/r2-video/upload.js')
      const result=await uploadR2Video(file,{endpoint:'/admin/r2-video-upload',maxBytes:50*1024*1024,onStatus:setStatus})
      onChange(result.url,result.type)
      return
     }
     setStatus('Uploading image…')
     const body=new FormData()
     body.append('files',file)
     const response=await fetch('/admin/uploads',{method:'POST',credentials:'include',body})
     const result=await response.json()
     const url=result.files?.[0]?.url
     if(!response.ok||typeof url!=='string'||!url)throw Error(result.message||'Upload failed')
     onChange(url,'image')
    }catch(e:any){setError(e.message)}finally{setStatus('')}
   }}/>
  {status&&<small role="status">{status}</small>}{error&&<p className="error" role="alert">{error}</p>}
 </>
}
export function Fields({value,onChange,name='Content'}:any){
 if(Array.isArray(value))return <details open={name==='Content'}><summary>{label(name)} ({value.length})</summary>{value.map((item,i)=><details className="array-item" key={i}><summary>{i+1}. {item?.title||item?.name||item?.label||"Item"}</summary><Fields name="Content" value={item} onChange={(v:any)=>onChange(value.map((a,j)=>j===i?v:a))}/><button type="button" disabled={!i} onClick={()=>{const a=[...value];[a[i-1],a[i]]=[a[i],a[i-1]];onChange(a)}}>Move up</button><button type="button" onClick={()=>onChange(value.filter((_,j)=>j!==i))}>Remove</button></details>)}<button type="button" onClick={()=>onChange([...value,value[0]?JSON.parse(JSON.stringify(value[0])):{}])}>Add item</button></details>
 if(value&&typeof value==='object')return <details open={name==='Content'}><summary>{label(name)}</summary>{Object.entries(value).filter(([key])=>!key.startsWith('_')).map(([key,v])=><Fields key={key} name={key} value={v} onChange={(x:any)=>onChange({...value,[key]:x})}/>)}</details>
 if(typeof value==='boolean')return <label><input type="checkbox" checked={value} onChange={e=>onChange(e.target.checked)}/> {label(name)}</label>
 return <FieldRow title={label(name)}>{typeof value==='string'&&value.length>150?<textarea value={value} onChange={e=>onChange(e.target.value)}/>:<input type={typeof value==='number'?'number':'text'} value={value??''} onChange={e=>onChange(typeof value==='number'?Number(e.target.value):e.target.value)}/>} {/(image|video|poster).*url|^(image|video|poster)$/.test(name)&&<MediaUpload video={name.includes('video')} onChange={onChange}/>}</FieldRow>
}
