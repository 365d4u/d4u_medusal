// Selections belong to a specific custom piece. Stock upgrades are inquiries,
// kept separate from the selected in-stock SKU and the bag.
const preferences13=new Map()
const metals14=['brass','silver']
const panelTiers14=['details','message','budget','prices','metals','deposit','comments','share']
function chosenTier13(p){
 return p?.kind==='custom'?p.tiers[preferences13.get(p.id)]||null:null
}
function pickTier13(p,index){
 if(p?.kind!=='custom'||!p.tiers[index])return
 if(preferences13.get(p.id)===index)return
 preferences13.set(p.id,index)
 syncTier13(p)
 if(typeof routeState!=='undefined')reflectChoice14(p)
}
function clearTier20(p){
 if(p?.kind!=='custom'||!preferences13.delete(p.id))return
 syncTier13(p)
 if(typeof routeState!=='undefined')reflectChoice14(p)
}
function tierSuffix14(p,panel){
 if(!chosenTier13(p)||panel&&!panelTiers14.includes(panel))return ''
 return '?tier='+metals14[preferences13.get(p.id)]
}
function reflectChoice14(p){
 if(!viewer||page.id!==p.id||p.kind!=='custom'||page.route!=='watch')return
 const hash=inViewer28(withView21('#watch/'+p.id+(page.panel?'/'+page.panel:'')+tierSuffix14(p,page.panel)))
 if(hash!==entry){
  routeState.hash=entry=hash
  history.replaceState(routeState,'',hash)
  updateTitle()
 }
}
function readChoice14(p,hash){
 if(!p)return
 const token=new URLSearchParams(hash.split('?')[1]||'').get('tier')
 if(p.kind==='custom'){
  const index=metals14.indexOf(token)
  if(index!==-1)preferences13.set(p.id,index)
 } // A stock price link must keep any option already chosen for this piece.
}
function syncTier13(p){
 if(p.kind!=='custom')return
 const selected=chosenTier13(p)
 refreshFloating(p)
 for(const block of document.querySelectorAll(`[data-compare13="${p.id}"]`)){
  block.querySelectorAll('.tier13').forEach((el,i)=>el.setAttribute('aria-pressed',String(p.tiers[i]===selected)))
  if(block.id==='quoteChoices16')block.dispatchEvent(new Event('change'))
 }
}
function summary13(p){
 return `${priceLine6(p)} <i>·</i> Ready to ship`
}
function detailText13(p){return about6[p.id]||captions[p.id]||p.desc}
function tierButtons14(p,selected,action){
 return `<div class="tiles13" role="group" aria-label="Moissanite options">${p.tiers.map((t,i)=>`<button type="button" class="tier13" data-act="${action}:${i}" aria-label="${esc(t.metal)} + Moissanite, ${t.demo?'demo ':''}${cash(t.price)}" aria-pressed="${selected===t}">
 <span class="swatch13">${I.Check}</span><span>${esc(t.metal)}${p.id==='h6'?'<small>'+(t.demo?'Demo':'Original')+'</small>':''}</span><strong>${cash(t.price)}</strong></button>`).join('')}</div>`
}
function premiumLink14(p){
 return `<button class="premium14" type="button" data-act="premium:${p.id}" aria-haspopup="dialog">Solid gold or lab-grown diamonds ${I.ArrowUpRight}</button>`
}
function metalGuide14(){
 return `<div class="guide14">
 <div><b>Brass</b><p>A copper and zinc alloy. The lower-priced option for this design.</p></div>
 <div><b>925 sterling silver</b><p>A precious metal containing 92.5% silver.</p></div>
 </div><p class="finish14"><b>Metal vs. finish</b> The metal is underneath. The finish is the visible color. A gold-colored finish doesn’t mean solid gold.</p>`
}
function compareMetals14(p){
 const stock=p.kind==='ready'
 openPanel(p.id,'metals','Compare metals',`<div class="scroll6 metals14">
 ${identity6(p,'Moissanite · Same design, different base metals')}
 ${metalGuide14()}
 ${premiumLink14(p)}
 </div><div class="fixed6">${stock?`<button class="cta" data-act="options:${p.id}">Get a Quote ${I.ArrowRight}</button>`:primary6(p,'cta')}</div>`)
}
function stockMessage14(p,tier){
 const version=tier?`${tier.metal} with moissanite`:'brass and 925 silver with moissanite'
 const style=p.id==='s8'?'a made-to-order version of the':'the'
 const text=`Hi! Could you confirm price, availability and timing for ${style} ${p.name} (${p.basis}) in ${version}?`
 return typeof addContext21==='function'?addContext21(p,text):text
}
function options14(p){
 if(isInquiryOnly42(p))return verifySheet42(p)
 if(p?.kind!=='ready')return
 const token=new URLSearchParams(location.hash.split('?')[1]||'').get('tier')
 const i=metals14.indexOf(token)
 const tier=p.tiers[i],original=tier&&!tier.demo
 const label=p.id==='h6'?'Original & demo':'Demo estimates'
 const orig={r9:'Brass · CZ · US 9',s7:'Silver · Pink CZ · 7″',s8:'Silver · Moissanite · 20″',r1:'2″ · Confirm stones & chain',h6:'Brass · Moissanite · 1.5″'}[p.id]
 const text=stockMessage14(p,tier)
 const href=typeof productRef24==='function'?productRef24(p):productURL[p.id]
 const channels=original?'':channels8(joinMessage6(text,href),'365D4U · '+p.name+' · Material options',false,false,'Piece reference')
 const chain=p.id==='s8'
 const back=chain?`<button class="backStock14" data-act="variants:${p.id}">Shop the ${cash(p.price)} in-stock chain ${I.ArrowRight}</button>`:`<button class="backStock14" data-act="close">Back to original ${I.ArrowRight}</button>`
 openPanel(p.id,'options','Get a Quote',`<div class="scroll6 consult8 quickSheet10 quickSheet11 optionSheet14">
 ${identity6(p,`${chain?'In stock':'Original'} · ${p.from?'From ':''}${cash(p.price)} · ${orig}`)}
 <section class="compare13"><div class="caption13"><b>${chain?'Made to order · Moissanite':'Moissanite'}</b><small>${label}</small></div>
 ${tierButtons14(p,tier,'offer14')}</section>
 <div class="learn14"><details><summary>Compare metals ${I.ChevronDown}</summary>${metalGuide14()}</details>${premiumLink14(p)}</div>
 ${original?'<p class="quoted14">This is the original piece. You can add it to your bag.</p>':`<p class="quoted14">${chain?'These estimates are for a new custom chain.':tier?'Custom option · Quote required':'Custom options · Request a quote'}</p>
 <details class="tinyPrompt14"><summary>Preview message ${I.ChevronDown}</summary><p>${esc(text)}</p></details>
 <div class="prompt11">${I.MessageCircle}<p>${esc(text)}</p></div>`}
 </div>${original?`<div class="fixed6">${primary6(p,'cta')}</div>`:`<div class="consultDock8 contactDock10 contactDock12">${channels}${back}</div>`}`)
}
function offer14(i){
 const p=item(page.id)
 if(!p||p.kind!=='ready'||page.panel!=='options'||!p.tiers[i])return
 const tier=metals14[i],currentTier=new URLSearchParams(location.hash.split('?')[1]||'').get('tier')
 const hash=inViewer28(withView21('#watch/'+page.id+'/options'+(tier===currentTier?'':'?tier='+tier)))
 routeState.hash=entry=hash
 history.replaceState(routeState,'',hash)
 options14(p)
 updateTitle()
}
