// Session-only prototype. Store one immutable simulation per product and metal.
// No gateway, order, payment status or personal contact information is collected.
const depositKey20=(p,t)=>'deposit:'+p.id+':'+t.metal
function depositForTier20(p,tier){
 const amount=depositAmount19(p)
 if(!amount||!tier||!p.tiers.includes(tier))return null
 const r=quoteCache9(depositKey20(p,tier))
 if(!r||r.id!==p.id||r.metal!==tier.metal||r.price!==tier.price||r.amount!==amount||
    typeof r.ref!=='string'||!/^DEMO-[A-Z0-9]{7,16}$/.test(r.ref)||
    typeof r.change!=='string'||r.change.length>160||
    !(r.budget===''||quickBudgets9.includes(r.budget))||
    !(r.due===''||typeof r.due==='string'&&/^\d{4}-\d\d-\d\d$/.test(r.due)&&!isNaN(Date.parse(r.due))))return null
 return r
}
function depositRecord20(p){return depositForTier20(p,chosenTier13(p))}
function depositChoice20(p,tier){
 const q=quickOptions9(p.id)
 return {id:p.id,metal:tier.metal,price:tier.price,amount:depositAmount19(p),change:q.change.trim(),budget:q.budget,due:q.due,view24:quoteView24(p)}
}
function showDeposit19(p,done=false){
 const amount=depositAmount19(p),tier=chosenTier13(p)
 if(!amount||!tier)return done?undefined:message6(p)
 if(depositRecord20(p))return resumeDeposit20(p)
 if(!done)return message6(p)
 const r=depositChoice20(p,tier)
 const unique=p.id.toUpperCase()+(tier.metal==='Brass'?'B':'S')+Date.now().toString(36).slice(-5).toUpperCase()
 const record={...r,share38:$('include38')?.checked===true,ref:'DEMO-'+unique}
 quoteCache9(depositKey20(p,tier),record)
 return depositProgress20(p,record)
}
function resumeDeposit20(p){
 const r=depositRecord20(p)
 if(!r)return
 if(typeof page!=='undefined'&&page?.id===p.id&&page.panel!=='deposit')return visitPanel('deposit')
 return depositProgress20(p,r)
}
function depositPiece20(p,r){
 return `<div class="identity6 d20Piece"><img src="${A[p.id]}" alt=""><div>
 <strong>${esc(p.name)}</strong><small>${esc(r.metal)} + moissanite</small><small>${esc(p.basis)}</small></div></div>`
}
// Long notes must not push the price calculation or cancellation terms out of sight.
function request37(r){
 const rows=[['Your idea',r.change],['Budget',r.budget],['Requested by',r.due&&dueLabel9(r.due)]].filter(([,value])=>value)
 return rows.length?`<dl class="d20Request">${rows.map(([label,value])=>`<div><dt>${label}</dt><dd dir="auto">${esc(value)}</dd></div>`).join('')}</dl>`:''
}
function depositContact20(p,r,channel='text'){
 const intro=r.ref?`Hi! Can we discuss my ${p.name} design?`:
  `Hi! Could you confirm the price, payment steps and refund terms for the ${p.name}?`
 const info=r.share38!==true||quoteCache9('share39:'+p.id)===false?'':[r.change,r.budget&&'Budget '+r.budget,r.due&&'Requested by '+dueLabel9(r.due)].filter(Boolean).join(' · ')
 const basis=[p.basis,r.metal+' with moissanite',cash(r.price)+' (demo estimate)'].join(' · ')
 const ref=r.ref?`${r.ref} · ${cash(r.amount)} deposit simulation only. No payment made.`:''
 const summary=[intro,basis,info,ref].filter(Boolean).join('\n')
 const view=r.view24||''
 const body=joinMessage6(view?addContext21(p,summary,view):summary,productRef24(p,view))
 const subject='365D4U · '+p.name+(r.ref?' · '+r.ref:'')
 return esc(igURL(channel,body,igAppleMobile(navigator),subject))
}
function depositProgress20(p,r){
 const art=p.family==='Photos'?'photo':p.id==='h43'?'logo':''
 const ask=art?`Attach your ${art} in your messaging app.`:r.change&&r.share38===true&&quoteCache9('share39:'+p.id)!==false?'Your design notes are in the draft.':'Include your idea and preferred size.'
 const note=`${ask} Confirm the design and price with our team before the first drawing.`
 const other=(channel,label)=>`<a href="${depositContact20(p,r,channel)}" target="${channel==='wa'?'_blank':'_top'}" rel="noopener noreferrer nofollow">${label}</a>`
 openPanel(p.id,'deposit','Your design',`<div class="scroll6 d20Panel d20Progress">
 <div class="d20Ref"><span>${I.CircleCheck} Preview saved</span><b>${r.ref}</b></div>
 ${depositPiece20(p,r)}
 <ol class="d20Steps" aria-label="Design preview">
  <li>${I.CircleCheck}<div><b>Simulated ${cash(r.amount)} deposit</b><p>No payment was taken. No order was created or design started.</p></div></li>
  <li aria-current="step">${I.MessageCircle}<div><b>Next · Text our team</b><p>${note}</p></div></li>
  <li>${I.PencilRuler}<div><b>Review your first drawing</b><p>On a real order, you’ll review the design before the next payment.</p></div></li>
 </ol>
 ${request37(r)}
 <small class="d20Local">Find this preview in Me during this tab session.</small></div>
 <div class="fixed6 d20Dock"><small>Demo reference included · Send in your app</small>
 <a class="cta d20Text" href="${depositContact20(p,r)}" target="_top" rel="noreferrer noopener">${I.MessageCircle} Message Us</a>
 <div class="d20Actions">${other('wa','WhatsApp')}${other('email','Email')}<button type="button" data-act="close">Keep browsing</button></div></div>`)
}
