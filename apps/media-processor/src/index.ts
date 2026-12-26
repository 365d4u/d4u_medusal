import { Slot, dispatch } from './slot.ts'
import { Container, getContainer } from '@cloudflare/containers'
import { sign } from '../container/policy.mjs'
import { route, type Settings } from './router.ts'

interface Env extends Settings {
  MEDIA_PROCESSOR_CONTAINER: DurableObjectNamespace<MediaProcessorContainer>
}

export class MediaProcessorContainer extends Container<Env> {
  defaultPort = 8080
  sleepAfter = '5m'
  enableInternet = true

  slot: Slot
  override fetch(request:Request) { return this.slot.fetch(request) }

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env)
    this.slot = new Slot(ctx.storage.kv,env,req=>super.fetch(req),promise=>ctx.waitUntil(promise))
    ctx.blockConcurrencyWhile(async () => {
      if (!env.MEDIA_PROCESSOR_HMAC_SECRET) throw Error('Missing secret')
      // Only the derived signing key is shared with the container.
      this.envVars = {
        INTERNAL_SECRET: await sign(env.MEDIA_PROCESSOR_HMAC_SECRET, 'container-v1'),
        ALLOWED_DOWNLOAD_HOSTS: env.ALLOWED_DOWNLOAD_HOSTS ?? ''
      }
    })
  }
}

export default {
  fetch(request, env) {
    const get = (n:number)=>getContainer(env.MEDIA_PROCESSOR_CONTAINER,'instance-'+n)
    return route(request,env,req=>get(Math.floor(Math.random()*3)).fetch(req),
      (slot,id,job)=>dispatch(get,slot,id,job))
  }
} satisfies ExportedHandler<Env>
