// Precious materials always start a separate inquiry, even from a ready-to-ship piece.
function premium13(p){
 const key='premium13:'+p.id, draft=quoteCache9(key)||{}
 const choices=[
  ['gold','Solid gold','in solid gold'],
  ['diamonds','Lab-grown diamonds','with lab-grown diamonds'],
  ['both','Both','in solid gold with lab-grown diamonds'],
  ['unsure','Not sure yet','']
 ]
 let choice=choices.find(([id])=>id===draft.material)||choices[3]
 let note=typeof draft.note==='string'?draft.note.slice(0,160):''
 const subject='365D4U · Custom materials quote · '+p.name
 const message=()=>{
  const ask=choice[2]
   ?`Hi 365D4U! Could you quote a custom version of “${p.name}” ${choice[2]}?`
   :`Hi 365D4U! Could you help me compare solid gold and lab-grown diamond options for “${p.name}” and send a custom quote?`
  return [typeof addContext21==='function'?addContext21(p,ask):ask,note.trim()].filter(Boolean).join('\n')
 }
 const body=()=>joinMessage6(message(),typeof productRef24==='function'?productRef24(p):productURL[p.id])
 openPanel(p.id,'premium','Premium materials',`<div class="scroll6 consult8 quickSheet10 quickSheet11 premium13">
 ${identity6(p,'Made to order · Quoted separately')}
 <div class="premiumChoices13" id="premiumChoices13" role="group" aria-label="Materials to quote">
 ${choices.map(([id,label])=>`<button type="button" data-premium13="${id}" aria-pressed="${id===choice[0]}">${label}</button>`).join('')}
 </div>
 <label class="idea10">Note <small>(optional)</small><input type="text" class="field" id="premiumNote13" maxlength="160" value="${esc(note)}" placeholder="e.g. 14K yellow gold, 2 inches" autocomplete="off"></label>
 <div class="prompt11">${I.MessageCircle}<p id="premiumPrompt13" aria-live="polite">${esc(message())}</p></div>
 </div>
 <div class="consultDock8 contactDock10 contactDock12" id="premiumDock13">${channels8(body(),subject,false,false,'Piece reference')}</div>`)
 if(typeof $!=='function')return
 const buttons=$('premiumChoices13').querySelectorAll('[data-premium13]')
 const links=$('premiumDock13').querySelectorAll('[data-quick-channel]')
 const input=$('premiumNote13')
 const refresh=()=>{
  quoteCache9(key,choice[0]==='unsure'&&!note.trim()?null:{material:choice[0],note})
  $('premiumPrompt13').textContent=message()
  const updated=body()
  clearManualCopy42($('premiumDock13'))
  for(const link of links)link.href=igURL(link.dataset.quickChannel,updated,igAppleMobile(navigator),subject)
 }
 for(const button of buttons)button.onclick=()=>{
  choice=choices.find(([id])=>id===button.dataset.premium13)
  for(const option of buttons)option.setAttribute('aria-pressed',String(option===button))
  refresh()
 }
 input.oninput=()=>{note=input.value.slice(0,160);refresh()}
}
