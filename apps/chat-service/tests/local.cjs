const { execFileSync, spawn } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { createServer } = require('node:http')
const { once } = require('node:events')
const { setTimeout: pause } = require('node:timers/promises')

async function server(handler) {
  const http = createServer(handler)
  http.listen(0,'127.0.0.1')
  await once(http,'listening')
  return {http,url:'http://127.0.0.1:'+http.address().port,port:http.address().port}
}
async function port() {
  const temp = await server()
  temp.http.close()
  return temp.port
}

// Never reuse a developer database, queue or Redis instance.
async function local(t) {
  const dir = mkdtempSync(join(tmpdir(),'live-chat-'))
  const primary = join(dir,'pg')
  const pgPort = String(await port())
  const redisPort = String(await port())
  const command = (name,...args)=>execFileSync(name,args,{cwd:dir,stdio:['ignore','ignore','pipe']})
  const running = []
  t.after(()=>{
    for (const db of running.reverse()) command('pg_ctl','-D',db,'-m','immediate','stop')
    rmSync(dir,{recursive:true,force:true})
  })
  function start(db,p) {
    command('pg_ctl','-D',db,'-l',db+'.log','-o','-p '+p+' -h 127.0.0.1 -k /tmp -c fsync=off','start')
    running.push(db)
  }
  command('initdb','-D',primary,'-U','chat_test','-A','trust','-E','UTF8','--no-locale','--no-sync')
  start(primary,pgPort)
  const args = ['-h','127.0.0.1','-p',pgPort,'-U','chat_test']
  command('createdb',...args,'d4u_live_chat')
  const redis = spawn(process.env.REDIS_SERVER || 'redis-server',
    ['--bind','127.0.0.1','--port',redisPort,'--save',''],{cwd:dir,stdio:'ignore'})
  await once(redis,'spawn')
  t.after(()=>redis.kill())
  await pause(100)
  return {pg:'postgres://chat_test@127.0.0.1:'+pgPort+'/d4u_live_chat',redis:'redis://127.0.0.1:'+redisPort}
}
module.exports = {local,server,pause}
