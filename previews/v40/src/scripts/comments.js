// One storage key per product, scoped to this preview.
const threadPrefix='365d4u:preview-v40:comments:'
const commentFallback=new Map()
// Illustration only. No review, purchase history, or customer identity is imported.
function sampleDiscussion19(p){
 if(!p)return []
 const pieces={
  h43:['Can I use my own logo?','Message us your artwork and preferred size.','How small can the lettering be?'],
  h41:['Could I customize the skull design?','Send your design ideas and preferred size.','Can I see the side of the medallion?'],
  h4:['Can I change the lettering?','Send us the words you have in mind and the size you want.','What chain width would fit the bail?'],
  h12:['Could you quote a six-letter name?','Send your name and preferred chain length.','Can I pick a different font?'],
  h5:['Could I get a shorter chain?','Let us know the length and name you have in mind.','Can I mix two lettering styles?'],
  r9:['What size is this ring?','This one is a US 9.','Are the stones CZ or moissanite?','Can I see the band from the side?'],
  s7:['How long is this bracelet?','It measures 7 inches.','Are the pink stones CZ?','What does the clasp look like?'],
  s8:['What length is this chain?','This one is 20 inches long.','Can I see both finishes?','Would this fit under a pendant?'],
  h6:['Does the height include the bail?','The cross is 1.5 inches tall without the bail.','Can I see the rose finish up close?','What chain width would fit?'],
  r1:['Can I check if my chain will fit?','Message us with your chain width so we can check.','How tall is the cross?','Can I compare the metal options?']
 }
 const custom={
  Initials:['Can I use my own initials?','Send your letters and preferred style for a quote.','Could the letters overlap?'],
  Names:['Can I see a quote for my name?','Message us the spelling and size you have in mind.','Can I pick a different font?'],
  Photos:['Can I use a photo from my phone?','Send us the photo so we can check the detail.','Can I add a date on the back?'],
  Numbers:['Can I get my jersey number?','Send the digits and a size for a quote.','Could I add a small name to it?'],
  Stacking:['How do I share my ring size?','Include your US ring size when you message us.','Can I choose a thinner band?'],
  Crosses:['Could I change the size of the cross?','Send your preferred height so we can check.','How wide is the bail?'],
  Tennis:['Can I choose my chain length?','Message us the length and width you want to try.','Could I mix two stone sizes?'],
  Studs:['Can I choose a different stone size?','Tell us the diameter you have in mind for the studs.','What backs could I use with these?'],
  Rosary:['Can I change the size of the cross?','Share your preferred dimensions and chain length.','Could I choose a different chain length?'],
  Cuban:['Could I get this in a wider link?','Send your preferred width and length for a quote.','Can I customize the clasp?']
 }
 const defaults=['Could I change the size of this piece?','Send your preferred measurements for a quote.','Can I see a close-up of the setting?']
 const [first,answer,second,third]=pieces[p.id]||custom[p.family]||defaults
 const minute=60000
 const row=(uid,name,body,age,tone,parent=null)=>({uid,name,body,sample:true,time:Date.now()-age*minute,tone,parent,liked:false})
 return [
  row('d3','Sam',third||'Can you quote this in solid gold?',1440,'sand'),
  row('d2','Jordan',second,300,'sage'),
  row('d1','Ari',first,120,'lilac'),
  row('d4','365D4U',answer,75,'shop','d1')
 ]
}
function readComments(id){
 if(commentFallback.has(id))return commentFallback.get(id)
 const rows=sampleDiscussion19(item(id))
 let source
 try{source=JSON.parse(localStorage.getItem(threadPrefix+id)||'{}')}catch{return rows}
 if(Array.isArray(source?.likes))for(const row of rows)row.liked=source.likes.includes(row.uid)
 const posts=Array.isArray(source)?source:source?.posts
 if(!Array.isArray(posts))return rows
 const ids=new Set(rows.map(c=>c.uid)),roots=new Set(rows.filter(c=>!c.parent).map(c=>c.uid))
 for(const c of posts){
  if(!c||typeof c.uid!=='string'||!/^[a-z0-9]{1,32}$/.test(c.uid)||ids.has(c.uid)||typeof c.body!=='string'||!c.body.trim()||!Number.isFinite(c.time))continue
  if(c.parent!==null&&!roots.has(c.parent))continue
  ids.add(c.uid)
  if(c.parent===null)roots.add(c.uid)
  rows.push({uid:c.uid,parent:c.parent,body:c.body.slice(0,640),liked:c.liked===true,time:c.time})
 }
 return rows
}
function storeComments(id,rows){
 const posts=rows.filter(c=>!c.sample),likes=rows.filter(c=>c.sample&&c.liked).map(c=>c.uid)
 try{
  if(posts.length||likes.length)localStorage.setItem(threadPrefix+id,JSON.stringify({posts,likes}))
  else localStorage.removeItem(threadPrefix+id)
  commentFallback.delete(id)
 }catch {commentFallback.set(id,rows)}
 syncCommentCount(id)
}
function commentCount(id){return readComments(id).filter(c=>!c.sample).length}
function reloadCommentsForStorage(e){
 if(e.key&&!e.key.startsWith(threadPrefix))return
 const id=e.key?e.key.slice(threadPrefix.length):page?.id
 if(!item(id))return
 commentFallback.delete(id)
 syncCommentCount(id)
 const open=$('discussion6')
 if(open?.dataset.product===id)open.refreshThread?.()
}
addEventListener('storage',reloadCommentsForStorage)
function commentAge(time){
 const minutes=Math.floor(Math.max(0,Date.now()-time)/60000)
 if(minutes<1)return 'Just now'
 if(minutes<60)return minutes+'m'
 return minutes<1440?Math.floor(minutes/60)+'h':Math.floor(minutes/1440)+'d'
}
// Public drafts stay in this tab, keyed by piece and exact reply recipient.
// SMS links are constructed only from the product and, for a brand reply,
// its sample question. Neither drafts nor posted customer text is forwarded.
const discussionDrafts20=new Map()
function discussionDraft20(id){
 if(discussionDrafts20.has(id))return discussionDrafts20.get(id)
 const key='365d4u:preview-v40:discussion-draft:'+id
 let saved
 try{saved=JSON.parse(sessionStorage.getItem(key))}catch{}
 const notes=new Map()
 if(Array.isArray(saved?.notes))for(const entry of saved.notes){
  if(Array.isArray(entry)&&typeof entry[0]==='string'&&typeof entry[1]==='string')notes.set(entry[0],entry[1].slice(0,600))
 }
 const draft={to:typeof saved?.to==='string'?saved.to:'',notes,
  save(){
   try{
    if(this.to||notes.size)sessionStorage.setItem(key,JSON.stringify({to:this.to,notes:[...notes]}))
    else sessionStorage.removeItem(key)
   }catch{} // The in-memory copy still supports switching panels.
  }
 }
 discussionDrafts20.set(id,draft)
 return draft
}
function renderComments(id){
 const p=item(id)
 if(!p)return
 const prompts=p.kind==='ready'?[
  ['Sizing','What are the measurements of this piece?'],
  ['Shipping','When could this piece arrive?'],
  ['Materials','What materials are used in this piece?']
 ]:[
  ['Pricing','How much would a piece like this cost?'],
  ['Timing','How long would this take to make?'],
  ['Custom options',p.family==='Initials'?'Can I use my own initials for this design?':p.family==='Names'?'Can you make this with my name?':'Which details can I customize?']
 ]
 const tier=chosenTier13(p)
 const selection=tier?esc(tier.metal)+' · '+cash(tier.price)+(tier.demo?' <small>Demo</small>':''):'Ask our team'
 const smsLink=(question='')=>`<a class="cmSms20" href="${esc(privateText20(p,question))}" target="_top" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer"${question?' aria-label="Message Us privately about this answer"':''}>Message Us ${I.ArrowUpRight}</a>`
 openPanel(id,'comments','Comments <span id="cmTotal"></span><small class="cmDemo">Sample discussion</small>',`<section id="discussion6" data-product="${id}" aria-label="Comments on ${esc(p.name)}">
 <div class="cmScroll" id="cmList" aria-label="Discussion" tabindex="0"></div>
 <div class="cmContact20"><span>${selection}</span>${smsLink()}</div>
 <form id="cmCompose">
 <div class="cmReplyTo" hidden><span></span><button type="button" data-cm="stop" aria-label="Cancel reply">${I.X}</button></div>
 <div class="cmEntry"><span class="cmAvatar" aria-hidden="true">Y</span><div class="cmField"><textarea rows="1" name="body" aria-label="Add a comment" placeholder="Add a comment…" maxlength="600" enterkeyhint="send"></textarea>
 <button type="submit" aria-label="Post comment" disabled>${I.ArrowUp}</button></div></div>
 <small class="cmLocal"></small><span class="srText" role="status"></span></form></section>`)
 const expanded=new Set()
 const card=$('discussion6'),list=$('cmList'),form=$('cmCompose'),input=form.elements.namedItem('body')
 const submit=form.querySelector('button[type=submit]'),reply=form.querySelector('.cmReplyTo'),status=form.querySelector('[role=status]')
 const draft=discussionDraft20(id)
 let confirmID=null
 function sizeField(){
  input.style.height='auto'
  input.style.height=Math.min(85,input.scrollHeight)+'px'
  submit.disabled=!input.value.trim()
 }
 function keepDraft(){
  if(input.value)draft.notes.set(draft.to,input.value)
  else draft.notes.delete(draft.to)
  draft.save()
  sizeField()
 }
 function setReply(c){
  draft.to=c?.uid||''
  reply.hidden=!c
  reply.querySelector('span').textContent=c?'Replying to '+(c.name||(c.parent?'your reply':'your comment')):''
  input.placeholder=c?'Add a reply…':'Add a comment…'
  input.setAttribute('aria-label',c?'Add a reply':'Add a comment')
  submit.setAttribute('aria-label',c?'Post reply':'Post comment')
  input.value=draft.notes.get(draft.to)||''
  if(c?.parent)expanded.add(c.parent)
  draft.save()
  sizeField()
 }
 function renderRow(c,children=[],sampleQuestion=''){
  const type=c.parent?'reply':'comment',removeText=children.length?' and '+children.length+' '+(children.length===1?'reply':'replies'):''
  const isOpen=expanded.has(c.uid)
  return `<article id="cmRow${c.uid}" class="cmRow ${c.parent?'cmChild':''}" data-threadid="${c.uid}">
   <div class="cmAvatar ${c.tone||''}" aria-hidden="true">${c.tone==='shop'?'365':(c.name||'You')[0]}</div>
   <div class="cmText">
    <div class="cmAuthor"><b>${c.name||'You'}</b>${c.tone==='shop'?'<small>Brand · Demo</small>':c.sample?'<small>Demo</small>':''}</div>
    <p dir="auto">${esc(c.body)}</p>
    <div class="cmActions">${c.sample?'':'<span>'+commentAge(c.time)+'</span>'}
     <button data-cm="reply">Reply</button>
     ${c.tone==='shop'?smsLink(sampleQuestion):''}
     ${c.sample?'':`<button data-cm="delete" aria-label="Delete ${type}">${I.Trash2}</button>`}
    </div>
    ${confirmID===c.uid?`<div class="cmConfirm" role="group" aria-label="Confirm deletion"><p>Delete this ${type}${removeText}?</p><button data-cm="cancel">Cancel</button><button data-cm="confirm">Delete</button></div>`:''}
   </div>
   <button class="cmLike" data-cm="like" aria-label="${c.liked?'Unlike':'Like'} ${type}" aria-pressed="${c.liked}">${I.Heart}<span>${c.liked?1:0}</span></button>
   ${children.length?`<div class="cmReplies"><button data-cm="toggle" aria-expanded="${isOpen}">${isOpen?'Hide replies':`View ${children.length} ${children.length===1?'reply':'replies'}`} ${I.ChevronDown}</button>${isOpen?children.map(r=>renderRow(r,[],c.sample?c.body:'')).join(''):''}</div>`:''}
  </article>`
 }
 function paint(){
  const rows=readComments(id),groups=new Map()
  for(const c of rows){
   if(!c.parent)groups.set(c.uid,[])
   else groups.get(c.parent)?.push(c)
  }
  // A deleted comment must never turn a pending reply into a public post.
  const live=new Set(rows.map(r=>r.uid))
  for(const uid of draft.notes.keys())if(uid&&!live.has(uid))draft.notes.delete(uid)
  if(draft.to&&!live.has(draft.to))setReply(null)
  draft.save()
  $('cmTotal').textContent=rows.filter(c=>!c.sample).length||''
  const faqOpen=list.querySelector('.quick8>details')?.open
  list.innerHTML=rows.filter(c=>!c.parent).reverse().map(c=>renderRow(c,groups.get(c.uid))).join('')+
   `<section class="quick8"><details ${faqOpen?'open':''}><summary class="common9">Piece Q&amp;A ${I.ChevronDown}</summary>${answers8(p,prompts)}<div class="cmIdeas">${prompts.map(([title],i)=>`<button data-cm="suggest" data-question="${i}">${title}</button>`).join('')}</div></details></section>
    <button class="cmCare" data-act="instagram">Order or chat with ${legacyIG31}? ${I.ArrowUpRight}</button>`
  form.querySelector('.cmLocal').textContent=commentFallback.has(id)?'Preview only · Changes reset on reload.':'Your comments stay in this browser only.'
 }
 card.refreshThread=paint
 card.addEventListener('click',e=>{
  const b=e.target.closest('[data-cm]');if(!b)return
  const op=b.dataset.cm
  if(op==='suggest'){
   if(!input.value.trim()){
    input.value=prompts[Number(b.dataset.question)][1]
    keepDraft()
   }else status.textContent='Your draft was kept.'
   input.focus();return
  }
  if(op==='stop'){setReply(null);input.focus();return}
  const uid=b.closest('[data-threadid]')?.dataset.threadid
  const rows=readComments(id),c=rows.find(r=>r.uid===uid)
  if(!c){paint();return}
  if(c.sample&&['delete','confirm'].includes(op))return
  if(op==='toggle'){
   if(expanded.has(uid))expanded.delete(uid)
   else expanded.add(uid)
  }
  if(op==='confirm'&&confirmID===uid){
   storeComments(id,rows.filter(r=>r.uid!==uid&&r.parent!==uid))
   status.textContent=c.parent?'Reply deleted':'Comment deleted'
  }
  confirmID=op==='delete'?uid:null
  if(op==='reply'){setReply(c);input.focus()}
  if(op==='like'){c.liked=!c.liked;storeComments(id,rows)}
  paint()
  const selected=$('cmRow'+uid)
  if(op==='delete')selected?.querySelector('.cmConfirm')?.scrollIntoView({block:'nearest'})
  if(op==='toggle')selected?.querySelector('[data-cm=toggle]')?.focus({preventScroll:true})
  if(op==='like')selected?.querySelector('[data-cm=like]')?.focus({preventScroll:true})
 })
 input.addEventListener('input',keepDraft)
 input.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing){
   e.preventDefault();if(!submit.disabled)form.requestSubmit()
  }
 })
 form.onsubmit=e=>{
  e.preventDefault()
  const body=input.value.trim()
  if(!body)return
  const rows=readComments(id)
  const recipient=rows.find(r=>r.uid===draft.to)
  if(draft.to&&!recipient){paint();return}
  const time=Date.now(),uid=time.toString(36)+Math.random().toString(36).slice(2,10)
  const parent=recipient?.parent||recipient?.uid||null
  const tag=recipient?.parent&&recipient.name?'@'+recipient.name+' ':''
  rows.push({uid,parent,body:tag&&!body.startsWith(tag)?tag+body:body,liked:false,time})
  storeComments(id,rows)
  confirmID=null
  draft.notes.delete(draft.to)
  if(parent)expanded.add(parent)
  setReply(null)
  paint()
  if(parent)$('cmRow'+uid)?.scrollIntoView({block:'nearest'})
  else list.scrollTop=0
  status.textContent=parent?'Reply added to this preview':'Comment added to this preview'
 }
 setReply(readComments(id).find(c=>c.uid===draft.to))
 paint()
 if(draft.to)$('cmRow'+draft.to)?.scrollIntoView({block:'nearest'})
}
