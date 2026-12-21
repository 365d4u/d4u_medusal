// Client references may be used in a design brief. They are never purchasable SKUs.
function orderKey22(order){return order.id.toLowerCase()}
const proofs22=new Map()
for(const o of clientOrders){
 const id=orderKey22(o)
 proofs22.set(id,{id,name:o.title,category:o.feature?'Design idea':'Client order',detail:'Finished '+caseDate9(o),
  family:['AGS Initials','Winged S'].includes(o.title)?'Initials':'',
  viewerID:o.id,view:'photo',href:'#orders/'+o.id,url:o.url})
 A[id]=A[o.id]
}
for(const [index,note] of reviewNotes21.entries()){
 for(const extra of note.extraSrc?[false,true]:[false]){
  const id='note'+(index+1)+(extra?'b':'')
  const name=note.subject[0].toUpperCase()+note.subject.slice(1)
  const subtitle=extra?' · '+note.extraLabel:''
  proofs22.set(id,{id,name,category:'Store review',detail:noteDate21(note)+subtitle,
   family:note.subject==='script name necklace'?'Names':'',viewerID:'notes',view:id,
   href:'#reviews/notes?view='+id,url:extra?note.extraOrigin:note.origin,note,extra})
  const field=extra?'extraSrc':'src'
  note[field]=assetURL22(note[field])
  A[id]=note[field]
 }
}
function savedReference22(id){return item(id)||proofs22.get(id)}
function heartName22(id){
 const ref=savedReference22(id)
 return ref.name+(ref.extra?', '+ref.note.extraLabel:'')
}
// Restore only after registering the order and review IDs.
loadSaved()
function savedScope22(){
 const unique=new Map()
 for(const id of [...saved].reverse()){
  const ref=savedReference22(id)
  if(!ref)continue
  const key=pieceKey23(ref.viewerID||id,ref.view)
  if(!unique.has(key))unique.set(key,ref)
 }
 const refs=[...unique.values()]
 return {ids:refs.map(x=>x.viewerID||x.id),views:refs.map(x=>x.view||'photo'),label:'Saved'}
}
function activeProof22(){
 if(viewer?.review)return 'note'+(viewer.frame+1)+(viewer.extra21?'b':'')
 if(viewer?.orders)return orderKey22({id:viewer.ids[viewer.index]})
}
function proofHeart22(id,placement='viewer'){
 return heart(id,placement==='pin'?'proofPin22':'proofFloat22')
}
function reviewText22(note,extra,category='all'){
 const main=category&&category!=='all'
 const piece=main?picturedPiece31(note,category):null
 const shot=!main&&extra&&note.extraSrc
 const view=shot?' ('+note.extraLabel.toLowerCase()+')':''
 const ask=piece?'Hi! Can you quote a '+piece+' like this?':main?'Hi! Can you help me with this photo?':'Hi! Could you quote a piece like the '+note.subject+'?'
 const ref='#REV'+(reviewNotes21.indexOf(note)+1)+(shot?'B':'')
 return igURL('text',ask+' '+noteDate21(note)+' review'+view+' '+ref,igAppleMobile(navigator))
}
function proofLink22(p){
 return p.note?'#'+p.id.toUpperCase().replace('NOTE','REV'):'#'+p.viewerID
}
function proofTile22(p,chosen){
 return `<article class="savedTile proofTile22${chosen?' picked':''}">
  <button class="selectRef" data-act="select:${p.id}" aria-pressed="${chosen}" aria-label="Select ${esc(p.name)}, ${esc(p.detail)}">
   <img src="${A[p.id]}" alt="${esc(p.name)}"><span>${I.Check}</span><small>${p.category}</small>
  </button>
  <div><a href="${esc(p.href)}" aria-label="View ${esc(p.name)}, ${esc(p.detail)}">${esc(p.name)}<small>${esc(p.detail)} ${I.ArrowUpRight}</small></a>${heart(p.id,'tinyHeart')}</div>
 </article>`
}
// Only include the references explicitly selected on this screen. Private notes,
// comments and abandoned drafts never go into the one-tap SMS shortcut.
function proofDock22(ids){
 if(!ids.length)return ''
 const several=ids.length>1
 const label=several?'Get a Quote ('+ids.length+')':'Get a Quote'
 const topic=several?'Separate prices by text':'Free quote by text'
 return `<div class="boardDock proofDock22 savedDock35" role="group" aria-label="Selected pieces"><div>
   <a class="cta" href="${esc(savedSms35(ids))}" target="_top" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer" aria-label="${label}, ${topic}">${I.MessageCircleMore}<span>${label}<small>${topic}</small></span></a>
   <button type="button" data-act="bundle" aria-haspopup="dialog" class="refine22">${I.PencilLine} ${several?'Combine into one':'Add details'}</button>
 </div></div>`
}
