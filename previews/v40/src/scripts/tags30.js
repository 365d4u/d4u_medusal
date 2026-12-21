// Visible jewelry in each photo post. Tags make no claims about purchased items.
// The close-up and packaging photos inherit their parent review tags.
const tags30={
  CD26JUL1393:['pendants'],
  CD26AUG1242:['bracelets'],
  CD26AUG1026:['pendants'],
  CD26JUL1308:['pendants'],
  CD26JUL1195:['pendants'],
  CD26AUG0097:['pendants'],
  CD25JAN657:['chains'],
  CD26AUG0182:['pendants'],
  CD26JUL0111:['bracelets'],
  CD26JUL0648:['pendants'],
  CD26APR1229:['pendants'],
  CD26JUN1289:['pendants'],
  CD26AUG0344:['pendants'],
  CD26JUL1030:['pendants'],
  CD23JUN106:['pendants'],
  CD26AUG0426:['chains'],
  CD26JUL1246:[], // Clasp close-up, necklace or bracelet unconfirmed.
  CD26AUG0086:['pendants'],
  note1:['pendants','chains'],
  note2:['pendants','chains'],
  note3:['pendants','chains'],
  note4:['bracelets'],
  note5:['pendants','chains'],
  note6:['pendants','chains','rings'],
  note7:['pendants','chains'],
}

// Photo subjects, never a claim about which item the reviewer purchased.
// Keep all visible pieces available. Featured can prioritize the main subject.
const primaryReview31={
  note1:['pendants'], note2:['pendants'], note3:['chains'], note4:['bracelets'],
  note5:['pendants'], note6:['pendants'], note7:['pendants','chains']
}
function rankReview31(id,category){
 if(!category||category==='all')return 0
 return primaryReview31[id.replace(/b$/,'')]?.includes(category)?0:1
}
const reviewPiece31={pendants:'pendant',chains:'chain',rings:'ring',bracelets:'bracelet',earrings:'pair of earrings'}
function picturedPiece31(note,category){
 const key='note'+(reviewNotes21.indexOf(note)+1)
 return tags30[key]?.includes(category)?reviewPiece31[category]:''
}
