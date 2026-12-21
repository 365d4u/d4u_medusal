'use strict'
// Only run the local build. Compile it once, then create a fresh page and
// browser state per scenario. The preview receives no Node or network APIs.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')

function compilePreview(){
  const file = path.join(__dirname,'..','dist','365D4U.html')
  assert(fs.existsSync(file),'Missing dist/365D4U.html. Run node build.mjs before node tests/run.cjs.')
  const html = fs.readFileSync(file,'utf8')
  const tag = '<script>'
  const begin = html.indexOf(tag)
  const end = html.indexOf('</script>',begin + tag.length)
  assert(begin >= 0 && end > begin,'Expected an inline script in the preview')
  const code = html.slice(begin + tag.length,end)
  assert(code.includes('365d4u:preview-v44:bag'),'Unexpected build version')
  return new vm.Script(code,{filename:'365D4U.html'})
}
const bundle = compilePreview()

function boot(start='#home',setup){
  function noop(){}
  const shell = {addEventListener:noop,querySelector:()=>null,querySelectorAll:()=>[],classList:{toggle:noop,add:noop,remove:noop}}
  const nodes = {app:{...shell},status:{},sheetTitle:{focus:noop},modal:{
    ...shell,open:false,style:{},showModal(){this.open=true},close(){this.open=false}
  }}
  // Trigger the modal close event deliberately only in tests that model an
  // explicit user dismissal. A routing change also calls close() internally.
  const onClose=[]
  nodes.modal.addEventListener=(type,handler)=>{if(type==='close')onClose.push(handler)}
  nodes.modal.finishClose32=()=>{assert(!nodes.modal.open);for(const handler of onClose)handler()}
  nodes.story25 = {querySelector:()=>({})}
  nodes.quickDock9={...shell}
  for(const id of ['quickBudget9','quickDue9','quickClear9','idea10','quoteChoices16'])nodes[id]={validity:{}}
  for(const id of ['copyStatus6','shareURL6','scope6','copy6','shareChannels6','meter25','pause25','cue25','storyEnd25','caption25','sms25']) nodes[id]={style:{},setAttribute:noop}
  const video = {pause:noop,removeAttribute:noop,load:noop,addEventListener:noop,currentTime:0}
  Object.defineProperty(nodes,'video25',{get:()=>nodes.story25.innerHTML?.includes('id="video25"') ? video : null})
  const location = {hash:start}
  const back=[]
  let popstate
  const history = {length:1,replaced:0,
    back(){
      assert(back.length,'No previous history entry')
      this.state=back.pop()
      location.hash=this.state.hash
      popstate()
    },
    replaceState(state,_title,hash=location.hash){this.state=structuredClone(state);location.hash=hash;this.replaced++},
    pushState(state,_title,hash=location.hash){back.push(this.state);this.state=structuredClone(state);location.hash=hash;this.length++}
  }
  // Render the actual viewer markup. Keep the video and geometry offline.
  for(const key of ['reel','hero5','pager5','focused'])nodes[key]={...shell,style:{},animate:noop,insertAdjacentHTML:noop}
  nodes.reel.querySelector=selector=>selector==='.stage6'?{animate:noop}:null
  // Replacing a stage creates a fresh media element. Metadata is fired by the
  // test to check the seek and play/pause state without loading a remote clip.
  let stageMarkup='',film=null
  Object.defineProperty(nodes.hero5,'innerHTML',{get:()=>stageMarkup,set:html=>{
    stageMarkup=html
    if(film)film.isConnected=false
    film=html.includes('id="film5"')?{
      paused:true,currentTime:0,isConnected:true,readyState:0,duration:12,
      play(){this.paused=false;return Promise.resolve()},
      pause(){this.paused=true},
      addEventListener(name,fn){if(name==='loadedmetadata')this.onMeta=fn},
      metadata(){this.readyState=3;this.onMeta?.()}
    }:null
  }})
  Object.defineProperty(nodes,'film5',{get:()=>film})
  class Observer {observe(){} disconnect(){}}
  let blobId=0
  class MockURL extends URL {
    static createObjectURL(){return 'blob:offline-'+(++blobId)}
  }
  const saved = new Map()
  const browserStore = {getItem:key=>saved.get(key)||null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key)}
  const context = vm.createContext({
    URL:MockURL,URLSearchParams,atob,Blob:class {constructor([data]){this.data=data}},
    ResizeObserver:Observer, IntersectionObserver:Observer,
    location,history,
    performance:{now:()=>1},requestAnimationFrame:noop,cancelAnimationFrame:noop,scrollTo:({top})=>context.scrollY=top,
    document:{...shell,documentElement:shell,getElementById:id=>nodes[id]||null,
      querySelector:q=>q.startsWith('meta')?{}:null,fonts:{ready:{then:noop}}},
    addEventListener:(type,cb)=>{if(type==='popstate')popstate=cb},navigator:{userAgent:'',platform:''},matchMedia:()=>({matches:false}),
    clearTimeout:noop,setTimeout:noop,innerWidth:390,innerHeight:844,scrollY:0,
    localStorage:browserStore,sessionStorage:{getItem:()=>null},
  })
  context.window=context.parent=context
  const run = expr=>vm.runInContext(expr,context,{timeout:10000,filename:'assertion.js'})
  // Direct Message Us links pick a platform and read favorites on first paint.
  if(setup)setup({nodes,context})
  bundle.runInContext(context,{timeout:10000})
  const query = expr=>JSON.parse(run('JSON.stringify(('+expr+'))'))
  return {query,context,nodes}
}

module.exports = {boot}
