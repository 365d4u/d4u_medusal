function caseDate9(o){
 return new Date(o.completedOn+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})
}
function orderPin9(n){
 const o=clientOrders[(n+1)%clientOrders.length]
 return `<article class="pin insert orderPin9"><a href="#orders/${o.id}" aria-label="View completed client order, ${esc(o.title)}">
 <div><img src="${A[o.id]}" alt="${esc(o.title)}" loading="lazy"><span>${I.Images} Client order</span></div>
 <section><small>Finished ${caseDate9(o)}</small><h2>${esc(o.title)}</h2><b>View the piece ${I.ArrowUpRight}</b></section></a></article>`
}
function ordersLink9(){
 return `<a class="studioRow8 clientLink9" href="#orders"><div>${clientOrders.slice(0,3).map(o=>`<img src="${A[o.id]}" alt="">`).join('')}</div><span>Client orders<small>See finished custom pieces</small></span>${I.ArrowUpRight}</a>`
}

function orderDetails10(id){
 const o=clientOrders.find(o=>o.id===id)
 if(!o)return
 const prompt=o.idea||['Pick the letters and how they fit together.','Keep the links and choose your own charms and finish.','Choose a new center motif or a different link size.','Pick your letter and a detail to frame it.'][clientOrders.indexOf(o)]
 openPanel(o.id,'caseInfo','Order details',`<div class="scroll6 caseInfo10">
  <div class="identity6"><img src="${A[o.id]}" alt=""><div><strong>${esc(o.title)}</strong><small>Completed ${caseDate9(o)}</small></div></div>
  <p>${esc(o.description)}</p>
  <a class="line6" href="${o.url}" rel="noopener noreferrer" target="_blank">${I.ReceiptText} View order #${o.id} ${I.ArrowUpRight}</a>
  <h3>Make it yours</h3><p>${prompt}</p>
  <a class="line6" href="#studio">${I.DraftingCompass} How custom orders work ${I.ChevronRight}</a>
 </div><div class="fixed6"><button class="cta" data-act="orderQuote:${o.id}">${I.MessageCircleMore} Customize a similar one</button></div>`)
}
function priceExamples9(p){
 openPanel(p.id,'examples','Custom price guide',`<div class="scroll6 priceList9">
 ${identity6(p,'Custom · 3–4 weeks to make')}
 <p><b>Reference design</b><br>${esc(p.basis)}</p>
 <p>Bigger pieces, detailed lettering and more stones can raise the price. Tap the piece name to compare brass and sterling silver with moissanite.</p>
 <p>We price solid gold and lab-grown diamonds separately.</p>
 <aside>${p.dep?'The '+cash(p.dep)+' design deposit counts toward your total. Confirm your quote and deposit terms with us.':'We’ll confirm your deposit with your quote.'}</aside>
 </div><div class="fixed6"><button class="cta" data-act="budget:${p.id}">${I.MessageCircleMore} Ask about my budget</button></div>`)
}
function skuSpecs9(p,flat=false){
 const opt=options6[p.id],finishes=opt?.finish.map(s=>s.replace(' color','')).join(' / '),rows={
 r9:[['Size','US 9 only'],['Metal','Gold-plated brass'],['Stones','Cubic zirconia (CZ)'],['Center stone','12 × 8 mm'],['Finish','White & rose two-tone'],['Weight','28.3 g']],
 h6:[['Height','1.5″ excluding bail'],['Metal','Gold-plated brass'],['Stones','Moissanite'],['Finish','Rose gold color'],['Weight','21.5 g']],
 r1:[['Height','2″ excluding bail'],['Metal','Brass or S925 silver'],['Finish colors',finishes],['Stones & chain','Unconfirmed']],
 s7:[['Fit','7″ long · 5 mm wide'],['Metal','Gold-plated silver'],['Stones','Pink cubic zirconia'],['Finish','Rose gold color'],['Weight','16.2 g']],
 s8:[['Fit','20″ long · 3 mm wide'],['Metal','Gold-plated silver'],['Stones','Moissanite'],['Finish colors',finishes],['Weight','30 g']]
 }[p.id]
 const notice=p.id==='r1'?'Sample finish shown. Ask us to confirm the stones and whether a chain is included before ordering.':p.id==='h6'?'Ask which chain options are available.':opt?.finish.length>1?'Sample finish shown.':''
 const table=`<dl class="specTable11">${rows.map(([k,v])=>`<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`
 const content=table+(notice?`<p>${notice}</p>`:'')+`<button class="text11" data-act="alternative:${p.id}">${altLabel9(p)} ${I.ArrowUpRight}</button>`
 return flat?content:detailRow11('Ruler','Size, materials &amp; finish',content)
}
function altLabel9(p,brief=false){
 const label=({r9:'Need another size?',h6:'Another size or color?',r1:'Another size?',s8:'Another length?',s7:'Another length?'})[p.id]
 return brief?label:({r9:'Ask about a different ring size',s8:'Customize the length or color',s7:'Customize the length or color'})[p.id]||'Customize the size or color'
}
function waitingBag9(){
 const lines=laterRows9()
 if(!lines.length)return ''
 return `<section class="laterShelf9"><h2>Saved for later</h2>${lines.map(({key,n})=>{
 const s=skuFor(key),p=s.p
 return `<article><img src="${A[p.id]}" alt=""><div><strong>${p.name} · ${cash(s.price*n)}</strong><p>${esc(s.option)} · Qty ${n}</p><div><button data-act="laterBack:${key}">${I.ShoppingBag} Move to bag</button><button data-act="laterDelete:${key}">Remove</button></div></div></article>`}).join('')}</section>`
}
