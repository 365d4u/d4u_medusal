'use strict'
const assert=require('node:assert/strict')
const {session,control,attr,button,text}=require('./session.cjs')
for(const device of ['iPhone','Android']){
 const ctx=session('#home?channel=reviews',device)
 const {q,nodes,press,tap,close,open,expectCart}=ctx
 const reel=()=>nodes.reel.innerHTML
 const sheet=()=>nodes.modal.innerHTML
 let photos=0,pieces=0
 for(const id of q('[...proofs22.values()].filter(p=>p.note).map(p=>p.id)')){
  photos++
  open('#reviews/notes?view='+id)
  assert.equal(q('activeProof22()'),id)
  const key=id.replace(/b$/,'')
  const tags=q('tags30["'+key+'"]')
  assert.ok(reel().includes('aria-label="Read the original store review"'))
  assert.equal(reel().includes('out of 5 stars'),Number(id[4])>3)
  tap(reel(),'quote44')
  assert.ok(text(sheet()).includes(q('reviewNotes21[viewer.frame].quote')))
  close()
  tap(reel(),'zoom44')
  assert.equal(attr(button(sheet(),'scale44'),'aria-label'),'Zoom in')
  close()
  tap(reel(),'ask44')
  for(const part of tags){
   pieces++
   if(tags.length>1)tap(sheet(),'pick44:'+part)
   assert.equal(q('activeReviewPart44(reviewNotes21[viewer.frame])'),part)
   const expected=q('reviewText22(reviewNotes21[viewer.frame],viewer.extra21,active30().category)')
   assert.ok(expected.includes('#REV'+id.slice(4).toUpperCase()))
   assert.ok(text(sheet()).includes(q('reviewTitle44(reviewNotes21[viewer.frame],"'+part+'")')))
   const url=k=>attr(control(sheet(),'data-channel',k),'href')
   assert.equal(decodeURIComponent(url('text').split('body=')[1]),expected)
   assert.equal(new URL(url('wa')).searchParams.get('text'),expected)
   assert.equal(new URL(url('email')).searchParams.get('body').replaceAll('\r',''),expected)
   if(id.endsWith('b'))assert.ok(expected.includes('#REV'+id[4]+' · '))
  }
  close()
  tap(reel(),'share44')
  const link=nodes.shareURL6.value
  assert.equal(link,'./365D4U.html#reviews/notes?view='+id+'&part='+tags.at(-1))
  assert.ok(!sheet().includes('Product link'))
  close()
  if(id==='note4'){assert.ok(!reel().includes('Similar Styles'));continue}
  tap(reel(),'similar44')
  for(const part of tags){
   tap(sheet(),'pick44:'+part)
   const styles=[...sheet().matchAll(/href="#watch\/(\w+)\?channel=styles"/g)].map(match=>match[1])
   assert.ok(styles.length&&styles.every(s=>q('item("'+s+'").cat.toLowerCase()')===part))
   assert.ok(!text(sheet()).includes('undefined'))
  }
  close()
  expectCart()
 }
 assert.equal(photos,9)
 const from='#reviews/notes?view=note6&category=rings'
 open(from)
 tap(reel(),'similar44')
 assert.ok(sheet().includes('#watch/r9?channel=styles'))
 q('go("#watch/r9?channel=styles"),true')
 assert.ok(text(reel()).includes('Back to review'))
 assert.ok(text(reel()).includes('Buy Now'))
 press('return')
 assert.equal(q('location.hash'),from)
 assert.equal(q('activeReviewPart44(reviewNotes21[5])'),'rings')
 assert.equal(q('normalize("#reviews/all?category=rings")'),'#home?channel=reviews&category=rings')
 assert.match(q('normalize("#stories/reviews/1?format=extra")'),/^#reviews\/notes\?view=note\d&format=extra$/)
 expectCart()
 console.log(device+': '+photos+' photos, '+pieces+' subject/attachment combinations, three inquiry channels, style categories, share links and exact review return passed.')
}
// Play all on a horizontal shelf has to open the complete filtered album.
{
 const {nodes,open,q}=session('#home','Android')
 for(const category of ['all','pendants','chains']){
  if(category!=='all')open('#home?category='+category)
  if(category==='chains'){
   // Six products leave no room for the second shelf in For You.
   assert.ok(!nodes.app.innerHTML.includes('data-shelf="reviews"'))
   open('#home?channel=reviews&category=chains')
  }
  const play=control(nodes.app.innerHTML,'data-play44','1')
  const target=attr(play,'href')
  assert.ok(target.startsWith('#reviews/notes?view='))
  open(target)
  assert.equal(q('viewer.index'),0)
  assert.equal(q('active30().category'),category)
  assert.equal(q('viewer.ids.length===count30(active30())'),true)
 }
}
// Run the real player on a deterministic animation clock, including pauses.
{
 const {q,context,nodes,press,close,expectCart}=session('#reviews/notes?view=note5','iPhone')
 let next,time=0
 context.performance.now=()=>time
 context.requestAnimationFrame=cb=>{next=cb;return 1}
 context.cancelAnimationFrame=()=>{next=null}
 nodes.reel.classList.contains=()=>false
 const advance=ms=>{for(let i=0;i<ms;i+=100){time+=100;next?.(time)}}
 press('play44')
 advance(5000)
 press('ask44')
 advance(9000)
 close()
 context.document.hidden=true
 advance(9000)
 context.document.hidden=false
 assert.equal(q('activeProof22()'),'note5')
 advance(3000)
 assert.equal(q('activeProof22()'),'note3')
 advance(3000)
 press('play44')
 advance(8000)
 assert.equal(q('activeProof22()'),'note3')
 press('play44')
 advance(5000)
 assert.equal(q('activeProof22()'),'note3b')
 advance(3800)
 assert.equal(q('activeProof22()'),'note4')
 advance(5*8000+3800)
 assert.equal(q('activeProof22()'),'note7')
 assert.equal(q('viewer.auto44'),false)
 press('play44')
 assert.equal(q('activeProof22()'),'note5')
 expectCart()
 console.log('Reviews playback, modal and tab pauses, attachments, final stop and replay passed.')
}
