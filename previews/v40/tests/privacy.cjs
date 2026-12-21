'use strict'
const assert = require('node:assert/strict')
const {session} = require('./session.cjs')

const sample='SAVANNAH'
for(const device of ['iPhone','Android']){
 const {q,nodes:n,press,open,close,context}=session('#watch/h22/message?tier=silver&view=video',device)
 const run=s=>q(s+',true')
 const links=['text','wa','email'].map(quickChannel=>({dataset:{quickChannel}}))
 n.quickDock9.querySelectorAll=()=>links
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
  for(const l of links)assert.equal(decodeURIComponent(l.href.split(/(?:body|text)=/)[1]).replaceAll('\r',''),message)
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
 assert(!n.outgoing39.textContent.includes(sample))
 assert.equal(n.include38.checked,false)
 assert.equal(q("quoteCache9('share39:h22')"),false)
 assert.equal(q("quoteCache9('share39:h14')"),null)
 console.log(device+' full-sheet, inline budget, deep links, 3 channels, copied brief fields, editing, persistence and item isolation passed.')
}
