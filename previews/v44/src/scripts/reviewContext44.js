// One subject per review, shared by its original image and its attachments.
// Save only a known review key and a category shown in that photo.
const reviewFocusKey44=saveKey+':review-focus'
const reviewFocus44=new Map()
const reviewKey44=note=>'note'+(reviewNotes21.indexOf(note)+1)
function readReviewFocus44(){
 try{
  const stored=JSON.parse(localStorage.getItem(reviewFocusKey44)||'{}')
  reviewFocus44.clear()
  for(const note of reviewNotes21){
   const id=reviewKey44(note)
   if(tags30[id]?.includes(stored?.[id]))reviewFocus44.set(id,stored[id])
  }
 }catch{}
}
readReviewFocus44()
addEventListener('storage',event=>{
 if(event.key!==reviewFocusKey44)return
 readReviewFocus44()
 if(page?.route==='saved'&&!modal.open)refreshSaved()
})
function savedReviewCategory44(note){
 const key=reviewKey44(note)
 return reviewFocus44.get(key)||primaryReview31[key]?.[0]||tags30[key]?.[0]||'all'
}
function reviewCategory44(note,filterCategory='all'){
 const id=reviewKey44(note)
 if(viewer?.review&&reviewNotes21[viewer.frame]===note&&viewer.part44?.[id])return viewer.part44[id]
 if(tags30[id]?.includes(filterCategory))return filterCategory
 return savedReviewCategory44(note)
}
// A visitor following a shared link can inspect the sender's chosen piece
// without replacing their own saved choice or changing any channel filters.
function restoreReviewPart44(note,category){
 const id=reviewKey44(note)
 if(!viewer?.review||reviewNotes21[viewer.frame]!==note||!tags30[id]?.includes(category))return false
 viewer.part44??={}
 viewer.part44[id]=category
 return true
}
function pickReview44(note,category){
 const id=reviewKey44(note)
 if(!tags30[id]?.includes(category))return false
 restoreReviewPart44(note,category)
 reviewFocus44.set(id,category)
 try{localStorage.setItem(reviewFocusKey44,JSON.stringify(Object.fromEntries(reviewFocus44)))}catch{}
 return true
}
// These describe the visible design. They are not SKU or material claims.
const reviewSubjects44={
 note1:{chains:'stone-set chain'},
 note2:{chains:'Cuban chain'},
 note3:{pendants:'script name pendant'},
 note5:{chains:'thin chain'},
 note6:{pendants:'custom pendant'},
 note7:{pendants:'silver-tone pendant',chains:'wide Cuban chain'}
}
function reviewSubject44(note,category){
 const key=reviewKey44(note)
 const part=tags30[key]?.includes(category)?category:reviewCategory44(note)
 return reviewSubjects44[key]?.[part]||(primaryReview31[key]?.includes(part)?note.subject:reviewPiece31[part])||note.subject
}
function reviewTitle44(note,category){
 const subject=reviewSubject44(note,category)
 return subject[0].toUpperCase()+subject.slice(1)
}
function activeReviewPart44(note){
 const filter=page?.route==='stories'?player25?.g?.filters30?.category:active30().category
 return reviewCategory44(note,filter)
}
// The Messages sheet, Saved, and the direct contact action all use the
// same reference. A packaging or detail shot keeps the jewelry ID visible.
function reviewReference44(p,category){
 const subject=reviewSubject44(p.note,category)
 const ask='Hey! Can I get a quote for a '+subject+' like this?'
 return {id:p.id,title:reviewTitle44(p.note,category),detail:p.detail,kind:'photo',
  photo:p.note.src,ask,link:proofLink22(p)}
}
