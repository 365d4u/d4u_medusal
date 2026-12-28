import test from 'node:test'
import assert from 'node:assert/strict'
import { StoryItemsSchema, StoryPlacementSchema, StoriesPrependRequestSchema } from '../src/stories'

const base = 'https://img.3654u.top/c365/medusa/stories/file.'
const item = { id:'x1', name:' N ', shortTitle:' short ', category:'Studio', categoryUrl:'/studio',
  tones:['Gold'], primaryTone:'Gold', width:720, height:1280, ratio:0.563, durationSec:16,
  durationText:'0:16', videoUrl:base+'mp4', posterUrl:base+'webp' }
test('Stories trims titles, permits explicit empty lists and rejects duplicates and unsafe fields', () => {
  assert.equal(StoryItemsSchema.parse([{ ...item,name:'x'.repeat(120) }])[0].shortTitle,'short')
  assert.deepEqual(StoryItemsSchema.parse([]),[])
  assert.throws(()=>StoriesPrependRequestSchema.parse({items:[]}))
  assert.throws(()=>StoryItemsSchema.parse([item,item]))
  assert.throws(()=>StoryPlacementSchema.parse('../homepage'))
  for (const patch of [{ shortTitle:' ' }, { shortTitle:'x'.repeat(29) }, { id:'A' }, { tones:[] },
    { width:8193 }, { height:0 }, { ratio:3.1 }, { durationSec:-1 }, { note:'x'.repeat(501) },
    { videoUrl:'data:video/mp4' }, { videoUrl:base+'webp' }, { posterUrl:undefined },
    { posterUrl:'https://img.3654u.top.evil/c365/medusa/stories/a.webp' },
    ...['//evil','/\\evil','/%2fevil','/%255cevil','javascript:alert(1)'].map(categoryUrl=>({categoryUrl}))])
    assert.throws(()=>StoryItemsSchema.parse([{...item,...patch}]),JSON.stringify(patch))
})
