// Product and policy evidence from the development storefront snapshot.
// Delivery prices are examples in this local experience, never a live quote.
const pages8={
 reviews:'https://testmedusa.365d4u.com/customer-says',
 returns:'https://testmedusa.365d4u.com/refund_returns',
 shipping:'https://testmedusa.365d4u.com/shipping-policy',
 process:'https://testmedusa.365d4u.com/custom-jewelry-process',
 timeline:'https://testmedusa.365d4u.com/timeline#CD26JUL1393'
}
const source8=(key,label)=>`<a class="evidence8" href="${pages8[key]}" target="_blank" rel="noopener noreferrer">${label} ${I.ArrowUpRight}</a>`
const forYouIds8=()=>matches({type:'all',kind:'all',facet:'All',sort:'featured'}).map(p=>p.id)
function spec8(p){
 return ({
  r9:'US 9 · Brass · Cubic zirconia',
  h6:'1.5″ · Brass · Moissanite',
  s7:'7 in × 5 mm · Silver · Pink CZ',
  s8:'20 in × 3 mm · Silver · Moissanite',
  r1:'Confirm size, stones & chain · '+(options6.r1.metal[picked6.r1?.[0]]||'Brass or S925 silver')
 })[p.id]||''
}
function searchCatalog8(query){
 const clean=t=>t.toLowerCase().replace(/(\d)(mm|in)\b/g,'$1 $2').replace(/[^a-z0-9.]+/g,' ').trim()
 const terms=clean(query).split(/\s+/).filter(Boolean)
 return products.filter(p=>{
  const opt=options6[p.id],extra=opt?[...opt.metal,...opt.finish].join(' '):''
  const line=[p.name,p.id==='h4'?'CD24JUL147':'',p.cat,p.desc,p.family,pInfo(p),sub(p),p.kind,p.kind==='custom'&&p.tiers?'brass 925 silver moissanite '+p.tiers.map(t=>t.price).join(' '):'',about6[p.id]||'',spec8(p),extra,preset6[p.id]||'',notes[p.id]||''].join(' ')
  const words=clean(line+(/\bcz\b|cubic zirconia/i.test(line)?' CZ cubic zirconia':'')+(line.includes('S925')?' 925 sterling silver':''))
  return terms.every(t=>words.includes(t))
 })
}
function checkSpec11(p){
 if(!['r1','h6'].includes(p.id))return ''
 return `<button type="button" class="checkSpec11" data-act="stones9" aria-haspopup="dialog">${p.id==='r1'?'Check stones &amp; chain':'Check chain options'} ${I.ArrowUpRight}</button>`
}
function viewerTrust8(p){
 if(p.kind!=='ready')return ''
 return `<div class="reassure8 stock8">
  <div class="under9"><button class="fast9" data-act="delivery:${p.id}" aria-label="Delivery & returns">${I.Truck} <span data-standard10="${p.id}">${standardLabel10(p.id)}</span> ${I.ChevronRight}</button>
  <button data-act="alternative:${p.id}">${altLabel9(p,true)} ${I.ArrowUpRight}</button></div></div>`
}
const topicNames8=['Pricing','Timing','Custom options','Sizing','Shipping','Materials','Returns']
function askByTopic8(i){
 const p=item(page.id)
 if(!p||!viewer)return
 visitPanel(p.kind==='custom'?'message':'ask',topicNames8[Number(i)]||'')
}
function answers8(p,prompts){
 const tier=chosenTier13(p)
 const cost=tier?`Your selection · ${tier.metal} + moissanite · ${cash(tier.price)} (demo estimate).`:
  'Moissanite · '+pInfo(p)+'. Size, metal and stones affect your final quote.'
 const dep=depositAmount19(p)?` The ${cash(depositAmount19(p))} deposit goes toward your total.`:''
 const answers=p.kind==='custom'?
 [cost+dep,'Allow about 3–4 weeks for production, plus delivery. Ask us to check your date.',isLetter(p)?'Tell us the name or initials, lettering style and finish you have in mind.':'Share the shape, size or finish you’d like. We’ll confirm what’s possible before quoting.']:
 [spec8(p)+'.','Transit times depend on the carrier. Check delivery options or ask us about a specific date.',p.tiers?detailText13(p):about6[p.id]]
 return `<div class="faq8">${prompts.map(([topic,question],i)=>`<details><summary>${esc(question)} ${I.ChevronDown}</summary><p>${esc(answers[i])}</p><button ${contactAttrs41(privateText20(p,question),'365D4U · '+p.name)}>Message Us ${I.ChevronRight}</button></details>`).join('')}</div><small>Start a comment</small>`
}
function delivery8(p){
 const sku=skuFor(selectedKey6(p.id)),rates=shippingRates8(sku.price)
 openPanel(p.id,'delivery','Delivery & returns',`<div class="scroll6 delivery8">
 ${identity6(p,`${needsMetal18(p.id)?'From ':''}${cash(sku.price)} · ${selectedOption10(p.id)}`)}
 <p class="notice8">${needsMetal18(p.id)?'U.S. example for the brass version. Delivery cost varies by metal.':'Example arrival dates · One piece to the U.S.'}</p>
 <div class="rates8">${rates.map((x,i)=>`<div><b>${x.name}</b><span>${eta9(x)}<small>${x.window} in transit</small>${i===1?fasterBadge43(rates):''}</span><strong>${cash(x.fee)}</strong></div>`).join('')}</div>
 <p>Includes 1–2 business days to ship. U.S. street addresses only. Dates and fees are examples.</p>
 <button class="askDate8" data-act="askNext9" aria-haspopup="dialog">${I.Headphones} Ask about a delivery date ${I.ArrowUpRight}</button>
 <h3>${I.Undo2} Eligible returns</h3><p>Contact us within 14 days of signing for delivery to check return or exchange eligibility before sending anything back.</p>
 <h3>${I.ShieldCheck} 18-month limited warranty</h3><p>Covers eligible manufacturing defects. Ask about exclusions for gifts.</p>
 <div class="policy8">${source8('shipping','Shipping policy')}${source8('returns','Returns & care')}</div>
 </div><div class="fixed6"><button class="cta" data-act="details:${p.id}">Back to options ${I.ChevronRight}</button></div>`)
}
function studioTile8(){
 return `<article class="pin insert studioCard8"><a href="#studio" aria-label="Inside 365D4U — finished work and client feedback"><div class="miniShot8"><img loading="lazy" alt="Rose-tone AGS pendant" src="${A.finished8}"></div><div><small>Inside 365D4U</small><h2>Made <em>for you.</em></h2><span>See finished work ${I.ArrowUpRight}</span></div></a></article>`
}
function trustPage8(p){
 const custom=p?.kind==='custom',action=p?'#watch/'+p.id+(custom?'/message':'/details'):'#shop/custom'
 const label=p?(custom?'Get a Quote':'View options'):'Explore custom pieces'
 const deposit=custom&&p.dep?`For ${esc(p.name)}, the ${cash(p.dep)} design deposit counts toward your total.`:'We confirm the deposit with your quote. It counts toward the total.'
 const steps=[
  ['Get a Quote','Tell us your idea, size and finish. '+deposit],
  ['Review the design','Check the sketch and 3D mock-up before production. Production typically takes 3–4 weeks.'],
  ['See the finished piece','Review the final video before your jewelry ships.']
 ]
 return `<main class="trust8"><div class="subTop">${bareBack()}<a href="#story">Studio case ${I.ArrowUpRight}</a></div>
 <section class="cover8"><img src="${A.finished8}" alt="Finished AGS pendant with a rose-tone setting"><div><small>Custom jewelry</small><h1>Inside <em>365D4U</em></h1><p>Three letters, set in rose tones.</p>${source8('timeline','View the finished piece')}</div></section>
 <div class="trustCols8"><section class="reviewQuote8"><div class="rating8">Store review</div><blockquote>“The communication before each process made the transaction much more trustworthy.”</blockquote>${source8('reviews','Read customer reviews')}</section>
 <section class="steps8"><small>Custom orders</small><h2>What you approve</h2>
 ${steps.map(([title,description],i)=>`<div><span>0${i+1}</span><section><h3>${title}</h3><p>${description}</p></section></div>`).join('')}
 <a class="case8" href="#story"><img alt="Wrapped Initial" src="${A.h23}"><span><strong>From sketch to reality</strong>See the design study &amp; final film</span>${I.ArrowRight}</a></section></div>
 ${ordersLink9()}<section class="lens8"><div><small>Studio close-ups</small><h2>See the details</h2></div>
 <div class="filmPair8">${['h48','h23'].map((id,k)=>`<a href="#watch/${id}"><div><img loading="lazy" alt="${esc(item(id).name)}" src="${A[id]}">${I.ArrowUpRight}</div><strong>${k?'Side lettering':'In hand'}</strong><p>${esc(item(id).name)}</p></a>`).join('')}</div></section>
 <section class="sourceLinks8">${source8('process','Custom process')}${source8('returns','Returns & care')}${source8('shipping','Shipping')}</section>
 <div class="trustAction8">${p?`<img alt="" src="${esc(p.kind==='ready'&&!needsOptions18(p.id)?stockImg43(p.id,selectedKey6(p.id)):A[p.id])}"><strong>${esc(p.name)}</strong>`:''}<a class="cta" href="${action}">${label} ${I.ArrowUpRight}</a></div>
 </main>`
}
