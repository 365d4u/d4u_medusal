'use strict'
const assert=require('node:assert/strict')
const {boot}=require('./browser.cjs')
const {control,attr}=require('./session.cjs')

for(const device of ['iPhone','Android']){
 const open=(path,store)=>boot(path,({context:c})=>{
  if(store)c.localStorage=store
  Object.assign(c.navigator,{userAgent:device,platform:device==='iPhone'?device:'Linux',maxTouchPoints:5})
 })
 const verifyChannels=(html,expected)=>{
  const url=key=>attr(control(html,'data-channel',key),'href')
  assert.equal(decodeURIComponent(url('text').split('body=')[1]),expected)
  assert.equal(new URL(url('wa')).searchParams.get('text'),expected)
  assert.equal(new URL(url('email')).searchParams.get('body').replaceAll('\r',''),expected)
 }
 const rings='#reviews/notes?view=note6&category=rings'
 const {query:q,context:c,nodes}=open('#home?channel=reviews&category=rings')
 const store=c.localStorage
 assert.equal(q('viewed34()'),null)
 q('go("'+rings+'"),true')
 const ring=q('reviewText22(reviewNotes21[5],false,active30().category)')
 assert.match(ring,/a ring like this\?\s+#REV6$/)
 assert.equal(q('inquiryText35([viewed34()])'),ring)
 q('toggleSaved("note6"),true')
 assert.equal(q('savedMessage41(["note6"])'),ring)
 assert.equal(q('savedReference22("note6").name'),'Ring')
 assert.deepEqual(q('JSON.parse(localStorage.getItem(reviewFocusKey44))'),{note6:'rings'})

 // A refresh from Saved restores the exact piece and the brief, even
 // without retaining the previous route, filters, viewer, or session.
 const saved=open('#saved',store)
 assert.match(saved.nodes.app.innerHTML,/aria-label="View Ring, /)
 assert.match(saved.query('briefRefs13({ids:["note6"],focus:{note6:"Overall style"}})[0]'),/^1\. Ring .*#REV6$/s)
 assert.equal(saved.query('savedMessage41(["note6"])'),ring)
 const reopen=open('#reviews/notes?view=note6',store)
 assert.equal(reopen.query('inquiryText35([viewed34()])'),ring)
 assert.equal(reopen.query('reviewCategory44(reviewNotes21[5],"pendants")'),'pendants')
 assert.equal(reopen.query('restoreReviewPart44(reviewNotes21[5],"chains")'),true)
 assert.match(reopen.query('inquiryText35([viewed34()])'),/a chain like this\?\s+#REV6$/)
 assert.equal(reopen.query('savedMessage41(["note6"])'),ring)
 assert.equal(reopen.query('pickReview44(reviewNotes21[5],"earrings")'),false)
 assert.equal(reopen.query('reviewCategory44(reviewNotes21[0])'),'pendants')

 // A deliberate change updates an existing favorite and the recent
 // item on returning to the same shelf. It never changes that shelf's filter.
 assert.equal(q('pickReview44(reviewNotes21[5],"chains")'),true)
 const chain=q('reviewText22(reviewNotes21[5],false,active30().category)')
 assert.match(chain,/a chain like this\?\s+#REV6$/)
 assert.equal(q('savedMessage41(["note6"])'),chain)
 assert.equal(q('action("return"),active30().category'),'rings')
 assert.equal(q('inquiryText35([viewed34()])'),chain)
 q('action("message34"),true')
 verifyChannels(nodes.modal.innerHTML,chain)
 assert.equal(q('go("#home?channel=styles"),viewed34()'),null)
 assert.equal(open('#reviews/notes?view=note6',store).query('viewed34().title'),'Chain')
 assert.equal(open(rings,store).query('inquiryText35([viewed34()])'),ring)

 // A secondary photo never replaces the jewelry ID. It uses the same
 // subject as the main photo and remains identifiable in multi-piece quotes.
 const p=open('#reviews/notes?view=note3b&category=chains',store).query
 const box=p('reviewText22(reviewNotes21[2],true,"chains")')
 assert.match(box,/a script name necklace like this\?\s+#REV3 · Packaging #REV3B$/)
 assert.equal(p('inquiryText35([viewed34()])'),box)
 assert.equal(p('toggleSaved("note3b"),savedMessage41(["note3b"])'),box)
 assert.equal(p('pickReview44(reviewNotes21[2],"pendants")'),true)
 assert.match(p('reviewText22(reviewNotes21[2],false)'),/script name pendant like this\?\s+#REV3$/)
 const bundle=p('savedMessage41(["note6","note3b"])')
 assert.match(bundle,/Chain\s+#REV6\nScript name pendant\s+#REV3 · Packaging #REV3B$/)
 verifyChannels(p('channels41(savedMessage41(["note6","note3b"]),"Saved")'),bundle)
 assert.equal(p('savedMessage41(["note6"])'),chain)
 console.log(device+' review subjects persist per review across Saved, attachments, filtered returns and all three contact channels.')
}
