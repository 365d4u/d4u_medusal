const allowedPanel=k=>['variants','options','metals','premium','details','comments','share','message','bag','delivery','ask','alternative','prices','budget','deposit'].includes(k)
function visitPanel(name,askTopic=''){
 if(!viewer||viewer.review||viewer.orders||!allowedPanel(name)||!validPurchasePanel(page.id,name))return
 // Keep the original purchase intent when returning from delivery details.
 if(item(page.id)?.kind==='ready'&&['add36','buy36'].includes(routeState.askTopic)&&
    ((name==='delivery'&&['variants','details'].includes(page.panel))||(name==='details'&&page.panel==='delivery')))askTopic=routeState.askTopic
 const hash=inViewer28(withView21('#watch/'+page.id+'/'+name+tierSuffix14(item(page.id),name))),replace=!!page.panel
 const target={...routeState,hash,askTopic,key:++routeIndex,layer:replace?routeState.layer:true}
 history[replace?'replaceState':'pushState'](target,'',hash)
 showRoute(target)
}
function leavePanel(){
 if(!viewer||!page.panel)return
 if(routeState.layer&&history.length>1){history.back();return}
 const base=inViewer28(withView21('#watch/'+page.id+tierSuffix14(item(page.id),'')))
 delete viewer.finish43
 routeState.hash=entry=base
 history.replaceState(routeState,'',base)
 page=current()
 updateTitle()
}
function displayPanel(panel){
 if(!viewer)return
 const p=item(page.id)
 if(panel==='variants'&&p.kind==='ready')return stockSheet19(p,routeState.askTopic)
 if(panel==='deposit'&&p.kind==='custom')return showDeposit19(p)
 if(panel==='options'&&p.kind==='ready')return options14(p)
 if(panel==='metals')return compareMetals14(p)
 if(panel==='premium')return premium13(p)
 if(panel==='budget'&&p.kind==='custom')return message6(p,'budget')
 if(panel==='prices'&&p.kind==='custom')return priceExamples9(p)
 if(panel==='details')return p.kind==='ready'?stockSheet19(p,routeState.askTopic):details6(p)
 if(panel==='comments')return renderComments(p.id)
 if(panel==='alternative'&&p.kind==='ready')return askPiece8(p,'alternative')
 if(panel==='ask'&&p.kind==='ready')return askPiece8(p,routeState.askTopic||'')
 if(panel==='delivery'&&p.kind==='ready')return isInquiryOnly42(p)?verifySheet42(p):delivery8(p)
 if(panel==='message'&&p.kind==='custom')return message6(p,routeState.askTopic||'')
 if(panel==='bag'&&p.kind==='ready')return bag()
 if(panel==='share')return share6(p)
}
function openPanel(id,kind,title,html){
 closeContact41()
 if(typeof document!=='undefined')document.querySelectorAll?.('.stage5 .gestureHint')?.forEach(h=>h.remove())
 clearToast();suspendFilm()
 if(!modal.open)dialogStart={hash:location.hash,y:scrollY}
 modal.className='v6Panel panel-'+kind
 modal.style.transform='';modal.style.transition=''
 modal.innerHTML=`<div class="handle6" aria-hidden="true"><i></i></div><div class="sheetHead"><h2 id="sheetTitle" tabindex="-1">${title}</h2>${icon('close','X','Close')}</div><div class="body">${html}</div>`
 if(!modal.open)modal.showModal()
 modal.scrollTop=0
 $('sheetTitle').focus({preventScroll:true})
 badges()
}
let sheetPull=null
modal.addEventListener('pointerdown',e=>{
 if(!modal.classList.contains('v6Panel')||!e.target.closest('.handle6,.sheetHead')||e.target.closest('button,input')||e.button!==0)return
 sheetPull={from:e.clientY,when:performance.now(),id:e.pointerId}
 modal.setPointerCapture(e.pointerId)
 modal.style.transition='none'
})
modal.addEventListener('pointermove',e=>{
 if(!sheetPull||sheetPull.id!==e.pointerId)return
 modal.style.transform=`translateY(${Math.max(0,e.clientY-sheetPull.from)}px)`
})
function endPull(e){
 if(!sheetPull||sheetPull.id!==e.pointerId)return
 const dist=e.clientY-sheetPull.from,ms=performance.now()-sheetPull.when
 sheetPull=null
 modal.style.transition='transform .16s ease-out'
 modal.style.transform=''
 if(e.type==='pointerup'&&(dist>71||dist>33&&ms<210))modal.close()
}
modal.addEventListener('pointerup',endPull)
modal.addEventListener('pointercancel',endPull)
modal.addEventListener('close',()=>{sheetPull=null;modal.style.transform='';modal.style.transition=''})
function identity6(p,caption='',preview=false){
 return `<div class="identity6">${preview?stockThumb43(p):`<img src="${p.kind==='ready'?stockImg43(p.id):shot21(p)}" alt="">`}<div><strong>${esc(p.name)}</strong><small>${esc(caption||sub(p)+' · '+pInfo(p))}</small></div></div>`
}
const about6={
 h45:'Choose a number to frame with flowers and a sculpted eagle. The sample shows a 5.',
 h47:'Two Old English initials framed by birds and vines. The sample shows a pair of Rs.',
 h21:'Old English initials with a sculpted bird and stones around the edges. Choose your two letters.',
 h19:'Cuban links with a row of rectangular stones set across each link.',
 h14:'A heart pendant with your name across the center.',
 h18:'A double-band ring that opens into two parts.',
 h25:'Choose two letters to weave together. The sample shows N and G.',
 h42:'A portrait pendant with flowers and a bird framing your photo.',
 h17:'Your name in bold brush lettering, outlined with stones.',
 h39:'A sculpted wrap around a stone-set cross.',
 h20:'A compact name pendant with lettering set in stones.',
 h44:'A raised vine winds around a single initial. The sample shows a B.',
 h16:'Two digits in contrasting colors. The sample uses red and blue cubic zirconia.',
 h5:'Your name set into a 2 mm tennis chain.',
 h43:'A raised logo stands out against a brickwork pattern.',
 h10:'A photo and a name on the same pendant. Tell us which name to include.',
 h15:'Your name on a small heart pendant.',
 h41:'A double-sided medallion with a sculpted skull motif.',
 h12:'A 2 mm tennis necklace with your name at the center.',
 h11:'A portrait pendant made from a photo you choose.',
 h9:'A short name in fine, connected script. The sample reads BRE.',
 s13:'A rosary-style chain with 5 mm tennis links and a cross pendant.',
 h13:'Compact, stone-set lettering for a name of your choice.',
 s14:'A matching tennis chain and bracelet. Ask about 3, 4 or 5 mm widths.',
 r8:'A pair of solitaire studs. Tell us your preferred stone size.',
 h48:'A snake wraps around your initials. The example shows KD.',
 r9:'Pear-shaped center with a halo and two-tone band. Brass and cubic zirconia (CZ). Available in US ring size 9 only.',
 h6:'Rose gold color over brass with mixed-cut moissanite. The cross measures 1.5 inches without the bail.',
 s8:'A 20-inch, 3 mm silver tennis chain set with moissanite. Choose a gold or white gold color.',
 s7:'Pink CZ stones in a rose gold color finish. This silver tennis bracelet measures 5 mm wide and 7 inches long.',
 r1:'A 2-inch cross with stones on the front, sides and back. Photos show a sample finish. Confirm stones and chain before ordering.',
 h4:'A round medallion with raised lettering. Send us your wording and preferred size for a quote.',
 h40:'Stack two letters in a mosaic setting. Choose the initials and tell us how you’d like them arranged.'
}
function detailRow11(iconName,label,content,aside=''){
 return `<details name="pieceGroup11" class="row11">
  <summary>${I[iconName]} <span>${label}</span>${aside}${I.ChevronDown}</summary>
  <div class="sectionBody11">${content}</div>
 </details>`
}
function madeForClients12(p){
 const initials='CD26JUL1393',letter='CD26JUL1308',bracelet='CD26JUL0111',chain='CD25JAN657'
 const group=p.cat==='Bracelets'?[bracelet,chain,initials]:p.cat==='Chains'?[chain,bracelet,initials]:
  p.id==='h23'||p.family==='Names'?[letter,initials,chain]:[initials,letter,chain]
 const photos=group.map(id=>clientOrders.find(o=>o.id===id)).filter(Boolean)
 return `<nav class="clients12" aria-label="Completed client orders">
 <a class="clientsTitle12" href="#orders"><span>Made for our customers</span><small>View all ${I.ArrowRight}</small></a>
 <div>${photos.map(o=>`<a href="#orders/${o.id}" aria-label="View completed client order, ${esc(o.title)}"><img alt="" src="${A[o.id]}"></a>`).join('')}</div>
 </nav>`
}
function customGroups12(p,shared=false){
 const deposit=p.dep?`The <b>${cash(p.dep)} design deposit</b> goes toward your total.`:'We’ll confirm the deposit with your quote.'
 const price=detailRow11('CircleDollarSign','Pricing &amp; timeline',`<p>Size, metal and stones affect the price. ${deposit}</p>
 <p>You approve the 3D design before we begin. Allow 3–4 weeks for production, plus shipping. <a href="#studio/${p.id}" class="process12">How it works</a></p>
 <div class="links11"><button class="text11" data-act="budget:${p.id}">Ask about my budget ${I.ArrowUpRight}</button><button class="text11" data-act="guide9:${p.id}">Price guide ${I.ChevronRight}</button></div>`)
 const policy=detailRow11('Truck','Shipping &amp; care',`<p>U.S. street addresses only. Ask about timing and return eligibility for your design before ordering.</p><p>${esc(care)}</p><div class="links11">${source8('shipping','Shipping policy')}${source8('returns','Returns & care')}</div>`)
 return shared?policy+'<a class="row11 next11" href="#studio/'+p.id+'">'+I.PencilRuler+'<span>How it works</span>'+I.ArrowUpRight+'</a><a class="row11 next11" href="#orders">'+I.Images+'<span>Completed client orders</span>'+I.ArrowUpRight+'</a>':price+madeForClients12(p)+policy
}
function readyGroups11(p,flat=false){
 return `<div data-specs13="${p.id}">${skuSpecs9(p,flat)}</div><button class="row11 next11" data-act="delivery:${p.id}">${I.Truck}<span>Delivery &amp; returns</span>${I.ChevronRight}</button>
 <button class="row11 next11" data-act="options:${p.id}">${I.Gem}<span>Get a Quote for other materials</span>${I.ArrowUpRight}</button>
 <button class="row11 next11" data-act="message34" aria-haspopup="dialog">${I.Headphones}<span>Message Us</span>${I.ArrowUpRight}</button>`
}
// Preserve old inbound product URLs without bringing back a second sheet.
function details6(p){
 return p.kind==='ready'?stockSheet19(p):message6(p)
}
function fitAboveSheet(){
 const reel=$('reel')
 if(reel&&modal.open&&modal.classList.contains('v6Panel'))reel.style.setProperty('--open-space',Math.max(0,innerHeight-modal.offsetHeight)+'px')
}
const measureSheet=new ResizeObserver(fitAboveSheet)
measureSheet.observe(modal)
addEventListener('resize',fitAboveSheet)
