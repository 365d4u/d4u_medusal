import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pinScope, highCustomPinScopes, highCustomPinMediaUrl, highCustomPinProductMedia } from '../src/high-custom-pins'

test('pin media checks original CDN path segments without treating filenames as display text',()=>{
  const origin = 'https://img.3654u.top/'
  for (const name of ['CD25JUL562-2.jpg','CD25AUG0337%E5%9B%BE%E7%89%87-2.jpg','ct26jan2443.mp4']) {
    assert.equal(highCustomPinMediaUrl(origin+name),origin+name)
  }
  for (const path of ['../a','%2e%2e/a','a/%252e%252e/b','%2fsecret','%5csecret','%00','%FE','%E5%9B',
    '%EF%BC%8F','a/pending-upload/b','%70ending-test/x','file.jpg?key=1','file.jpg#fragment']) {
    assert.equal(highCustomPinMediaUrl(origin+path),null,path)
  }
  for (const host of ['adme.365d4u.com','127.0.0.1','10.11.11.96','[::1]']) {
    assert.equal(highCustomPinMediaUrl('https://'+host+'/a',new Set([host])),null)
  }
})

test('pin media removes invalid assets and their dimensions independently',()=>{
  const hover_image = 'https://img.365d4u.com/CD25JUL562-2.jpg'
  const input = {thumbnail:'https://evil.example/a.jpg',hover_image,
    cover_video_url:'https://img.3654u.top/pending-a/cover.mp4',video_url:'javascript:alert(1)'}
  assert.deepEqual(highCustomPinProductMedia(input),{
    thumbnail:null,hover_image,cover_video_url:null,video_url:null,
    image_width:null,image_height:null,cover_video_width:null,cover_video_height:null,
    video_width:null,video_height:null,detail_video_width:null,detail_video_height:null,
  })
})

test('only the default and nine named pin scopes are accepted',()=>{
  assert.equal(pinScope(),'all')
  assert.equal(highCustomPinScopes.length,10)
  for (const slug of highCustomPinScopes) assert.equal(pinScope(slug),slug)
  for (const value of [null,'','rings','high-custom','Ring',' all',['ring']]) assert.equal(pinScope(value),null)
  assert.equal(highCustomPinMediaUrl('https://cdn.example/a',new Set(['cdn.example'])),null)
})
