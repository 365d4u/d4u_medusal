// The feed indexes distinct designs. Only a product owns selections, purchases and discussions.
const art21={}
function viewKeys21(id){
 if(id==='notes')return reviewNotes21.map((_,i)=>'note'+(i+1))
 const row=media[id]
 if(!row)return ['photo']
 const keys=['photo']
 if(row.video)keys.push('video')
 for(let i=1;i<row.images.length;i++)keys.push('photo'+(i+1))
 if(id==='h23')keys.push('sketch','study')
 for(const key of Object.keys(mockViews22[id]||{}))if(!keys.includes(key))keys.push(key)
 return keys
}
function viewSrc21(id,key='photo'){
 if(id==='notes'){
  const note=reviewNotes21[Number(key[4])-1]||reviewNotes21[0]
  return key.endsWith('b')&&note.extraSrc?note.extraSrc:note.src
 }
 if(mock22(id,key))return A[id+'-'+key]
 if((key==='sketch'||key==='study')&&id==='h23'){
  if(!art21[key]){
   const svg=rStudy(key==='study').replace('width="100%" height="100%"','width="720" height="620"')
   art21[key]='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg).replaceAll("'",'%27')
  }
  return art21[key]
 }
 if(key==='video'&&id==='h23')return A['h23-photo4']||A.h23
 if(key==='video'&&id==='h21')return A['h21-photo4']||A.h21
 if(/^photo\d+$/.test(key))return A[id+'-'+key]||media[id]?.images[Number(key.slice(5))-1]||A[id]
 return A[id]
}
function label21(id,key){
 if(mock22(id,key))return mock22(id,key)+' · AI preview'
 if(key==='sketch')return 'Design illustration · Demo'
 if(key==='study')return '3D illustration · Demo'
 if(key==='video')return 'Product video'
 if(id==='h6'&&key==='photo2')return 'Chain not included'
 if(detail23[id]?.[key])return detail23[id][key]
 if((id==='h23'&&key==='photo3')||(['h24','h43'].includes(id)&&key==='photo2'))return 'Fit reference'
 if(['h19','h39'].includes(id)&&key==='photo2')return 'Close-up'
 if(id==='r9'&&key==='photo3')return 'Side view'
 if(id==='h19'&&key==='photo')return 'Fit reference'
 if(id==='h48'&&key==='photo')return 'In hand'
 if(key==='photo')return id==='h23'?'Finished pendant':'Studio photo'
 return 'Photo '+key.slice(5)
}
function frame21(id,hash){
 const keys=viewKeys21(id)
 const requested=new URLSearchParams((hash||'').split('?')[1]).get('view')
 const n=keys.indexOf(id==='notes'?requested?.replace(/b$/,''):requested)
 return n>=0?n:Math.max(0,keys.indexOf('photo'))
}
function currentKey21(){
 return viewer?viewKeys21(viewer.ids[viewer.index])[viewer.frame]:'photo'
}
function withView21(base,key=currentKey21()){
 return !key||['photo','note1'].includes(key)?base:base+(base.includes('?')?'&':'?')+'view='+key
}
function shot21(p){
 if(!viewer?.ids||page?.id!==p.id||viewer.orders||viewer.review)return A[p.id]
 return viewSrc21(p.id,currentKey21())
}
function entryURL21(id,frame,extra=false,mixed=false){
 if(id==='notes'){
  const url=withView21('#reviews/notes',viewKeys21(id)[frame]+(extra?'b':''))
  return mixed?url+(url.includes('?')?'&':'?')+'channel=for-you':url
 }
 if(!item(id))return '#orders/'+id+(mixed?'?channel=for-you':'')
 return withView21('#watch/'+id+tierSuffix14(item(id),''),viewKeys21(id)[frame])
}
function homeScope21(){
 // Homepage cards and horizontal rails keep their own order. The full-screen
 // sequence includes client work sooner and leaves more room between later inserts.
 const rows=mixedFeed21(matches({type:'all',kind:'all',sort:'featured',facet:'All'})).filter(p=>p.id)
 for(const [position,ref] of [[5,'CD26JUL1393'],[10,'note3'],[16,'CD26JUL1308'],[23,'note1'],[30,'CD26JUL0111'],[37,'note5'],[43,'CD25JAN657']]){
  const review=ref.startsWith('note')
  if(review?!reviewNotes21[Number(ref.slice(4))-1]:!clientOrders.some(o=>o.id===ref))continue
  rows.splice(position-1,0,review?{id:'notes',view:ref}:{id:ref,view:'photo'})
 }
 return {label:'For You',discovery22:true,ids:rows.map(p=>p.id),views:rows.map(p=>p.view||'photo')}
}
function activate21(v,id,frame){
 v.review=id==='notes'
 v.orders=!v.review&&!item(id)
 v.frame=frame
 v.extra21=false
}
function horizontal21(v,id,step){
 if(v.orders)return null
 if(v.review){
  const note=reviewNotes21[v.frame]
  if(!note.extraSrc)return null
  return 'note'+(v.frame+1)+(v.extra21?'':'b')
 }
 const keys=viewKeys21(id)
 return keys.length>1?sideways22(v,id,step):null
}
function jump21(v,dir){return nextIndex22(v,dir)}
function reference21(o){
 return 'Hi! Can I get a quote and timeline for a piece like '+o.title+'?'
}
function orderRef24(o){
 return '#'+o.id
}
function clientText21(o){
 return igURL('text',joinMessage6(reference21(o),orderRef24(o)),igAppleMobile(navigator))
}
function addContext21(p,text,key=quoteView24(p)){
 if(!key||key==='photo')return text
 const mock=({wear:'try-on',bench:'stone setting',sketch:'design sketch'})[key]
 const context=mock&&mock22(p.id,key)?mock+' (AI preview)':
  key==='sketch'?'sketch (demo)':key==='study'?'3D illustration (demo)':
  key==='video'?'product video':/^photo\d+$/.test(key)?'photo '+key.slice(5):''
 return context?text+'\nReference · '+context:text
}
