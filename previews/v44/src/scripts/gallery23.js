// Gallery labels describe only the material we have for this design.
// These are physical photo IDs in the V22 catalog, not a guessed link to a customer.
const detail23={
 h23:{photo2:'Wrap detail',photo3:'Fit on a display form',photo4:'Bail detail',photo5:'Side lettering'},
 h19:{photo2:'Baguette links',photo3:'Fit on a display form',photo4:'Links up close'},
 h24:{photo2:'Fit on a display form',photo3:'Reverse',photo4:'Pavé detail'},
 h39:{photo5:'Fit on a display form',photo4:'Reverse'},
 h42:{photo3:'Reverse',photo5:'Fit on a display form'},
 h43:{photo2:'Fit on a display form',photo3:'Reverse'},
 h41:{photo5:'Fit on a display form',photo6:'Side view',photo7:'Reverse'},
 h21:{photo:'Fit on a display form',photo3:'Reverse'},
 h47:{photo4:'Fit on a display form'},h40:{photo2:'Fit on a display form',photo5:'Reverse'},
 h4:{photo2:'Dimensions',photo3:'Weight'},
 r1:{photo2:'In hand',photo3:'Fit on a display form',photo4:'Stone setting',photo5:'Reverse in hand',photo6:'Scale in hand'},
 s8:{photo:'Gold tone',photo2:'White tone'},r9:{photo2:'Three-quarter view',photo3:'Side view',photo4:'Ring profile'},
 r8:{photo:'Front',photo2:'Back',photo3:'Profile'}
}
const class23={
 h19:{photo:'fit',photo3:'fit'},h23:{photo3:'fit'},h24:{photo2:'fit'},h42:{photo5:'fit'},
 h39:{photo5:'fit'},h43:{photo2:'fit'},h41:{photo5:'fit'},h21:{photo:'fit'},
 h47:{photo4:'fit'},h40:{photo2:'fit'},h4:{photo2:'size',photo3:'size'},
 h6:{photo2:'chains'},r1:{photo2:'fit',photo3:'fit',photo6:'fit'},s8:{photo2:'finishes'},
 r8:{photo:'front',photo2:'back',photo3:'side'}
}
const titles23={photos:'Photos',video:'Video',worn:'Worn',fit:'Fit',design:'Design',making:'Making',size:'Size',chains:'Chains',finishes:'Colors',front:'Front',back:'Back',side:'Side'}
function type23(id,key){
 if(key==='video')return 'video'
 if(key==='wear')return 'worn'
 if(key==='sketch'||key==='study')return 'design'
 if(key==='bench')return 'making'
 const tag=class23[id]?.[key]||'photos'
 return tag==='fit'&&mock22(id,'wear')?'worn':tag
}
function grouped23(id){
 const data=new Map()
 for(const key of viewKeys21(id)){
  const type=type23(id,key)
  if(!data.has(type))data.set(type,[])
  if(key==='wear')data.get(type).unshift(key)
  else data.get(type).push(key)
 }
 const result=[]
 for(const type of ['video','photos','worn','fit','design','making','size','chains','finishes','front','back','side']){
  if(!data.has(type))continue
  const keys=data.get(type)
  const title=titles23[type]
  result.push({type,title,keys})
 }
 return result
}
// Same fixed sequence from a pin, a shared detail, the gallery or Saved.
// Only the current position changes when someone enters on a particular angle.
function orderedViews23(v,id){
 const keys=viewKeys21(id)
 if(!item(id))return keys
 const cover=cover23(item(id))
 const stills=keys.filter(k=>k.startsWith('photo'))
 const scale=stills.filter(k=>['fit','size'].includes(class23[id]?.[k]))
 const sequence=[cover,'video',...scale,...stills,'wear','sketch','study','bench',...keys]
 return [...new Set(sequence)].filter(k=>keys.includes(k))
}
function progress24(id,current){
 const order=orderedViews23(viewer,id), n=order.length, i=order.indexOf(current)
 if(n<2)return ''
 const dots=order.map((key,k)=>'<i'+(k===i?' class="current24"':'')+'></i>').join('')
 return `<nav class="track24 simple37" aria-label="Views of this piece">
  <button type="button" class="index24" data-act="allViews24" data-position="${i+1}/${n}" aria-label="All views of ${esc(item(id).name)}, ${i+1} of ${n}" aria-haspopup="dialog">
   <span class="line24" aria-hidden="true">${dots}</span>
  </button>
 </nav>`
}
function allViews24(){
 if(!viewer||!item(page.id))return
 const id=page.id, keys=viewKeys21(id),order=orderedViews23(viewer,id),current=currentKey21()
 const cards=order.map((k,i)=>{
  const label=label21(id,k).replace(' · Demo','').replace(' · AI preview','')
  const note=notice23(id,k)
  const mark=mock22(id,k)?'AI preview':demoView22(id,k)?'Demo':k==='video'?'Video':''
  const active=current===k
  return `<button data-act="galleryView:${keys.indexOf(k)}" aria-label="${esc(label21(id,k))}, ${i+1} of ${order.length}" aria-current="${active}">
  <span><img src="${viewSrc21(id,k)}" alt="" draggable="false">${mark?'<b>'+esc(mark)+'</b>':''}${active?I.Check:''}</span>
  <small>${esc(note==='Display form'?'Display form':label)}</small></button>`
 }).join('')
 openPanel(id,'views24',esc(item(id).name),'<div class="scroll6 views24">'+cards+'</div>')
}
function notice23(id,key){
 if(mock22(id,key))return 'AI preview'
 if(demoView22(id,key))return 'Design demo'
 if(id==='h6'&&key==='photo2')return 'Chain not included'
 if(id==='s8'&&detail23.s8[key])return detail23.s8[key]+' shown'
 if(id==='r1'&&key!=='photo5')return 'Two-tone shown'
 const group=class23[id]?.[key]
 if(group==='fit')return detail23[id]?.[key]?.includes('hand')?'In hand':'Display form'
 if(group==='size')return detail23[id][key]
 return ''
}
