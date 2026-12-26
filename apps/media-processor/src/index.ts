import { Container, getRandom } from '@cloudflare/containers'
import { sign } from '../container/policy.mjs'
import { route, type Settings } from './router.ts'

interface Env extends Settings {
  MEDIA_PROCESSOR_CONTAINER: DurableObjectNamespace<MediaProcessorContainer>
}

export class MediaProcessorContainer extends Container<Env> {
  defaultPort = 8080
  sleepAfter = '2m'
  enableInternet = true

  constructor(ctx: DurableObjectState<{}>, env: Env) {
    super(ctx, env)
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
    return route(request, env, async req => (await getRandom(env.MEDIA_PROCESSOR_CONTAINER, 3)).fetch(req))
  }
} satisfies ExportedHandler<Env>
