// Public store review excerpts and their own attachments. These notes do
// not certify a purchase of any catalog SKU. No customer names are stored.
// Derived photo sizes are embedded below to keep the preview portable.
const reviewNotes21 = [
 {
  quote:'Magnificent shine and prompt delivery.',
  date:'2026-08-27',
  origin:'https://img.3654u.top/c365/2026/08/IMG_5649-scaled.jpeg',
  extraOrigin:'https://img.3654u.top/c365/2026/08/IMG_5646-scaled.jpeg',
  label:'Pendant',extraLabel:'Close-up',
  extraAlt:'The same silver-tone pendant photographed with flash in its box',
  extraSrc:'assets/review-1-extra.webp',
  subject:'silver-tone pendant',
  alt:'A silver-tone pendant on a stone-set chain, resting on a jewelry box',
  src:'assets/review-1.webp'
 },
 {
  quote:'It’s exactly how I pictured it.',
  date:'2026-08-25',
  origin:'https://img.3654u.top/c365/2026/08/IMG_2162-scaled.jpeg',
  subject:'round gold-tone pendant',
  alt:'A round gold-tone pendant on a Cuban chain against dark fabric',
  src:'assets/review-2.webp'
 },
 {
  quote:'The communication before each process made the transaction much more trustworthy.',
  date:'2026-09-23',
  origin:'https://img.3654u.top/c365/2026/09/IMG_5175-scaled.jpeg',
  extraOrigin:'https://img.3654u.top/c365/2026/09/IMG_5174-scaled.jpeg',
  label:'Necklace',extraLabel:'Packaging',
  extraAlt:'The closed 365D4U jewelry box on red fabric from the same necklace review',
  extraSrc:'assets/review-3-extra.webp',
  subject:'script name necklace',
  alt:'A script name pendant on a twisted chain in an open jewelry box',
  src:'assets/review-3.webp'
 }
]
if(typeof extraReviews24!=='undefined')reviewNotes21.push(...extraReviews24)

function noteDate21(note){
 return new Date(note.date+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})
}
function stars21(){
 return `<span class="v21stars" role="img" aria-label="5 out of 5 stars">${I.Star.repeat(5)}</span>`
}
function reviewPin21(i=0,mixed=false){
 const note=reviewNotes21[i]||reviewNotes21[0]
 const key='note'+(reviewNotes21.indexOf(note)+1)
 const target=esc(entryURL21('notes',i,false,mixed))
 return `<article class="pin insert v21note" data-content="review" data-review="notes" data-view="${key}">
 <a href="${target}" aria-label="Store review from ${noteDate21(note)}, five stars. ${esc(note.quote)}">
  <div class="v21pic"><img src="${note.src}" alt="${esc(note.alt)}" loading="${i===3?'eager':'lazy'}" decoding="async"><span class="mediaBadge21">Customer review</span></div>
  <div class="v21line">${stars21()}<time datetime="${note.date}">${noteDate21(note)}</time></div>
  <blockquote>“${esc(note.quote)}”</blockquote>
 </a>${proofHeart22(key,'pin')}</article>`
}

function voiceHero21(src,alt,button=''){
 return `<div class="stage5" id="hero5" style="background-image:url('${src}')">
  <div class="focused" id="focused"><img draggable="false" src="${src}" alt="${esc(alt)}"></div>
  ${button}
 </div>`
}
function reviewBody21(){
 const note=reviewNotes21[viewer.frame]||reviewNotes21[0]
 const extra=Boolean(viewer.extra21&&note.extraSrc)
 const source=note.source||pages8.reviews+'#:~:text='+igEncode(note.quote)
 const category=viewer.filters30?.category
 const piece=picturedPiece31(note,category)
 const text=reviewText22(note,extra,category)
 const strip=note.extraSrc?`<nav aria-label="Photos from this review">
  <button data-act="angle:0" aria-pressed="${!extra}"><img src="${note.src}" alt="" draggable="false"><span>${esc(note.label)}</span></button>
  <button data-act="angle:1" aria-pressed="${extra}"><img src="${note.extraSrc}" alt="" draggable="false"><span>${esc(note.extraLabel)}</span></button>
 </nav>`:''
 return `${viewBar10()}
 <div class="stage6 floatMedia v21Story v21Feedback">
  ${voiceHero21(extra?note.extraSrc:note.src,extra?note.extraAlt:note.alt)}
  <section class="voiceCaption21" aria-label="Store review">
   ${proofHeart22(activeProof22())}
   <div class="voiceSource21">${stars21()}
    <a target="_blank" rel="noopener noreferrer" href="${esc(source)}" aria-label="Read the original store review">${piece?"Store review":"View original"} ${I.ArrowUpRight}</a>
    <time datetime="${note.date}">${noteDate21(note)}</time>
   </div>
   <blockquote>“${esc(note.quote)}”</blockquote>
   <div class="voiceActions21">
    ${strip}
    <a class="voiceCta21" href="${esc(text)}" target="_top" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer" aria-label="${piece?'Ask about the '+piece+' in this photo by text':'Ask about this style by text'}">${I.MessageCircle} Message Us</a>
   </div>
  </section>
 </div>`
}
function orderBody21(o){
 const zoom=icon('orderZoom:'+o.id,'Maximize2','Enlarge '+o.title,'expand6')
 return `${viewBar10()}
 <div class="stage6 floatMedia v21Story v21Commission${o.feature?' idea24':''}">
  ${voiceHero21(A[o.id],o.description,zoom)}
  <section class="voiceCaption21" aria-label="Completed client order">
   ${proofHeart22(orderKey22(o))}
   <div class="voiceSource21">${I.CircleCheck} <a href="${esc(o.url)}" target="_blank" rel="noopener noreferrer" aria-label="View client order #${o.id}">${o.feature?esc(o.feature):'Client order'} ${I.ArrowUpRight}</a> <time datetime="${o.completedOn}">Finished ${caseDate9(o)}</time></div>
   ${o.feature?'<p class="ideaText24">'+esc(o.idea)+'</p>':''}
   <div class="voiceTitle21">
    <h1><button aria-haspopup="dialog" data-act="caseDetails:${o.id}" aria-label="${esc(o.title)}, order details">${esc(o.title)} ${I.ChevronUp}</button></h1>
    <a class="voiceCta21" href="${esc(clientText21(o))}" target="_top" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer" aria-label="Message Us about ${esc(o.title)}">${I.MessageCircle} Message Us</a>
   </div>
  </section>
 </div>`
}
