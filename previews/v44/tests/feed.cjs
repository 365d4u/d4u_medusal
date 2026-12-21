'use strict'
const assert = require('node:assert/strict')
const {boot} = require('./browser.cjs')
const {attr,button,control,text} = require('./session.cjs')

// Independent expectations for the frozen feed, including the mixed strips.
const ready33=['h6','s7','r1']
const release33=['h4','h5','h10','h9','h11']
const opening33=['h22','r9','h25','s8','h43','h14','r8','h39']
const groups = Object.entries({
  "2026-09-22": ["CD26JUL1393", "CD26AUG1242", "CD26AUG1026"],
  "2026-09-11": ["CD26JUL1308", "CD26JUL1195", "CD26AUG0097"],
  "2026-09-07": ["CD25JAN657", "CD26AUG0182", "CD26JUL0111", "CD26JUL0648"],
  "2026-09-01": ["CD26APR1229", "CD26JUN1289", "CD26AUG0344", "CD26JUL1030", "CD23JUN106"],
  "2026-08-29": ["CD26AUG0426", "CD26JUL1246", "CD26AUG0086"],
  "reviews": ["note3", "note1", "note5", "note2", "note6", "note4", "note7"]
}).map(([key,ids])=>({key,items:ids.map(id=>({id}))}))
function linkPiece28(href){
  const [base,q]=href.split('?'),id=base.split('/')[1]
  const view=new URLSearchParams(q).get('view')
  return id==='notes'?view||'note1':id
}

const dates = groups.filter(g=>/^\d{4}-/.test(g.key))
const review = groups.find(g=>g.key==='reviews')
const photoOrder44=['note5','note3','note4','note1','note6','note2','note7']
const channels = ['for-you','styles','daily','reviews']
const categories = ['pendants','chains','rings','bracelets','earrings']
const all = {category:'all',design:'all',availability:'all',price:'all',format:'all',date:'all',order:'featured'}
const spec = (ch,extra={})=>({...all,ch,...extra})
const quote = JSON.stringify
const data = boot('#home?channel=styles').query(`({
  catalog:products.map(({id,name,cat,kind,family,price,tiers})=>({
    id, name, cat:cat.toLowerCase(), kind, family:family.toLowerCase(), video:!!media[id]?.video,
    cost:kind==='ready'?price:Math.min(...tiers.map(t=>t.price))})),
  tags:tags30,
  sourceUrls:productURL,
  votes:Object.fromEntries(reviewNotes21.map((n,i)=>['note'+(i+1),{date:n.date,multi:!!n.extraSrc,rating:n.rating,ratio:n.width+'/'+n.height}]))
})`)
const {catalog,tags,votes} = data
// The preview is a frozen development-site snapshot. Do not infer recency
// from product IDs, a local clock or the currently selected cover.
const arrivals=require('./arrivals.json')
const latest=arrivals.slice().sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)).map(row=>row.id)
assert.equal(arrivals.length,37)
assert.deepEqual(latest.slice(0,7),['s8','s7','h4','h6','h5','h10','h9'])
assert.deepEqual(latest.filter(id=>![...opening33,...ready33].includes(id)).slice(0,5),release33)
assert.deepEqual(catalog.filter(p=>p.cat==='bracelets').map(p=>p.id),['s7'])
assert.equal(catalog.filter(p=>p.cat==='pendants').length,27)
assert.equal(catalog.filter(p=>p.cat==='pendants'&&p.kind==='custom').length,25)
assert.equal(catalog.find(p=>p.id==='h4'&&p.cat==='pendants').name,'Two-Tone Medallion')
assert.deepEqual(latest.slice().sort(),catalog.map(p=>p.id).sort())
assert.equal(new Set(arrivals.map(t=>t.handle)).size,37)
for(const item of arrivals){
  assert(Number.isFinite(Date.parse(item.created_at))&&item.handle,item.id+' lacks a valid arrival date or source handle')
  assert.equal(new URL(data.sourceUrls[item.id]).pathname.split('/').at(-1),item.handle,item.id+' source handle mismatch')
}
const byId = new Map(catalog.map(p=>[p.id,p]))
// The label indicates the main subject of the post, never a verified SKU.
const subjects={note1:['pendants'],note2:['pendants'],note3:['chains'],note4:['bracelets'],note5:['pendants'],note6:['pendants'],note7:['pendants','chains']}
const tagged = (id,f)=>f.category==='all'||tags[id].includes(f.category)
const sorted = arr=>[...arr].sort()
const shop = f=>['for-you','styles'].includes(f.ch)
const bands = [0,200,300,500,1000,Infinity]
function productsFor(f){
  const k=Number(f.price.slice(1))
  return catalog.filter(p=>(f.category==='all'||f.category===p.cat)
    &&(f.design==='all'||p.family===f.design)
    &&(f.availability==='all'||p.kind===f.availability)
    &&(f.format!=='videos'||p.video)
    &&(f.price==='all'||p.cost>=bands[k]&&p.cost<bands[k+1])).map(p=>p.id)
}
function album(f,forYou=false){
  const list=f.ch==='daily'?dates.filter(g=>f.date==='all'||f.date===g.key):[review]
  if(f.ch==='daily'&&f.order==='oldest')list.reverse()
  const out=list.flatMap(g=>g.items.map(({id},i)=>({id,group:g.key,hash:'#stories/'+g.key+'/'+(i+1)})))
    .filter(t=>tagged(t.id,f)&&(f.format!=='extra'||votes[t.id].multi))
  if(f.ch==='reviews'&&f.order!=='featured')
    out.sort((a,b)=>votes[a.id].date.localeCompare(votes[b.id].date)*(f.order==='oldest'?1:-1))
  if(f.ch==='reviews'&&f.order==='featured'&&!forYou)
    out.sort((a,b)=>photoOrder44.indexOf(a.id)-photoOrder44.indexOf(b.id))
  if(f.ch==='reviews'&&f.order==='featured'&&f.category!=='all'){
    const main=t=>Number(subjects[t.id].includes(f.category))
    out.sort((a,b)=>main(b)-main(a))
  }
  const params=new URLSearchParams()
  for(const k of ['category','format','date','order'])if(f[k]!==all[k])params.set(k,f[k])
  if(params.size)for(const t of out)t.hash+='?'+params
  return out
}
function expected(f){
  const pieces = shop(f)?productsFor(f):album(f).map(t=>t.id)
  const mixed=pieces.length>0&&f.ch==='for-you'&&f.design==='all'&&f.availability!=='ready'&&f.order==='featured'
  const [orders,feedback]=['daily','reviews'].map((ch,j)=>mixed?album(spec(ch,{category:f.category}),true).slice(0,j?5:6).map(t=>t.id):[])
  const inserts=Array.from({length:Math.max(orders.length,feedback.length)},(_,i)=>[orders[i],feedback[i]]).flat().filter(Boolean)
  // The compact For You pages have 1–2 pieces in Rings, Bracelets and
  // Earrings, 5–6 in Chains, and at least 25 in the two long selections.
  // The immersive sequence is independent from the visible shelf count.
  const posts=pieces.length<4?[]:f.category==='chains'?orders:[...orders,...feedback]
  return {pieces,posts,inserts:inserts.slice(0,Math.floor(pieces.length/4))}
}
// Each normal filtered reel entry represents a product or one of the capped
// in-feed recommendations. An explicit shelf pick uses the last available slot.
function verifyPacing(ids,pieces,inserts,origin){
  assert.deepEqual(sorted(ids.filter(id=>byId.has(id))),sorted(pieces),origin+' products in reel')
  assert.deepEqual(ids.filter(id=>!byId.has(id)),inserts,origin+' alternating proof entries')
  inserts.forEach((id,i)=>assert.equal(ids[4+i*5],id,origin+' proof position '+i))
  assert.equal(new Set(ids).size,ids.length,origin+' repeated item in reel')
}
// A minimal DOM for the real keepFilters30 post-render pass and filter sheet.
// Each link is scoped to its rendered card to test images and price links independently.
function fixture(hash='#home?channel=styles'){
  const {query:q,nodes,context}=boot(hash)
  const run=expr=>q('('+expr+',location.hash)')
  const act=(name,arg='')=>run('action('+quote(name)+','+quote(arg)+')')
  const go=link=>run('go('+quote(link)+')')
  const current=()=>context.location.hash
  const anchors=[]
  const {app}=nodes
  app.insertAdjacentHTML=(_,html)=>app.toast=html
  const original=app.querySelectorAll.bind(app)
  app.querySelectorAll=selector=>{
    if(selector!=='.home28 a[href^="#"]')return original(selector)
    anchors.length=0
    const main=app.innerHTML.match(/<main\b[^>]*\bhome28\b[\s\S]*?<\/main>/)?.[0]||''
    for(const m of main.matchAll(/<a\b[^>]*\bhref="(#[^"]+)"[^>]*>/g)){
      const [tag,url]=m
      anchors.push({
        pos:m.index,hash:url.replaceAll('&amp;','&'),
        dataset:{act:tag.match(/data-act="([^"]+)"/)?.[1]},
        classList:{contains:k=>(tag.match(/class="([^"]+)"/)?.[1]||'').split(' ').includes(k)},
        setAttribute(name,value){assert.equal(name,'href');this.hash=value}
      })
    }
    return anchors
  }
  function cards(){
    // Raw node strings have no mutation support. Re-read and decorate links once.
    app.querySelectorAll('.home28 a[href^="#"]')
    run('keepFilters30()')
    const main=app.innerHTML.match(/<main\b[^>]*\bhome28\b[\s\S]*?<\/main>/)?.[0]||''
    return [...main.matchAll(/<article\b[^>]*>[\s\S]*?<\/article>/g)].map(m=>{
      const links=anchors.filter(a=>a.pos>m.index&&a.pos<m.index+m[0].length&&/^#(?:watch|orders|reviews)\/(?!all)/.test(a.hash)).map(a=>a.hash)
      assert(links.length,'Missing viewer link at '+current())
      const fact=m[0].match(/<small class="stockFact9"[^>]*>([^<]*)<\/small>/)?.[1]
      return {id:linkPiece28(links[0]),url:links[0],links,fact}
    })
  }
  const root={scrollTop:0,querySelector:()=>null,querySelectorAll:()=>[]},submit={setAttribute(){}}
  const form=nodes.filters={querySelector:selector=>selector==='.choose30'?root:submit}
  const option=(key,value)=>{
    const html=root.innerHTML.match(new RegExp('<button [^>]*data-k30="'+key+'" data-val30="'+value+'"[^>]*>[\\s\\S]*?</button>'))?.[0]
    assert(html,'Missing '+key+':'+value+' on '+current())
    return {disabled:html.includes(' disabled'),active:html.includes('aria-pressed="true"'),count:Number(html.match(/<small>(\d+)<\/small>/)?.[1])}
  }
  const click=(key,value)=>{
    if(key)assert(!option(key,value).disabled,'Blocked '+key+' = '+value)
    const button={dataset:{k30:key,val30:value},hasAttribute:k=>!key&&k==='data-reset30'}
    form.onclick({target:{closest:()=>button}})
  }
  const open=()=>{
    act('filters')
    assert(nodes.modal.open&&root.innerHTML.includes('By category'))
  }
  const apply=()=>{
    assert(!submit.disabled)
    form.onsubmit({preventDefault(){}})
    assert(!nodes.modal.open)
    return current()
  }
  return {q,nodes,run,context,current,act,go,cards,anchors,root,submit,open,option,click,apply}
}
function checkShopping32(html,visible,filters){
  const strips=[...html.matchAll(/<([a-z0-9]+)\b[^>]*class="[^"]*\bshopping32\b[^"]*"[^>]*>([\s\S]*?)<\/\1>/g)]
  assert.equal(strips.length,visible?1:0,'Shopping shortcuts should appear only on For You and Styles lists')
  if(!visible)return
  const buttons=[...strips[0][2].matchAll(/<(a|button)\b[^>]*data-act="shortcut32:([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)]
  assert.deepEqual(buttons.map(m=>m[2]),['ready','new','custom'])
  assert.deepEqual(buttons.map(m=>m[3].replace(/<svg\b[\s\S]*?<\/svg>/g,'').replace(/<[^>]+>/g,'').trim()),['Ready to Ship','New In','Get a Quote'])
  if(filters){
    const selected=buttons.filter(([tag])=>tag.includes('aria-current="true"')).map(m=>m[2])
    assert.deepEqual(selected,[...(filters.availability==='ready'?['ready']:[]),...(filters.order==='new'?['new']:[])])
  }
  assert(html.indexOf('data-act="search"')>=0&&html.indexOf('data-act="search"')<strips[0].index,'Shopping shortcuts follow Search')
  assert(strips[0].index<html.indexOf('data-act="home28:for-you"'),'Shortcuts must precede channel navigation')
}
function checkState(v,f,inReel){
  const {q,current,nodes}=v
  assert.deepEqual(q('active30()'),f,current()+' active filters')
  assert.deepEqual(q('parse30(location.hash,'+quote(f.ch)+')'),f,current()+' URL filters')
  assert.equal(q('history.state.hash'),current())
  assert.equal(q('!!viewer'),inReel,current())
  const markup=(inReel?nodes.reel:nodes.app).innerHTML
  checkShopping32(markup,!inReel&&shop(f),f)
  if(!inReel&&shop(f)){
    const ready=f.availability==='ready'&&productsFor(f).length>0
    assert.equal(markup.includes('Ships in 1–2 business days (demo)'),ready,current()+' dispatch estimate')
  }
  assert(markup.includes('data-act="filters"'))
  const active=Object.keys(all).some(k=>all[k]!==f[k])
  const starts=[...markup.matchAll(/<[a-z]+\b[^>]*\bclass="[^"]*\bchip30\b[^"]*"[^>]*>/g)]
  assert.equal(starts.length,active?1:0,current()+' filter chip')
  if(active){
    assert(markup.includes('data-act="reset30"'),current()+' clear action')
    const edit=markup.slice(starts[0].index).split('data-act="reset30"')[0]
    assert(edit.includes('data-act="filters"'),current()+' edit filter chip independently of reset')
  }
}
function setFilters(v,f){
  const route=v.run('apply30('+quote(f)+')')
  assert.equal(route,v.q('listLink30('+quote(f)+')'))
  checkState(v,f,false)
  return route
}
function verifySort(f,ids){
  if(!shop(f)||f.order==='featured')return
  if(f.order==='new'){
    assert.deepEqual(ids,latest.filter(id=>ids.includes(id)),'New In sorted by creation date '+JSON.stringify(f))
    return
  }
  for(let i=1;i<ids.length;i++){
    const a=byId.get(ids[i-1]),b=byId.get(ids[i])
    const diff=f.order==='az'?a.name.localeCompare(b.name):(a.cost-b.cost)*(f.order==='low'?1:-1)
    assert(diff<=0,'Invalid '+f.order+' order between '+a.id+' and '+b.id)
  }
}
let cases=0,links=0,entries=0
function mixedShelves33(markup,f,pieces,posts){
  if(f.ch!=='for-you')return
  const rails=[...markup.matchAll(/<section\b[^>]*\bdata-shelf="([^"]+)"[^>]*>[\s\S]*?<\/section>/g)]
  const available=pieces.filter(id=>['s8','s7','r1'].includes(id))
  const stock=available.length>=2&&pieces.length>=available.length+16&&posts.length?available:[]
  const limits={orders:4,reviews:10,ready:16}
  const wanted={orders:posts.filter(id=>!id.startsWith('note')),reviews:posts.filter(id=>id.startsWith('note')),ready:stock}
  assert.deepEqual(rails.map(r=>r[1]),Object.keys(wanted).filter(key=>wanted[key].length),'Filtered horizontal shelves '+JSON.stringify(f))
  for(const rail of rails){
    const key=rail[1]
    const ids=[...rail[0].matchAll(/data-media26="([^"]+)"/g)].map(m=>m[1])
    const pins=markup.slice(0,rail.index).match(/<article\b[^>]*data-content="product"/g)||[]
    assert.equal(pins.length,Math.min(limits[key],pieces.length-stock.length),'Placement for '+key+' '+JSON.stringify(f))
    if(key==='ready')assert.deepEqual(ids.sort(),sorted(wanted[key]))
    else assert.deepEqual(ids,wanted[key])
  }
}
function testList(v,f,walk=false){
  const {q,cards,context,go,act,current,nodes}=v
  const origin=setFilters(v,f)
  const {pieces,posts,inserts}=expected(f)
  const list=cards()
  const ids=list.map(x=>x.id)
  mixedShelves33(nodes.app.innerHTML,f,pieces,posts)
  if(f.ch==='reviews'){
    const html=nodes.app.innerHTML
    assert.doesNotMatch(html,/href="#reviews\/all"|View originals/)
    assert.equal(html.includes('<h2>Customer Photos</h2>'),list.length>0)
    const play=html.match(/data-play44="1" href="([^"]+)"/)?.[1].replaceAll('&amp;','&')
    assert.equal(play,list.length>1?list[0].url:undefined,origin+' play all starts at first visible photo')
    const ratios=[...html.matchAll(/class="v21pic" style="aspect-ratio:(\d+\/\d+)"/g)].map(m=>m[1])
    assert.deepEqual(ratios,ids.map(id=>votes[id].ratio),origin+' source photo proportions')
    assert.equal((html.match(/class="v21stars"/g)||[]).length,ids.filter(id=>votes[id].rating).length)
    assert.equal((html.match(/class="multi44"/g)||[]).length,ids.filter(id=>votes[id].multi).length)
    assert.equal((html.match(/\bproofPin22\b/g)||[]).length,ids.length)
    if(list.length===1)assert.match(html,/1 with a [^<]+ pictured/)
  }
  const filters=quote(f)
  assert.deepEqual(q('clean30('+quote(f.ch)+','+filters+')'),f)
  assert.equal(q('count30(active30())'),pieces.length)
  const scope=q('((s)=>s.ids.map((id,i)=>id==="notes"?s.views[i]:id))(filteredScope30(active30()))')
  assert.deepEqual(sorted(ids),sorted([...pieces,...posts]),origin+' list membership')
  if(posts.length){
    verifyPacing(scope,pieces,inserts,origin)
  }else{
    assert.deepEqual(scope,ids,origin+' list and viewer order')
    if(!shop(f))assert.deepEqual(ids,pieces,origin+' chronological order')
  }
  verifySort(f,ids)
  assert.equal(new Set(ids).size,ids.length)
  // Purchase actions belong to the full-screen piece, never to the grid.
  assert.doesNotMatch(nodes.app.innerHTML,/data-act="(?:buyPin31|add36|buy36|buyNow|variants):|Add to Bag|Buy Now|Choose options/i,origin+' purchase action in the feed')
  if(f.availability==='ready'){
    const facts={r9:'US 9 · CZ',h6:'1.5″ · Moissanite',s7:'7″ · Pink CZ',s8:'20″ · Moissanite',r1:'Inquiry only'}
    for(const {id,links,fact} of list){
      assert.equal(fact,facts[id],id+' compact spec')
      assert.equal(links.length,3,id+' photo, name and price must all open the viewer')
    }
  }
  const destinations=list.flatMap(row=>row.links)
  for(const {id,links} of list)for(const href of links){
    assert.equal(linkPiece28(href),id)
    if(f.format==='videos'&&!href.includes('tier=original'))assert.equal(new URLSearchParams(href.split('?')[1]).get('view'),'video')
  }
  const bad=q(quote(destinations)+'.filter(href=>JSON.stringify(parse30(href,'+quote(f.ch)+'))!==JSON.stringify(active30()))')
  assert.deepEqual(bad,[],origin+' inconsistent card filters')
  cases++;links+=destinations.length
  if(!list.length){
    assert.match(nodes.app.innerHTML,/<section[^>]+\bno30\b[^>]*>[^]*?<h2>[^<]+<\/h2>/)
    assert.equal(nodes.app.innerHTML.includes('data-act="browse30"'),!shop(f)&&f.category!=='all')
    return
  }
  const samples=walk?list:[list[0]]
  for(const {id,url} of samples){
    const y=context.scrollY=109+entries++
    go(url)
    checkState(v,f,true)
    const [shown,subscope]=q('[activeProof22()||page.id,viewer.ids.map((id,i)=>id==="notes"?viewer.views[i]:id)]')
    assert.equal(shown.toLowerCase(),id.toLowerCase(),url)
    if(scope.includes(id))assert.deepEqual(subscope,scope,url+' active viewer')
    else{
      assert(posts.includes(id),url+' only a selected shelf item may extend the reel')
      const picked=scope.slice()
      if(inserts.length)picked[picked.indexOf(inserts.at(-1))]=id
      else picked.push(id)
      assert.deepEqual(subscope,picked,url+' temporary shelf selection changed filtered sequence')
      assert.equal(subscope.filter(x=>x===id).length,1)
    }
    const before=current()
    nodes.app.toast=''
    act('nextPiece')
    checkState(v,f,true)
    if(nodes.app.toast)assert(nodes.app.toast.includes('endStream22'))
    else if(subscope.length>1){
      assert.notEqual(linkPiece28(current()),id)
      act('prevPiece')
    }
    assert.equal(current(),before,'Swipe back '+url)
    assert.equal(act('return'),origin,'Close viewer '+url)
    assert.equal(context.scrollY,y,'List scroll '+url)
  }
}
function matrix(){
  const v=fixture()
  for(const category of categories)for(const ch of channels)testList(v,spec(ch,{category}),true)
  console.log('V44: 20 category / channel lists, full-screen visits and return anchors verified for '+entries+' cards.')
  testList(v,spec('reviews'),true)
  testList(v,spec('reviews',{category:'pendants',format:'extra'}),true)
  for(const availability of ['ready','custom']){
    for(const category of ['all',...categories])testList(v,spec('for-you',{category,availability}),true)
    testList(v,spec('for-you',{category:'pendants',availability,design:'crosses'}),true)
  }
  testList(v,spec('styles',{order:'new'}),true)
  for(const category of categories)testList(v,spec('styles',{category,order:'new'}))
  for(const availability of ['custom','ready'])testList(v,spec('styles',{availability,order:'new'}))
  for(const format of ['videos','photos'])testList(v,spec('styles',{format,order:'new'}))
  for(const order of ['low','high','az'])for(const ch of ['styles','for-you'])testList(v,spec(ch,{order}))
  for(const ch of ['styles','for-you']){
    for(const design of ['names','initials','photos','numbers','crosses','symbols'])testList(v,spec(ch,{category:'pendants',design}))
    for(const availability of ['ready','custom']){
      testList(v,spec(ch,{availability,category:'pendants',order:'low'}))
      testList(v,spec(ch,{availability,category:'chains',order:'high'}))
    }
  }
  for(const price of ['b0','b1','b2','b3','b4'])testList(v,spec('styles',{price,order:'low'}))
  for(const format of ['photos','videos'])for(const availability of ['all','ready','custom']){
    testList(v,spec('styles',{format,availability,category:'pendants',order:'az'}))
    testList(v,spec('styles',{format,availability,price:'b2',order:'high'}))
  }
  for(const g of dates)testList(v,spec('daily',{date:g.key}))
  for(const category of ['all',...categories]){
    testList(v,spec('daily',{category,order:'oldest'}))
    testList(v,spec('reviews',{category,order:'oldest'}))
    testList(v,spec('reviews',{category,format:'extra',order:'newest'}))
  }
  console.log('V44: '+cases+' combinations, '+links+' image, title and price links, '+entries+' full-screen visits. Category, availability, price, photo/video, date, design and sort checks passed.')
}
matrix()

function sheetAndTransitions(){
  for(const ch of channels){
    const v=fixture(ch==='for-you'?'#home':'#home?channel='+ch)
    const {open,click,option,submit,root,act,q,apply,context}=v
    const start=v.current()
    open()
    const count=expected(spec(ch)).pieces.length
    assert.match(submit.textContent,new RegExp('^Show '+count+' '))
    assert(option('category','all').active)
    for(const category of categories){
      const n=expected(spec(ch,{category})).pieces.length
      assert.deepEqual(option('category',category),{count:n,disabled:!n,active:false})
    }
    const sections=()=>Array.from(root.innerHTML.matchAll(/<details\b[^>]*data-sec30="([^"]+)"/g),m=>m[1])
    const expectedKeys={'for-you':['order'],styles:['price','format','order'],daily:['date','order'],reviews:['format','order']}[ch]
    const visible=root.innerHTML.replace(/<details\b[\s\S]*?<\/details>/g,'')
    assert(visible.includes('data-k30="category"'))
    if(shop(spec(ch))){
      assert(visible.indexOf('data-k30="category"')<visible.indexOf('data-k30="availability"'))
      for(const key of ['all','custom','ready'])assert(visible.includes('data-k30="availability" data-val30="'+key+'"'),'Hidden availability '+key)
    }else assert(!root.innerHTML.includes('data-k30="availability"'))
    assert.deepEqual(sections(),expectedKeys)
    if(ch==='daily')assert(root.innerHTML.includes('href="#daily"'))
    if(ch==='reviews')assert.doesNotMatch(root.innerHTML,/href="#reviews\/all"|View original reviews/)
    click('category','pendants')
    if(shop(spec(ch))){
      assert.equal(sections()[0],'design')
      click('design','initials')
      assert(option('availability','ready').disabled)
      click('category','chains')
      assert.deepEqual(sections(),expectedKeys)
      click('category','pendants')
      assert(option('design','all').active)
    }
    act('close')
    assert(!v.nodes.modal.open)
    assert.equal(v.current(),start)
    checkState(v,spec(ch),false)
    open()
    click('category','pendants')
    const extra={
      'for-you':{design:'initials',availability:'custom',order:'az'},
      styles:{availability:'custom',price:'b1',format:'videos',order:'low'},
      daily:{date:dates[0].key,order:'oldest'},
      reviews:{format:'extra',order:'newest'}
    }[ch]
    for(const [k,val] of Object.entries(extra))click(k,val)
    const f=spec(ch,{category:'pendants',...extra})
    const n=expected(f).pieces.length
    assert.equal(submit.textContent,'Show '+n+' '+(shop(f)?'piece':ch==='daily'?'finished order':'review')+(n===1?'':'s'))
    const target=apply()
    checkState(v,f,false)
    assert.equal(v.cards().length,n)
    context.scrollY=212
    open()
    assert(option('category','pendants').active)
    for(const [k,val] of Object.entries(extra))assert(option(k,val).active)
    assert.equal(apply(),target)
    assert.equal(context.scrollY,212)
    v.go(v.cards()[0].url)
    checkState(v,f,true)
    open()
    assert(option('category','pendants').active)
    act('close')
    checkState(v,f,true)
    act('return')
    assert.equal(v.current(),target)
    assert.equal(context.scrollY,212)
    open()
    click()
    checkState(v,spec(ch),false)
    assert.equal(v.current(),start)
    const invalid=Object.fromEntries(Object.keys(all).map(k=>[k,'invalid']))
    assert.deepEqual(q('clean30('+quote(ch)+','+quote(invalid)+')'),spec(ch))
    assert.deepEqual(q('parse30("#home?category=unknown&date=2000-01-01&filter=none&order=invalid",'+quote(ch)+')'),spec(ch))
  }
  console.log('Filter dialog: taxonomy, counters, disabled options, draft/cancel, submit, reset and invalid parameters passed on all four channels.')
}
function crossChannel(){
  const v=fixture()
  const {act,go,cards,current,context,open,click,apply,q}=v
  const presets={
    styles:{availability:'custom',format:'videos',price:'b1',order:'high'},
    daily:{order:'oldest'},reviews:{format:'extra',order:'newest'},'for-you':{availability:'custom',order:'az'}
  }
  const visits=new Map()
  for(const key of ['styles','daily','reviews','for-you']){
    if(key!=='styles'){
      act('home28',key)
      checkState(v,spec(key,{category:'pendants',availability:key==='for-you'?'custom':'all'}),false)
    }
    const f=spec(key,{category:'pendants',...presets[key]})
    const at=setFilters(v,f)
    context.scrollY=700+visits.size*80
    visits.set(key,{at,f,y:context.scrollY,list:cards()})
  }
  for(const [key,{at,f,y}] of visits){
    assert.equal(act('home28',key),at)
    checkState(v,f,false)
    assert.equal(context.scrollY,y)
  }
  const origin=visits.get('for-you')
  go(origin.list[2].url)
  for(const [key,record] of visits){
    act('channel27',key)
    checkState(v,record.f,true)
    act('nextPiece')
    checkState(v,record.f,true)
    record.watch=current()
  }
  for(const [key,{watch,f}] of visits){
    assert.equal(act('channel27',key),watch,key+' lost filtered reel cursor')
    checkState(v,f,true)
  }
  act('channel27','daily')
  assert.equal(act('return'),origin.at,'X restores the original list when the channel alone changed')
  assert.equal(context.scrollY,origin.y)
  act('home28','styles')
  go(cards()[0].url)
  open()
  click('order','low')
  const changed=spec('styles',{category:'pendants',...presets.styles,order:'low'})
  apply()
  checkState(v,changed,true)
  const sortedIds=q('viewer.ids')
  verifySort(changed,sortedIds)
  assert.equal(act('return'),q('listLink30('+quote(changed)+')'),'X after changing filters')
  checkState(v,changed,false)
  assert.deepEqual(cards().map(x=>x.id),sortedIds)
  go(cards()[0].url)
  act('reset30')
  checkState(v,spec('styles'),true)
  assert.equal(q('viewer.ids.length'),37)
  assert.equal(act('return'),'#home?channel=styles')
  checkState(v,spec('styles'),false)
  console.log('Cross-channel category, channel-specific facets, list and viewer positions, changed and unchanged X returns, and clear chip passed.')
}
sheetAndTransitions()
crossChannel()

function checkCustom32(v,category,ios){
  const html=v.nodes.modal.innerHTML
  assert(v.nodes.modal.open&&html.includes('Get a Quote'))
  assert.match(text(html),/Free quote · No deposit required/)
  assert.equal(text(control(html,'data-copy42','body')),'Copy message')
  assert(!html.includes('<form')&&!html.includes('@custom365d on Instagram'),'The new inquiry must not use the reconnect flow')
  checkShopping32(html,false)
  const parts={all:'a custom piece',pendants:'a custom pendant',chains:'a custom chain',rings:'a custom ring',bracelets:'a custom bracelet',earrings:'custom earrings'}
  const links=Object.fromEntries([...html.matchAll(/data-channel="([^"]+)"[^>]*href="([^"]+)"/g)].map(([,key,url])=>[key,url.replaceAll('&amp;','&')]))
  assert.deepEqual(Object.keys(links).sort(),['email','text','wa'])
  assert.match(text(control(html,'data-channel','text')),/Text Us/)
  const contacts=v.q('supportContact')
  const digits=key=>contacts[key].address.replace(/\D/g,'')
  assert(links.text.startsWith('sms:+'+digits('text')+(ios?'&':'?')+'body='))
  assert(links.wa.startsWith('https://wa.me/'+digits('wa')+'?text='))
  assert(links.email.startsWith('mailto:'+contacts.email.address+'?subject='))
  const body=decodeURIComponent(links.text.split('body=')[1])
  const intro=category==='all'?"I'm interested in":"I'd like"
  assert.equal(body,"Hi! "+intro+' '+parts[category]+'. Can I get a quote and turnaround time?')
  assert(!/localhost|192\.168|undefined|@custom365d/.test(body))
  assert.equal(new URL(links.wa).searchParams.get('text'),body)
  assert.equal(new URL(links.email).searchParams.get('body'),body)
  assert.equal(new URL(links.email).searchParams.get('subject'),'365D4U - Custom jewelry inquiry')
  const browse=html.match(/class="more32" href="([^"]+)"/)?.[1]?.replaceAll('&amp;','&')
  const browseAll=['all','bracelets'].includes(category)
  assert.equal(browse,'#home?channel=styles&filter=custom'+(browseAll?'':'&category='+category))
  if(category==='bracelets')assert.match(html,/Browse all custom pieces/)
  return browse
}
function shortcuts32(){
  const visitor=fixture('#home')
  for(const path of ['#home','#home?channel=styles','#home?channel=daily','#home?channel=reviews','#explore','#saved','#me','#instagram','#custom','#daily','#shop/ready','#shop/custom','#watch/r9','#reviews/all','#stories/reviews/1']){
    visitor.go(path)
    const active=path==='#custom'?visitor.nodes.modal:visitor.nodes.app
    checkShopping32(active.innerHTML,['#home','#home?channel=styles'].includes(path))
    if(visitor.nodes.modal.open)visitor.act('close')
  }
  for(const ch of ['for-you','styles']){
    for(const category of ['all',...categories]){
      const v=fixture('#home?channel=styles')
      const {act,cards,q,current,nodes,context}=v
      const ios=ch==='for-you'
      q('navigator.userAgent='+quote(ios?'iPhone':'Android'))
      const previous=spec(ch,{category,availability:'custom',order:'low',design:category==='pendants'?'initials':'all'})
      const origin=setFilters(v,previous)
      context.scrollY=111
      assert.equal(act('shortcut32','custom'),'#custom'+(category==='all'?'':'?category='+category))
      checkCustom32(v,category,ios)
      if(ch==='for-you'){
        act('close')
        nodes.modal.finishClose32()
        assert.equal(current(),origin)
      }else assert.equal(v.run('history.back()'),origin)
      assert.equal(context.scrollY,111)
      const visible=nodes.app.innerHTML.match(/<nav class="shopping32"[\s\S]*?<\/nav>/)?.[0]
      assert(visible)
      const links=Object.fromEntries([...visible.matchAll(/href="([^"]+)" data-act="shortcut32:([^"]+)"/g)].map(([,url,key])=>[key,url.replaceAll('&amp;','&')]))
      assert.deepEqual(links,{
        ready:'#home?channel=styles&filter=ready'+(category==='all'?'':'&category='+category),
        new:'#home?channel=styles'+(category==='all'?'':'&category='+category)+'&order=new',
        custom:'#custom'+(category==='all'?'':'?category='+category)
      })
      const ready=spec('styles',{category,availability:'ready'})
      assert.equal(act('shortcut32','ready'),links.ready)
      checkState(v,ready,false)
      assert.deepEqual(sorted(cards().map(t=>t.id)),sorted(productsFor(ready)))
      const both=spec('styles',{category,availability:'ready',order:'new'})
      const combined=links.ready+'&order=new'
      const strip=()=>nodes.app.innerHTML.match(/<nav class="shopping32"[\s\S]*?<\/nav>/)?.[0]?.replaceAll('&amp;','&')
      assert(strip().includes('href="'+combined+'" data-act="shortcut32:new"'))
      assert.equal(act('shortcut32','new'),combined)
      checkState(v,both,false)
      const stock=latest.filter(id=>productsFor(both).includes(id))
      assert.deepEqual(cards().map(t=>t.id),stock)
      if(stock.length){
        v.go(cards()[0].url)
        checkState(v,both,true)
        assert.deepEqual(q('viewer.ids'),stock)
        assert.equal(act('return'),combined)
      }else assert.match(nodes.app.innerHTML,/No ready.to.ship earrings/i)
      setFilters(v,previous)
      const fresh=spec('styles',{category,order:'new'})
      assert.equal(act('shortcut32','new'),links.new)
      checkState(v,fresh,false)
      const ordered=latest.filter(id=>productsFor(fresh).includes(id))
      assert.deepEqual(cards().map(t=>t.id),ordered)
      const linked=current()
      v.go(cards()[0].url)
      checkState(v,fresh,true)
      assert.deepEqual(q('viewer.ids'),ordered)
      assert.equal(act('return'),linked)
      act('home28','for-you')
      checkState(v,spec('for-you',{category,order:ch==='for-you'?'low':'featured'}),false)
      act('home28','styles')
      assert.equal(current(),linked)
      setFilters(v,previous)
      act('shortcut32','new')
      assert.equal(current(),linked,ch+' New In direct entry')
      assert.deepEqual(cards().map(t=>t.id),ordered)
      assert(strip().includes('href="'+combined+'" data-act="shortcut32:ready"'))
      assert.equal(act('shortcut32','ready'),combined)
      checkState(v,both,false)
      assert.deepEqual(cards().map(t=>t.id),stock)
    }
  }
  for(const category of ['all',...categories]){
    const href='#custom'+(category==='all'?'':'?category='+category)
    const visitor=fixture(href)
    const browse=checkCustom32(visitor,category,false)
    visitor.go(browse)
    assert(!visitor.nodes.modal.open)
    checkState(visitor,spec('styles',{category:category==='bracelets'?'all':category,availability:'custom'}),false)
    assert(visitor.cards().length>0,'Custom Quote must link to an available selection for '+category)
    const direct=fixture(href)
    direct.act('close')
    direct.nodes.modal.finishClose32()
    assert.equal(direct.current(),'#home'+(category==='all'?'':'?category='+category))
  }
  const v=fixture('#home')
  v.cards()
  const button=v.anchors.find(a=>a.classList.contains('seeAll29')&&a.hash.includes('order=new'))
  assert(button,'The New In shelf needs a working See all link')
  assert.equal(button.dataset.act,'continue33')
  assert.equal(button.hash,'#home?channel=styles&order=new')
  assert.equal(v.act(...button.dataset.act.split(':')),button.hash)
  assert.deepEqual(v.cards().map(t=>t.id),latest)
  v.open()
  assert(v.option('order','new').active,'New In must be visible as a selected sort option')
  v.click('order','featured')
  v.apply()
  assert.equal(v.current(),'#home?channel=styles')
  v.open()
  v.click('order','new')
  v.apply()
  assert.deepEqual(v.cards().map(t=>t.id),latest)
  console.log('V44 shopping shortcuts: placement, category handoff, Ready ↔ New In combinations and direct entry, 37 linked development dates and shelf destination passed.')
}
function sharedIntent(){
  const v=fixture('#home')
  const {act,apply,cards,current,go,nodes,open,option,click,q}=v
  open()
  click('category','pendants')
  click('availability','ready')
  const original=apply()
  const ready={category:'pendants',availability:'ready'}
  checkState(v,spec('for-you',ready),false)
  assert.deepEqual(sorted(cards().map(t=>t.id)),['h6','r1'])
  for(const channel of ['reviews','daily','styles']){
    act('home28',channel)
    checkState(v,spec(channel,channel==='styles'?ready:{category:'pendants'}),false)
  }
  assert.deepEqual(sorted(cards().map(t=>t.id)),['h6','r1'])
  open()
  click('availability','custom')
  click('design','initials')
  click('order','low')
  apply()
  const preferred={category:'pendants',availability:'custom',design:'initials'}
  const ranked=spec('styles',{...preferred,order:'low'})
  checkState(v,ranked,false)
  const shortlist=cards().map(row=>row.id)
  assert.deepEqual(sorted(shortlist),sorted(productsFor(ranked)))
  verifySort(ranked,shortlist)
  act('home28','for-you')
  checkState(v,spec('for-you',preferred),false)
  assert.deepEqual(sorted(cards().map(row=>row.id)),sorted(shortlist))
  const source=current()
  const selected=cards().find(t=>t.id==='h23')
  go(selected.url)
  act('channel27','reviews')
  checkState(v,spec('reviews',{category:'pendants'}),true)
  act('channel27','styles')
  checkState(v,ranked,true)
  assert.equal(act('return'),source,'Channel-only switches must preserve the initial list')
  open()
  click('design','all')
  click('availability','ready')
  assert.equal(apply(),original)
  go(cards()[0].url)
  act('channel27','daily')
  open()
  click('category','chains')
  apply()
  checkState(v,spec('daily',{category:'chains'}),true)
  act('channel27','styles')
  const next=spec('styles',{category:'chains',availability:'ready',order:'low'})
  checkState(v,next,true)
  assert.equal(q('page.id'),'s8')
  const at=current()
  open()
  assert(option('category','chains').active&&option('availability','ready').active)
  act('close')
  assert.equal(current(),at,'Editing without applying must retain the piece')
  assert(!nodes.modal.open)
  assert.equal(act('return'),q('listLink30('+quote(next)+')'),'An edited full screen must return to the last viewed channel')
  checkState(v,next,false)
  assert.deepEqual(cards().map(t=>t.id),['s8'])
  console.log('V44 shopping intent: availability and pendant design travel together, local sort remains isolated, X follows the last channel only after an edit.')
}
function stockPins40(){
  const products=[
    ['r9','rings',299],['s7','bracelets',399],['h6','pendants',290],
    ['r1','pendants',290,2,4],['s8','chains',499,1,2]
  ]
  let visited=0,inquiries=0
  for(const ch of ['for-you','styles']){
    for(const [id,category,price,metals=1,finishes=1] of products){
      for(let m=0;m<metals;m++)for(let n=0;n<finishes;n++){
        const v=fixture(ch==='for-you'?'#home':'#home?channel=styles')
        const {act,context,nodes,q,current,run,go}=v
        // Provide real checkout bindings with only the delivery widgets stubbed.
        const {modal}=nodes
        modal.dataset={}
        modal.classList={...modal.classList,contains:c=>modal.className?.split(' ').includes(c)}
        const widgets={}
        modal.querySelector=selector=>['.ck8-choices','.ck8-content'].includes(selector)?(widgets[selector]??={}):null
        for(const key of ['ck9-zip','ck9-location','ck11-change','ck11-options','ck8-address','ck8-costs','ck8-total'])nodes[key]={}
        nodes.sheetTitle.insertAdjacentHTML=()=>{}
        context.history.go=delta=>{assert.equal(delta,-1);context.history.back()}
        const f=spec(ch,{availability:'ready',category,order:'low'})
        const original=setFilters(v,f)
        const {links}=v.cards().find(row=>row.id===id)
        const y=context.scrollY=visited+105
        const link=go(links[visited%3])
        const returnLink=link+(id==='s8'&&n===1?'&view=photo2':'')
        checkState(v,f,true)
        assert.deepEqual(q('[cart,page.id,modal.open]'),[{},id,false],'Browsing must leave the bag untouched')
        const reel=nodes.reel.innerHTML
        const inquiry=id==='r1'
        assert.equal(q('isInquiryOnly42(item(page.id))'),inquiry)
        const message=button(reel,'message34')
        assert.equal(text(message),'Message Us')
        if(inquiry){
          assert.doesNotMatch(reel,/data-act="(?:buy36|buyNow):|Buy Now/i)
        }else{
          const buy=button(reel,'buy36:'+id)
          assert.equal(text(buy),'Buy Now')
          assert(reel.indexOf(message)<reel.indexOf(buy))
          button(reel,'delivery:'+id)
        }
        assert(!reel.includes('data-act="add36:'),id+' bag action belongs on the product sheet')
        assert(reel.includes('data-act="variants:'+id+'"'))
        act('variants',id)
        assert.deepEqual(q('[cart,page.panel,modal.open]'),[{},'variants',true])
        if(inquiry){
          assert.doesNotMatch(modal.innerHTML,/data-act="(?:add36|buy36|buyNow):|Add to Bag|Buy Now/i)
          assert.match(modal.innerHTML,/data-inquiry41=/)
        }else{
          assert.match(text(button(modal.innerHTML,'add36:'+id)),/Add to Bag/)
          assert.match(text(button(modal.innerHTML,'buy36:'+id)),/Buy Now/)
        }
        let key=id
        if(finishes>1){
          act('add36',id)
          assert.deepEqual(q('cart'),{},'Missing option must not create a SKU')
          if(metals>1)act('metal18',String(m))
          act('finish8',String(n))
          key=id+'-'+m+'-'+n
          assert.equal(q('selectedKey6(page.id)'),key)
        }
        if(inquiry){
          assert.equal(q('skuFor(selectedKey6(page.id)).price'),m===1?390:price)
          run('history.back()')
          assert(!modal.open)
          assert.equal(current(),link)
          act('message34')
          assert(modal.open)
          const sms=attr(control(modal.innerHTML,'data-channel','text'),'href')
          const message=decodeURIComponent(sms.split('body=')[1])
          assert(message.includes('#R1')&&message.includes(q('selectedOption10(page.id)')))
          assert.deepEqual(q('cart'),{})
          assert(!context.history.state.ck9)
          inquiries++
        }else{
          act('add36',id)
          assert(modal.open&&modal.dataset.ck8Page==='bag')
          assert(modal.innerHTML.includes('Guest checkout')&&modal.innerHTML.includes('$'+price))
          assert.deepEqual(q('cart'),{[key]:1})
          assert.deepEqual(q('JSON.parse(localStorage.getItem("365d4u:preview-v44:bag"))'),{[key]:1})
          run('history.back()')
          assert(!modal.open)
          assert.equal(current(),returnLink)
          assert.equal(q('currentKey21()'),id==='s8'&&n===1?'photo2':q("viewKeys21(page.id)[frame21(page.id,location.hash)]"))
          // A direct purchase should keep the chosen SKU and the saved bag.
          act('buy36',id)
          assert(modal.open&&modal.dataset.ck8Page==='address')
          assert.equal(context.history.state.ck9.express,key)
          assert.deepEqual(q('cart'),{[key]:1})
        }
        act('close')
        modal.finishClose32()
        assert.equal(current(),returnLink)
        act('return')
        assert.equal(current(),original)
        checkState(v,f,false)
        assert.equal(context.scrollY,y)
        visited++
      }
    }
  }
  assert.equal(visited,26)
  assert.equal(inquiries,16)
  console.log('V44 Ready to Ship: both shopping channels, compact cards, 5 purchasable SKUs, 8 inquiry-only combinations, option guards, bag persistence, express purchase and return positions passed.')
}
function sparse(){
  const v=fixture('#home?channel=styles&category=earrings')
  const {act,cards,go,open,submit,click,apply,current,nodes,q}=v
  assert.equal(cards().length,1)
  const home=current()
  const piece=go(cards()[0].url)
  const historyLength=v.context.history.length
  for(const key of ['daily','reviews']){
    act('channel27',key)
    checkState(v,spec('styles',{category:'earrings'}),true)
    assert.equal(current(),piece)
    assert(nodes.modal.open)
    for(const action of ['close','recover31'])assert(nodes.modal.innerHTML.includes('data-act="'+action+'"'))
    assert.equal(v.context.history.length,historyLength)
    assert.equal(act('close'),piece)
    assert(!nodes.modal.open)
    assert.equal(q('page.id'),'r8')
  }
  assert.equal(act('return'),home)
  act('home28','daily')
  checkState(v,spec('daily',{category:'earrings'}),false)
  assert.equal(cards().length,0)
  assert.match(nodes.app.innerHTML,/<section[^>]+no30[^>]*>[\s\S]*?<h2>[^<]*earring/i)
  open()
  assert(submit.disabled&&/No matches|0 finished order/i.test(submit.textContent))
  click('category','bracelets')
  assert(!submit.disabled)
  apply()
  assert.equal(cards().length,2)
  setFilters(v,spec('reviews',{category:'earrings'}))
  assert.equal(cards().length,0)
  assert.match(nodes.app.innerHTML,/<section[^>]+no30[^>]*>[\s\S]*?<h2>[^<]*earring/i)
  act('browse30')
  assert.equal(current(),'#home?channel=styles&category=earrings')
  assert.equal(cards()[0].id,'r8')
  setFilters(v,spec('styles',{price:'b4'}))
  assert.match(nodes.app.innerHTML,/<section[^>]+no30[^>]*>[\s\S]*?<h2>[^<]+<\/h2>/)
  assert.equal(cards().length,0)
  act('reset30')
  assert.equal(cards().length,37)
  const empty=fixture('#home?channel=daily&category=rings&start=1')
  assert.equal(empty.current(),'#home?channel=daily&category=rings')
  assert.equal(empty.cards().length,0)
  const conflict=spec('styles',{category:'earrings',availability:'ready'})
  setFilters(v,conflict)
  assert.equal(cards().length,0)
  assert.match(nodes.app.innerHTML,/No ready.to.ship earrings/i)
  assert.match(nodes.app.innerHTML,/data-act="recover31"/)
  assert.match(nodes.app.innerHTML,/See 1 custom pair/i)
  act('recover31')
  checkState(v,spec('styles',{category:'earrings',availability:'custom'}),false)
  assert.deepEqual(cards().map(t=>t.id),['r8'])
  go(cards()[0].url)
  act('channel27','daily')
  assert(nodes.modal.open)
  act('recover31')
  assert(!nodes.modal.open)
  checkState(v,spec('daily'),true)
  assert.equal(q('viewer.ids.length'),18)
  assert.equal(act('return'),'#home?channel=daily')
  // A saved price or video preference must not force a different category.
  const stay=spec('styles',{category:'chains',availability:'ready',price:'b2',order:'low'})
  setFilters(v,{...stay,format:'videos'})
  assert.equal(cards().length,0)
  act('recover31')
  checkState(v,stay,false)
  assert.deepEqual(cards().map(t=>t.id),['s8'])
  const rings=spec('styles',{category:'rings'})
  const original=setFilters(v,rings)
  const ring=go(cards().find(t=>t.id==='r9').url)
  act('channel27','reviews')
  checkState(v,spec('reviews',{category:'rings'}),true)
  const review=current()
  act('channel27','daily')
  assert.equal(current(),review)
  assert(nodes.modal.open&&nodes.modal.innerHTML.includes('data-act="resume31"'))
  assert(nodes.modal.innerHTML.includes('Back to Majestic Pear'))
  assert.equal(act('resume31'),ring)
  assert(!nodes.modal.open)
  assert.equal(act('return'),original)
  for(const inViewer of [false,true]){
    const flow=fixture('#home?channel=styles&filter=ready&price=b1')
    const change=ch=>flow.act(inViewer?'channel27':'home28',ch)
    if(inViewer)flow.go(flow.cards()[0].url)
    change('daily')
    flow.open()
    flow.click('category','chains')
    const daily=flow.apply()
    change('styles')
    assert.equal(flow.nodes.modal.open,inViewer)
    if(inViewer)assert.equal(flow.current(),daily)
    const host=inViewer?flow.nodes.modal:flow.nodes.app
    assert.match(host.innerHTML,/data-act="recover31">See 1 ready.to.ship chain/i)
    flow.act('recover31')
    checkState(flow,spec('styles',{category:'chains',availability:'ready'}),inViewer)
    if(inViewer){
      assert.equal(flow.q('page.id'),'s8')
      change('reviews')
      flow.act('resumePiece29')
      assert.equal(flow.q('page.id'),'s8')
      flow.act('return')
    }
    assert.equal(flow.current(),'#home?channel=styles&filter=ready&category=chains')
    assert.deepEqual(flow.cards().map(t=>t.id),['s8'])
  }
  console.log('Empty channels: full-screen recovery and cancel, disabled submit, same-category alternative, show all, reset and start=1 fallback passed.')
}
shortcuts32()
sharedIntent()
stockPins40()
sparse()

function pricesAndLinks(){
  const v=fixture()
  const {q,go,act,cards,nodes,current,run}=v
  const stock=spec('styles',{category:'pendants',availability:'ready',format:'videos',price:'b1',order:'low'})
  const stockHome=setFilters(v,stock)
  const priceLink=()=>cards().find(t=>t.id==='r1').links.find(h=>h.includes('tier=original'))
  go(priceLink())
  checkState(v,stock,true)
  act('metal18','1')
  act('finish8','3')
  assert.deepEqual(q('[selectedKey6(page.id),skuFor(selectedKey6(page.id)).price]'),['r1-1-3',390])
  assert.equal(act('return'),stockHome)
  const stockLink=go(priceLink())
  checkState(v,stock,true)
  assert.equal(q('selectedKey6(page.id)'),'r1-1-3')
  assert(nodes.reel.innerHTML.includes('$390'))
  assert.equal(q('cost30(item(page.id))'),290,'List price filtering uses the listed starting price')
  assert.equal(act('return'),stockHome)
  const custom=spec('styles',{category:'pendants',design:'initials',availability:'custom',format:'videos',price:'b1',order:'high'})
  const customHome=setFilters(v,custom)
  const price=()=>cards().find(t=>t.id==='h23').links.at(-1)
  go(price())
  act('message','h23')
  act('tier13','1')
  run('history.back()')
  checkState(v,custom,true)
  const link=current()
  assert.match(link,/tier=silver/)
  assert.equal(q('chosenTier13(item(page.id)).price'),349)
  act('share','h23')
  assert(nodes.shareURL6.value.endsWith(link))
  run('history.back()')
  assert.equal(act('return'),customHome)
  assert.equal(go(price()),link)
  checkState(v,custom,true)
  assert.equal(q('chosenTier13(item(page.id)).price'),349)
  const boundary=[199,200,299,300,499,500,999,1000]
  assert.deepEqual(q(quote(boundary)+'.map(price=>limits30.findIndex(n=>cost30({kind:"ready",price})<n))'),[0,1,1,2,2,3,3,4])
  for(const [url,filters,home] of [[stockLink,stock,stockHome],[link,custom,customHome]]){
    const fresh=fixture(url)
    checkState(fresh,filters,true)
    assert.equal(fresh.act('return'),home)
    checkState(fresh,filters,false)
  }
  console.log('Prices: tier selection, SKU retention, listed starting estimates, price bands, shared links and direct visitor X returns passed.')
}
function directStarts(){
  for(const f of [
    spec('for-you',{category:'chains'}),
    spec('styles',{category:'pendants',availability:'custom',format:'videos',price:'b1'}),
    spec('styles',{order:'new'}),
    spec('daily',{category:'bracelets',order:'oldest'}),
    spec('reviews',{category:'chains',format:'extra',order:'newest'})
  ]){
    const sample=fixture()
    const url=setFilters(sample,f)
    const list=sample.cards()
    const v=fixture(url+'&start=1')
    checkState(v,f,true)
    assert.equal(linkPiece28(v.current()),list[0].id)
    const before=v.current()
    v.act('nextPiece')
    v.act('prevPiece')
    assert.equal(v.current(),before)
    assert.equal(v.act('return'),url)
    checkState(v,f,false)
    assert.deepEqual(v.cards(),list)
  }
  console.log('Filtered start=1 links open the correct reel and close to the matching list on all four channels.')
}
pricesAndLinks()
directStarts()
