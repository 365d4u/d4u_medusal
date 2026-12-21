'use strict'
const assert = require('node:assert/strict')
const {boot} = require('./browser.cjs')

const text=html=>html.replace(/<svg\b[^]*?<\/svg>/g,'').replace(/<[^>]+>/g,' ').replaceAll('&amp;','&').replace(/\s+/g,' ').trim()
const attr=(tag,key)=>tag.match(new RegExp('\\b'+key+'="([^"]*)"'))?.[1].replaceAll('&amp;','&')
function control(html,kind,selector){
 const matches=[...html.matchAll(/<(button|a)\b[^>]*>[^]*?<\/\1>/g)].map(m=>m[0]).filter(tag=>attr(tag,kind)===selector)
 assert.equal(matches.length,1,'Expected a single '+kind+'='+selector)
 return matches[0]
}
const button=(html,key)=>control(html,'data-act',key)
const bagKey='365d4u:preview-v40:bag'
const cart={r9:2,'r1-0-3':1}
const later={s7:1}
const no=()=>{}
function session(hash,device){
 const {query:q,nodes,context}=boot(hash,({nodes:n,context:c})=>{
  Object.assign(c.navigator,{userAgent:device,platform:device==='iPhone'?'iPhone':'Linux',maxTouchPoints:5})
  c.localStorage.setItem(bagKey,JSON.stringify(cart))
  c.localStorage.setItem(bagKey+'-later',JSON.stringify(later))
  const m=n.modal
  m.dataset={}
  n.depositBtn20={dataset:{},focus:no}
  n.startDeposit19={}
  n.amounts39={}
  n.terms38={}
  n.unified38={dataset:{},querySelector:()=>null}
  n.sheetTitle.insertAdjacentHTML=no
  m.classList.contains=name=>m.className?.split(/\s+/).includes(name)
  const modalNodes={'.ck8-content':{},'.ck8-choices':{}}
  m.querySelector=key=>modalNodes[key]||null
  for(const id of ['ck9-zip','ck9-location','ck11-change','ck11-options','ck8-address','ck8-costs','ck8-total'])n[id]={}
 })
 const exec=expr=>q('('+expr+',location.hash)')
 const press=key=>exec('action(...'+JSON.stringify(key)+'.split(":"))')
 const tap=(html,key)=>press(attr(button(html,key),'data-act'))
 const open=path=>exec('go('+JSON.stringify(path)+',true)')
 const close=()=>{
  assert(nodes.modal.open)
  press('close')
  nodes.modal.finishClose32()
  assert(!nodes.modal.open)
 }
 const expectCart=(expected=cart)=>{
  assert.deepEqual(q('cart'),expected)
  assert.deepEqual(JSON.parse(context.localStorage.getItem(bagKey)),expected)
  assert.deepEqual(JSON.parse(context.localStorage.getItem(bagKey+'-later')),later)
 }
 return {q,nodes,context,press,tap,close,open,expectCart}
}

module.exports = {session, attr, control, button, text, cart}
