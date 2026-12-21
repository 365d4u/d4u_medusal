'use strict'
const assert = require('node:assert/strict')
const {session,attr,control} = require('./session.cjs')

const sample='SAVANNAH'
// Bind only the fields used to render comments and expand a sample brand reply.
// A private question must not copy the public draft or the user's quote details.
function checkComments(device,path,question){
 const {q,nodes:n,press,close,expectCart}=session(path,device)
 const id=q('page.id')
 const input={style:{},scrollHeight:40,addEventListener(){},setAttribute(){}}
 let click
 n.discussion6={addEventListener:(type,handler)=>{if(type==='click')click=handler}}
 n.cmList={querySelector:()=>null}
 n.cmTotal={}
 n.cmCompose={elements:{namedItem:()=>input},querySelector:()=>({querySelector:()=>({}),setAttribute(){}})}
 q('discussionDraft20(page.id).notes.set("", "UNSENT COMMENT"),true')
 q('storeOptions9(page.id,{change:"SAVANNAH",budget:"Under $500",due:"2099-05-02"}),setShare39(page.id,true),true')
 const base=q('item(page.id).kind==="custom"?quoteBody37(item(page.id)):inquiryText35([reference34(page.id,currentKey21())])')
 press('comments:'+id)
 assert.equal(input.value,'UNSENT COMMENT')
 const message=html=>attr(control(html,'class','cmSms20'),'data-inquiry41')
 const general=message(n.modal.innerHTML)
 assert.equal(general,base)
 const reply={dataset:{cm:'toggle'},closest:()=>({dataset:{threadid:'d1'}})}
 click({target:{closest:()=>reply}})
 const specific=message(n.cmList.innerHTML)
 assert(specific.includes(question),'A question from a brand reply lost its context')
 assert.notEqual(specific,general)
 for(const body of [general,specific]){
  assert(body.includes('#'+id.toUpperCase()))
  assert.doesNotMatch(body,/UNSENT COMMENT|SAVANNAH|under \$500|2099/)
  if(id==='h22')assert.match(body,/925 Silver \+ moissanite[^]*video/)
 }
 if(id==='r1')assert.match(general,/Which stones[^]*chain[^]*price/i)
 close()
 assert.equal(q('discussionDraft20(page.id).notes.get("")'),'UNSENT COMMENT')
 expectCart()
}
for(const device of ['iPhone','Android']){
 checkComments(device,'#watch/h22?tier=silver&view=video','Can I see a quote for my name?')
 checkComments(device,'#watch/r1','Can I check if my chain will fit?')
 checkComments(device,'#watch/s7','How long is this bracelet?')
 const {q,nodes:n,press,open}=session('#watch/h22/message?tier=silver&view=video',device)
 const run=s=>q(s+',true')
 n.quoteContact41={dataset:{}}
 for(const k of ['quickPrompt9','outgoing39','draftSummary39','sendNote38','include38','estimate38','piece38','addTitle10','budgetVisible9','dueVisible9','changeNote18','quickHint9','note20','options10','subtitle39'])n[k]={}
 const show=()=>{n.unified38.dataset.mode='quote';run("displayPanel(page.panel)")}
 const check=(include)=>{
  n.quoteChoices16.onchange()
  assert.equal(n.include38.checked,include)
  const message=n.outgoing39.textContent
  assert.equal(message.includes(sample),include)
  assert.equal(message.includes('under $500'),include)
  assert.equal(message.includes('May 2, 2099'),include)
  assert(message.includes('#H22')&&message.includes('925 Silver')&&message.includes('video'))
  assert(!q('location.hash').includes(sample))
  const trigger=control(n.modal.innerHTML,'id','quoteContact41')
  assert.equal(attr(trigger,'aria-haspopup'),'dialog')
  assert.equal(n.quoteContact41.dataset.inquiry41,message)
  const subject=attr(trigger,'data-subject41')
  const picker=q('inquiryContent41('+JSON.stringify(n.quoteContact41.dataset.inquiry41)+','+JSON.stringify(subject)+')')
  const [sms,wa,mail]=['text','wa','email'].map(key=>attr(control(picker,'data-channel',key),'href'))
  assert(sms.startsWith('sms:+12139299329'+(device==='iPhone'?'&':'?')+'body='))
  assert.equal(decodeURIComponent(sms.split('body=')[1]),message)
  assert.equal(new URL(wa).searchParams.get('text'),message)
  assert.equal(new URL(mail).searchParams.get('body').replaceAll('\r',''),message)
  if(!include)assert(!decodeURIComponent(mail).includes(sample))
 }
 const toggle=state=>{n.include38.checked=state;n.include38.onchange()}
 show()
 run("saveBrief9({...blankDesign9(['h22'],'piece'),notes:'Keep this manual note'},true)")
 n.idea10.value=sample;n.idea10.oninput()
 n.quickBudget9.value='Under $500';n.quickBudget9.onchange()
 n.quickDue9.value='2099-05-02';n.quickDue9.oninput()
 check(true)
 assert.equal(q("loadBrief9('piece-h22').change"),sample)
 toggle(false)
 check(false)
 let same=n.include38
 press('budget:h22')
 assert(n.options10.open)
 assert.equal(n.include38,same)
 assert.equal(q('page.panel'),'message')
 check(false)
 const brief=q("loadBrief9('piece-h22')")
 assert(brief.notes==='Keep this manual note'&&!brief.change&&!brief.budget&&!brief.due)
 assert(!q("briefMessage8(loadBrief9('piece-h22'))").includes(sample))
 for(const path of ['budget','message','details','deposit']){
  open('#watch/h22/'+path+'?tier=silver&view=video')
  assert(n.modal.classList.contains('panel-custom38'))
  assert.doesNotMatch(n.modal.innerHTML,/id="budget12"/)
  check(false)
 }
 for(const ask of ['Timing','Pricing','Custom options','budget']){
  run("visitPanel('message',"+JSON.stringify(ask)+")")
  check(false)
 }
 toggle(true);check(true)
 open('#watch/h22/budget?tier=silver&view=video')
 check(true)
 toggle(false);check(false)
 n.quickClear9.onclick()
 n.idea10.value=sample;n.idea10.oninput()
 check(false)
 assert(!n.outgoing39.textContent.includes(sample))
 assert.equal(n.include38.checked,false)
 assert.equal(q("quoteCache9('share39:h22')"),false)
 assert.equal(q("quoteCache9('share39:h14')"),null)
 console.log(device+' generic and targeted comment inquiries, full-sheet, inline budget, deep links, 3 channels, copied brief fields, editing, persistence and item isolation passed.')
}
