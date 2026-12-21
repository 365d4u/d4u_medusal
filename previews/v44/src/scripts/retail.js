const options6={
 r1:{metal:['Brass','S925 silver'],finish:['14K gold color','Rose gold color','White gold color','White & rose two-tone'],amount:[290,390]},
 s8:{metal:['Silver'],finish:['14K gold color','White gold color'],amount:[499]}
}
const preset6={r9:'US 9 · Brass · CZ · Two-tone',h6:'1.5 in · Rose gold color',s7:'5 mm × 7 in · Pink CZ'}
// The catalog does not confirm the stones or chain for this cross.
const crossDemo22='Stones & chain unconfirmed'
const dispatch22='Ships in 1–2 business days (demo)'
const stockNotes22={
 r9:{fit:'US 9 only · Brass · CZ',option:'US 9 only · Brass · Cubic zirconia · Two-tone'},
 h6:{fit:'1.5″ · Brass · Moissanite',option:'1.5″ · Brass · Moissanite · Pendant only',bag:'Brass · Moissanite · Pendant only'},
 s7:{fit:'7″ · Silver · Pink CZ · 5 mm',option:'7″ × 5 mm · Silver · Pink CZ · Rose tone',bag:'Silver · Rose gold color'},
 s8:{fit:'20″ × 3 mm · Silver · Moissanite',option:'20″ × 3 mm · Silver · Moissanite',bag:'20″ × 3 mm · Moissanite'},
 r1:{fit:'Ask about stones & chain',option:crossDemo22,bag:''}
}
// A one-piece estimate, using the same standard rate and calendar as the bag.
// Show both possible fees before the shopper selects a base metal.
function shipping24(id){
 const prices=needsMetal18(id)?options6[id].amount:[skuFor(selectedKey6(id)).price]
 const rates=prices.map(price=>shippingRates8(price)[0])
 const low=Math.min(...rates.map(r=>r.fee)),high=Math.max(...rates.map(r=>r.fee))
 return cash(low)+(high===low?'':'–'+high)+' · '+eta9(rates[0])
}
function fitLink24(p){
 if(!['r9','s7','s8'].includes(p.id)||typeof readyReply24!=='function')return ''
 const title=p.id==='r9'?'Other sizes?':'Other lengths?'
 return `<button class="fitLink24" data-fit24="${p.id}" ${contactAttrs41(readyReply24(p),'365D4U · '+p.name+' sizing')}>${title} ${I.ChevronRight}</button>`
}
function updateFitLink24(id){
 const link=document.querySelector('#reel [data-fit24="'+id+'"]')
 if(link)link.dataset.inquiry41=readyReply24(item(id))
}
function stockMeta22(p){
 const id=p.id,info=stockNotes22[id]
 if(!info)return ''
 const scope=id==='h6'?'<span class="scope22">Pendant only</span>':''
 const fit=id==='s8'&&!needsOptions18(id)?info.bag:info.fit
 const eta=shipping24(id)
 return scope+`<span class="fit18 stockFit22">${esc(fit)}</span>
 <button type="button" data-act="delivery:${id}" aria-haspopup="dialog" class="dispatch22 eta24" aria-label="U.S. shipping and estimated arrival for one piece, ${eta} (demo). See delivery and returns.">${I.Truck} ${eta} (demo) ${I.ChevronRight}</button>${fitLink24(p)}`
}
const picked6={}
// Only entries in options6 and preset6 are orderable. Comparison prices and
// alternate materials are quote requests, never SKU candidates.
for(const opt of Object.values(options6))opt.originalCount=opt.metal.length
function skuFor(key){
 if(typeof key!=='string')return null
 const [id,m,f]=key.split('-'),p=item(id),opt=options6[id]
 if(p?.kind!=='ready')return null
 if(!opt)return preset6[id]&&key===id?{p,price:p.price,option:preset6[id],demo:false}:null
 if(!/^[a-z0-9]+-\d-\d$/.test(key)||!opt.metal[m]||!opt.finish[f])return null
 return {p,price:opt.amount[m],option:opt.metal[m]+' · '+opt.finish[f],demo:false}
}
function skuKey13(id,metal=0,finish=0){
 return preset6[id]&&Number(metal)===0&&Number(finish)===0?id:[id,metal,finish].join('-')
}
// Missing options may supply a starting price, never a purchasable selection.
function selectedKey6(id){
 const [metal=0,finish=0]=picked6[id]||[]
 return skuKey13(id,metal,finish)
}
function selectedOption10(id){
 if(needsMetal18(id))return ['Metal undecided',options6[id].finish[picked6[id]?.[1]]].filter(Boolean).join(' · ')
 if(needsFinish12(id))return options6[id].metal[picked6[id]?.[0]??0]
 return skuFor(selectedKey6(id))?.option||''
}
function standardLabel10(id){
 if(needsMetal18(id))return 'Delivery cost depends on metal'
 const rate=shippingRates8(skuFor(selectedKey6(id)).price)[0]
 return rate.name+' · '+cash(rate.fee)+' · '+eta9(rate)
}
function priceLine6(p){
 if(p.kind!=='ready')return pInfo(p)
 return `<span data-amount="${p.id}" aria-live="polite">${cash(skuFor(selectedKey6(p.id)).price)}</span>`
}
function needsFinish12(id){
 return options6[id]?.finish.length>1&&picked6[id]?.[1]===undefined
}
function needsMetal18(id){
 return options6[id]?.metal.length>1&&picked6[id]?.[0]===undefined
}
function needsOptions18(id){
 return needsMetal18(id)||needsFinish12(id)
}
function nextOption37(id){
 if(needsMetal18(id))return 'Choose a metal'
 if(needsFinish12(id))return 'Choose a finish'
 return ''
}
function purchaseLabel12(id){
 const step=nextOption37(id)
 if(step)return `${I.ChevronUp} ${step}`
 return `${I.ShoppingBag} Add to Bag · ${cash(skuFor(selectedKey6(id)).price)}`
}
function finishLabel14(opt,finish){
 return opt.finish[finish]?'Finish · '+colorLabel17(opt.finish[finish]):'Finish color'
}
function colorLabel17(s){
 return ({'14K gold color':'Gold tone','White gold color':'White tone','Rose gold color':'Rose tone','White & rose two-tone':'Two-tone'})[s]||s
}
function optionFields6(p){
 const id=p.id,opt=options6[id]
 if(p.kind!=='ready'||!opt)return ''
 const pair=picked6[id]||[]
 const metal=opt.metal.length===1?'':`<div class="metalChoice18" role="group" aria-label="Base metal">
 <b role="status">Base metal</b>
 ${opt.metal.map((s,i)=>`<button type="button" data-act="metal18:${i}" data-metal18="${i}" aria-label="${esc(s)} · ${cash(opt.amount[i])}" aria-pressed="${i===pair[0]}">
 <i aria-hidden="true">${I.Check}</i><span>${esc(s)}</span><strong>${cash(opt.amount[i])}</strong></button>`).join('')}
 </div>`
 const shades={'14K gold color':'gold','White gold color':'white','Rose gold color':'rose','White & rose two-tone':'mix'}
 return `<div class="opts8" data-opts8="${id}">${metal}
 <div class="optsNote8"><b role="status">${esc(finishLabel14(opt,pair[1]))}</b><span data-shown43="${id}" aria-live="polite">${finishNote43(id)}</span></div>
 <div class="shades8" role="group" aria-label="Finish">${opt.finish.map((s,i)=>`<button type="button" data-act="finish8:${i}" data-tone8="${i}" aria-label="${esc(colorLabel17(s))}" aria-pressed="${i===pair[1]}"><i class="${shades[s]}"></i><span>${esc(colorLabel17(s))}</span></button>`).join('')}</div></div>`
}
function syncSku8(id){
 const pair=picked6[id]||[],opt=options6[id],sku=skuFor(selectedKey6(id))
 if(!sku||!opt)return
 for(const group of document.querySelectorAll(`[data-opts8="${id}"]`)){
  for(const b of group.querySelectorAll('[data-metal18]'))b.setAttribute('aria-pressed',+b.dataset.metal18===pair[0])
  for(const b of group.querySelectorAll('[data-tone8]'))b.setAttribute('aria-pressed',+b.dataset.tone8===pair[1])
  if(pair[0]!==undefined&&opt.metal.length>1){
   group.classList.remove('needMetal18')
   group.querySelector('.metalChoice18 b').textContent='Base metal'
  }
  if(pair[1]!==undefined)group.classList.remove('needFinish10')
  if(!group.classList.contains('needFinish10'))group.querySelector('.optsNote8 b').textContent=finishLabel14(opt,pair[1])
 }
 syncFinish43(id)
 refreshFloating(sku.p)
 const verify=$('verifyAsk42')
 if(verify&&isInquiryOnly42(sku.p))verify.dataset.inquiry41=verifyBody42(sku.p)
 for(const b of document.querySelectorAll(`[data-act="buyNow:${id}"]:not(.floatAction)`))b.innerHTML=purchaseLabel12(id)
 for(const b of document.querySelectorAll(`.fixed6 [data-confirm36="${id}"]`)){
  b.innerHTML=stockButton36(id,b.dataset.act.split(':')[0],true)
 }
 for(const status of document.querySelectorAll(`[data-choice37="${id}"]`))status.innerHTML=stockChoice37(id)
 for(const label of document.querySelectorAll(`[data-total36="${id}"]`))label.textContent=(needsMetal18(id)?'From ':'')+cash(sku.price)
 for(const price of document.querySelectorAll(`[data-amount="${id}"]`))price.textContent=cash(sku.price)
 for(const n of document.querySelectorAll(`[data-spec8="${id}"]`))n.textContent=spec8(sku.p)
 for(const n of document.querySelectorAll(`[data-standard10="${id}"]`))n.textContent=standardLabel10(id)
 for(const n of document.querySelectorAll(`[data-eta24="${id}"]`))n.textContent=shipping24(id)
 for(const n of document.querySelectorAll(`.stock19 [data-fit24="${id}"]`))n.dataset.inquiry41=readyReply24(sku.p)
}
function setSku8(id,index,value){
 if(id!==page.id||!options6[id]||(index!==0&&index!==1))return
 if(!/^\d$/.test(String(value)))return
 const pair=(picked6[id]||(options6[id].metal.length===1?[0]:[])).slice()
 pair[index]=Number(value)
 if(!skuFor(skuKey13(id,pair[0],pair[1]??0)))return
 picked6[id]=pair
 if(index===1)previewFinish43(id,pair[1])
 syncSku8(id)
}
function waitForOption36(id){
 if(!needsOptions18(id))return false
 const group=(modal.open?modal:document).querySelector(`[data-opts8="${id}"]`)
 if(!group)return true
 const metal=needsMetal18(id)
 group.classList.add(metal?'needMetal18':'needFinish10')
 group.querySelector(metal?'.metalChoice18 b':'.optsNote8 b').textContent=metal?'Choose a base metal':'Choose a finish'
 const target=group.querySelector(metal?'[data-metal18]':'[data-tone8]')
 target.scrollIntoView?.({block:'nearest'})
 target.focus({preventScroll:true})
 return true
}
// Legacy Add to Bag handlers outside the viewer.
function buyNow(id){
 if(isInquiryOnly42(id)||item(id)?.kind!=='ready'||waitForOption36(id))return
 addSku(selectedKey6(id))
}
function purchase36(id,intent){
 if(isInquiryOnly42(id)||!viewer||page.id!==id||item(id)?.kind!=='ready'||!['add36','buy36'].includes(intent))return
 if(needsOptions18(id)&&!['variants','details'].includes(page.panel))return visitPanel('variants',intent)
 if(waitForOption36(id))return
 const key=selectedKey6(id)
 if(!skuFor(key))return
 if(intent==='buy36')return expressCheckout36(key)
 addSku(key)
}
// Opening the title keeps both purchase choices. One caption serves the pair.
function stockChoice37(id){
 const step=nextOption37(id)
 if(step)return `<span class="pending37">${I.ChevronUp} ${step}</span>`
 const [metal,finish]=picked6[id],opt=options6[id]
 return I.Check+' '+esc(opt.metal[metal]+' · '+colorLabel17(opt.finish[finish]))
}
function stockButton36(id,intent,confirm){
 if(confirm&&nextOption37(id))return stockChoice37(id)
 const action=intent==='buy36'?'Buy Now':I.ShoppingBag+' Add to Bag'
 return action+(confirm?' · '+cash(skuFor(selectedKey6(id)).price):'')
}
// The reel offers an immediate purchase or a question about this piece.
function stockActions36(p){
 const inquiry=isInquiryOnly42(p)
 const action=inquiry?`<button type="button" class="action36 alt36" data-act="variants:${p.id}" aria-haspopup="dialog">View options ${I.ChevronUp}</button>`:
  `<button type="button" class="action36 main36" data-act="buy36:${p.id}" aria-haspopup="dialog" aria-describedby="meta18">Buy Now</button>`
 return `<button type="button" class="action36 ${inquiry?'main36':'alt36'}" data-act="message34" aria-label="Message Us about ${esc(p.name)}" aria-haspopup="dialog" aria-describedby="meta18">${I.Headphones} Message Us</button>
 ${action}`
}
// Customers can still add the selected SKU from the product title sheet.
function stockSheetActions41(p,intent){
 if(isInquiryOnly42(p))return ''
 const single=['add36','buy36'].includes(intent)
 const caption=!single&&options6[p.id]?
  `<div id="choice37" data-choice37="${p.id}" role="status">${stockChoice37(p.id)}</div>`:''
 const attrs=single?' data-confirm36="'+p.id+'" aria-live="polite"':caption?' aria-describedby="choice37"':''
 return caption+(single?[intent]:['add36','buy36']).map(act=>
  `<button type="button" class="action36 ${single||act==='buy36'?'main36':'alt36'}" data-act="${act}:${p.id}"${attrs} aria-haspopup="dialog">${stockButton36(p.id,act,single)}</button>`
 ).join('')+(intent==='buy36'?expressBagLink42(p):'')
}
function addSku(key){
 const sku=skuFor(key)
 if(!sku||isInquiryOnly42(sku.p))return
 cart[key]=(cart[key]||0)+1
 saveCart8();badges()
 if(viewer&&page.id===sku.p.id&&page.panel!=='bag')visitPanel('bag')
 else bag()
}

function stockSheet19(p,intent=''){
 if(isInquiryOnly42(p))return verifySheet42(p)
 if(p?.kind!=='ready'||!skuFor(selectedKey6(p.id)))return
 const id=p.id,multi=Object.hasOwn(options6,id)
 const description=stockNotes22[id].option
 const check=checkSpec11(p)
 const info=`<div class="stockInfo11"><span>${dispatch22} · One piece to the U.S.</span><span data-standard10="${id}">${standardLabel10(id)}</span></div>
 ${readyGroups11(p,true)}
 <a class="row11 next11 relatedFocus" href="#similar/${id}">${I.Search}<span>Similar pieces</span>${I.ArrowUpRight}</a>`
 const title=!multi?'Ready to ship':intent==='buy36'?'Buy Now':intent==='add36'?'Add to Bag':'Choose options'
 openPanel(id,'variants',title,`<div class="scroll6 variants17 stock19${multi?'':' single19'}">
 <div class="summarySku36">${identity6(p,description,multi)}<strong aria-live="polite" data-total36="${id}">${needsMetal18(id)?'From ':''}${cash(skuFor(selectedKey6(id)).price)}</strong></div>
 <button type="button" class="ship22 ship24" data-act="delivery:${id}" aria-haspopup="dialog">${I.Truck}<span>U.S. delivery · <span data-eta24="${id}" aria-live="polite">${shipping24(id)}</span> (demo)</span>${I.ChevronRight}</button>
 ${fitLink24(p)}
 ${optionFields6(p)}
 ${check?`<div class="check17">${id==='r1'?'<span class="specDemo22">Demo specs</span>':''}${check}</div>`:''}
 <div class="details11">${detailRow11('Ruler','Size &amp; shipping',info)}</div>
 </div><div class="fixed6"><div class="actions36 sheetBuy36">${stockSheetActions41(p,intent)}</div></div>`)
 // A tall sheet grows up from the bottom. Keep the newly opened section in view.
 const fold=modal.querySelector?.('.stock19 details')
 fold?.addEventListener?.('toggle',()=>{
  if(!fold.open||!fold.isConnected)return
  const scroller=fold.closest('.scroll6')
  const box=scroller.getBoundingClientRect(),row=fold.getBoundingClientRect()
  scroller.scrollTop+=Math.max(0,Math.min(row.top-box.top,row.bottom-box.bottom))
 })
}
function variants17(p){
 return stockSheet19(p)
}
